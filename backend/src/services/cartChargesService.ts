/**
 * Order-level charges set by the admin in Billing & Charges — one source of truth for the cart
 * preview, order placement and the switch to COD, so what the customer sees is exactly what is charged.
 *
 * Small cart fee (Quick Commerce only)
 *   - smallCartFeeEnabled OFF → `minimumOrderValue` BLOCKS orders below it (old behaviour).
 *   - smallCartFeeEnabled ON  → nothing is blocked; when the Quick Commerce item total (before
 *     coupons) is below `minimumOrderValue`, the order pays `smallCartFee`. Courier-only carts
 *     never pay it (they already pay courier shipping).
 *
 * Courier (Shiprocket) shipping
 *   - `ecommerceShippingEnabled` OFF → courier shipping is free for the customer;
 *   - otherwise the flat `ecommerceShippingFee` per order that has courier items (no live carrier
 *     rate is ever used for the customer's charge);
 *   - free when the courier item total reaches `ecommerceFreeShippingThreshold` (> 0);
 *     with that threshold at 0 the old rule applies: free when the whole cart reaches the
 *     global `freeDeliveryThreshold`.
 *
 * COD charge (`codChargeConfig`)
 *   - only on COD orders that contain courier items (only those pay the carrier a COD fee);
 *     never on prepaid / fully wallet-paid orders and never on Quick-Commerce-only orders;
 *   - FIXED amount, or PERCENTAGE of the courier items' value (before coupons), clamped to
 *     minCharge / maxCharge (0 = no bound);
 *   - stored on the order (`order.codCharge`) once, at placement or switch to COD, and included in
 *     the COD amount the courier collects. It is NOT added again when booking the shipment.
 */

const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
const nonNeg = (v: unknown) => Math.max(0, Number(v) || 0);

/** Applies optional lower / upper bounds (0 or missing = no bound). */
const clampToBounds = (amount: number, min: unknown, max: unknown): number => {
  let out = amount;
  const lo = nonNeg(min);
  const hi = nonNeg(max);
  if (lo > 0) out = Math.max(out, lo);
  if (hi > 0) out = Math.min(out, hi);
  return out;
};

export interface SmallCartEvaluation {
  /** true → order must be refused (fee mode OFF and cart below the minimum). */
  blocked: boolean;
  /** Fee to charge (0 when not applicable). */
  fee: number;
  /** Threshold in force (the admin's Minimum Order Value). */
  threshold: number;
  /** How much more Quick Commerce value avoids the fee / unblocks the order. */
  amountToAvoid: number;
  feeModeEnabled: boolean;
}

export function evaluateSmallCart(
  settings: any,
  subtotals: { qcSubtotal: number; cartSubtotal: number },
): SmallCartEvaluation {
  const threshold = nonNeg(settings?.minimumOrderValue);
  const configuredFee = nonNeg(settings?.smallCartFee);
  const feeModeEnabled = Boolean(settings?.smallCartFeeEnabled) && configuredFee > 0;
  const qc = nonNeg(subtotals.qcSubtotal);
  const cart = nonNeg(subtotals.cartSubtotal);

  if (threshold <= 0) {
    return { blocked: false, fee: 0, threshold: 0, amountToAvoid: 0, feeModeEnabled };
  }

  if (!feeModeEnabled) {
    const blocked = cart < threshold;
    return { blocked, fee: 0, threshold, amountToAvoid: blocked ? round2(threshold - cart) : 0, feeModeEnabled };
  }

  const applies = qc > 0 && qc < threshold;
  return {
    blocked: false,
    fee: applies ? round2(configuredFee) : 0,
    threshold,
    amountToAvoid: applies ? round2(threshold - qc) : 0,
    feeModeEnabled,
  };
}

export interface CourierShippingEvaluation {
  fee: number;
  /** Courier free-shipping threshold in force (0 = follows the global free-delivery threshold). */
  freeThreshold: number;
  amountToFree: number;
}

export function evaluateCourierShipping(
  settings: any,
  subtotals: { ecomSubtotal: number; cartSubtotal: number },
): CourierShippingEvaluation {
  const ecom = nonNeg(subtotals.ecomSubtotal);
  if (ecom <= 0 || settings?.ecommerceShippingEnabled === false) return { fee: 0, freeThreshold: 0, amountToFree: 0 };

  const baseFee = Number.isFinite(Number(settings?.ecommerceShippingFee))
    ? nonNeg(settings.ecommerceShippingFee)
    : 40;
  const courierThreshold = nonNeg(settings?.ecommerceFreeShippingThreshold);

  if (courierThreshold > 0) {
    const free = ecom >= courierThreshold;
    return { fee: free ? 0 : baseFee, freeThreshold: courierThreshold, amountToFree: free ? 0 : round2(courierThreshold - ecom) };
  }

  const globalThreshold = nonNeg(settings?.freeDeliveryThreshold);
  const cart = nonNeg(subtotals.cartSubtotal);
  const free = globalThreshold > 0 && cart >= globalThreshold;
  return { fee: free ? 0 : baseFee, freeThreshold: 0, amountToFree: 0 };
}

export interface CodChargeConfig {
  enabled: boolean;
  type: "FIXED" | "PERCENTAGE";
  value: number;
  minCharge: number;
  maxCharge: number;
}

export function getCodChargeConfig(settings: any): CodChargeConfig {
  const c = settings?.codChargeConfig || {};
  return {
    enabled: c.enabled === true,
    type: c.type === "PERCENTAGE" ? "PERCENTAGE" : "FIXED",
    value: nonNeg(c.value),
    minCharge: nonNeg(c.minCharge),
    maxCharge: nonNeg(c.maxCharge),
  };
}

export interface CodChargeEvaluation {
  /** Charge for this order if paid by COD (0 when not applicable). */
  charge: number;
  config: CodChargeConfig;
}

/**
 * COD charge for an order. `courierValue` = value of the courier (Shiprocket) items before coupons;
 * 0 → no courier part → no charge.
 */
export function evaluateCodCharge(
  settings: any,
  input: { isCod: boolean; courierValue: number },
): CodChargeEvaluation {
  const config = getCodChargeConfig(settings);
  const courierValue = nonNeg(input.courierValue);
  if (!input.isCod || !config.enabled || courierValue <= 0) return { charge: 0, config };
  const raw = config.type === "PERCENTAGE" ? (courierValue * config.value) / 100 : config.value;
  const charge = round2(clampToBounds(raw, config.minCharge, config.maxCharge));
  return { charge: charge > 0 ? charge : 0, config };
}

/**
 * Validates the admin's courier shipping + COD settings (effective = current settings merged
 * with the update). Returns an error message, or null when valid.
 */
export function validateCourierChargeSettings(effective: any): string | null {
  const isNum = (v: unknown) => v === undefined || v === null || (typeof v === "number" ? Number.isFinite(v) : Number.isFinite(Number(v)) && String(v).trim() !== "");
  const fee = effective?.ecommerceShippingFee;
  if (!isNum(fee) || Number(fee) < 0) return "Shipping charge must be a number of 0 or more.";

  const cod = effective?.codChargeConfig;
  if (cod !== undefined && cod !== null) {
    if (typeof cod !== "object") return "COD charge settings are invalid.";
    if (cod.type !== undefined && cod.type !== "FIXED" && cod.type !== "PERCENTAGE") {
      return "COD charge type must be Fixed amount or Percentage.";
    }
    for (const [key, label] of [
      ["value", "COD charge"],
      ["minCharge", "Minimum COD charge"],
      ["maxCharge", "Maximum COD charge"],
    ] as const) {
      const v = cod[key];
      if (!isNum(v) || Number(v) < 0) return `${label} must be a number of 0 or more.`;
    }
    if (cod.type === "PERCENTAGE" && Number(cod.value) > 100) return "COD charge percentage cannot exceed 100%.";
    const cMin = nonNeg(cod.minCharge);
    const cMax = nonNeg(cod.maxCharge);
    if (cMin > 0 && cMax > 0 && cMin > cMax) return "Minimum COD charge cannot be more than the maximum.";
    if (cod.enabled === true && nonNeg(cod.value) <= 0 && cMin <= 0) {
      return "Enter a COD charge (amount or percentage) greater than 0, or turn COD charges off.";
    }
  }
  return null;
}
