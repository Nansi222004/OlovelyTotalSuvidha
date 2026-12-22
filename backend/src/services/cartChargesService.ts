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

export type CodChannel = "ECOMMERCE" | "QUICK_COMMERCE";

export function getCodChargeConfig(settings: any, channel: CodChannel = "ECOMMERCE"): CodChargeConfig {
  const c = (channel === "QUICK_COMMERCE" ? settings?.quickCommerceCodChargeConfig : settings?.codChargeConfig) || {};
  return {
    enabled: c.enabled === true,
    type: c.type === "PERCENTAGE" ? "PERCENTAGE" : "FIXED",
    value: nonNeg(c.value),
    minCharge: nonNeg(c.minCharge),
    maxCharge: nonNeg(c.maxCharge),
  };
}

export interface CodAvailabilityEvaluation {
  allowed: boolean;
  qcAllowed: boolean;
  ecomAllowed: boolean;
  reason?: string;
}

/**
 * Evaluates whether Cash on Delivery is allowed for the channels present in the cart/order.
 * Mixed carts require EVERY present channel to allow COD.
 */
export function evaluateCodAvailability(
  settings: any,
  input: { hasQc: boolean; hasEcom: boolean },
): CodAvailabilityEvaluation {
  const legacyCod = settings?.paymentMethods?.cod !== false;
  const qcAllowed =
    settings?.codAvailability?.quickCommerce !== undefined
      ? settings.codAvailability.quickCommerce !== false
      : legacyCod;
  const ecomAllowed =
    settings?.codAvailability?.ecommerce !== undefined
      ? settings.codAvailability.ecommerce !== false
      : legacyCod;

  const qcBlocked = input.hasQc && !qcAllowed;
  const ecomBlocked = input.hasEcom && !ecomAllowed;

  let reason: string | undefined;
  if (qcBlocked && ecomBlocked) {
    reason = "Cash on Delivery is currently disabled for both Quick Commerce and E-Commerce items.";
  } else if (qcBlocked) {
    reason = "Cash on Delivery is currently disabled for Quick Commerce items.";
  } else if (ecomBlocked) {
    reason = "Cash on Delivery is currently disabled for E-Commerce items.";
  }

  return {
    allowed: !qcBlocked && !ecomBlocked,
    qcAllowed,
    ecomAllowed,
    reason,
  };
}

export interface CodChargeEvaluation {
  /** Charge for this order if paid by COD (0 when not applicable). */
  charge: number;
  config: CodChargeConfig;
}

const computeSingleChannelCodCharge = (config: CodChargeConfig, subtotalValue: number): number => {
  const val = nonNeg(subtotalValue);
  if (!config.enabled || val <= 0) return 0;
  const raw = config.type === "PERCENTAGE" ? (val * config.value) / 100 : config.value;
  const charge = round2(clampToBounds(raw, config.minCharge, config.maxCharge));
  return charge > 0 ? charge : 0;
};

/**
 * COD charge for an order (E-Commerce / courier part).
 * `courierValue` = value of the courier (Shiprocket) items before coupons; 0 → no courier part → no charge.
 */
export function evaluateCodCharge(
  settings: any,
  input: { isCod: boolean; courierValue: number },
): CodChargeEvaluation {
  const config = getCodChargeConfig(settings, "ECOMMERCE");
  if (!input.isCod) return { charge: 0, config };
  return { charge: computeSingleChannelCodCharge(config, input.courierValue), config };
}

export interface ChannelCodChargesEvaluation {
  charge: number;
  qcCharge: number;
  ecomCharge: number;
  qcConfig: CodChargeConfig;
  ecomConfig: CodChargeConfig;
}

/**
 * Computes Quick Commerce and E-Commerce COD charges independently from their respective
 * subtotals (before coupons), and returns both components plus the combined total.
 */
export function evaluateChannelCodCharges(
  settings: any,
  input: { isCod: boolean; qcValue: number; courierValue: number },
): ChannelCodChargesEvaluation {
  const qcConfig = getCodChargeConfig(settings, "QUICK_COMMERCE");
  const ecomConfig = getCodChargeConfig(settings, "ECOMMERCE");
  if (!input.isCod) {
    return { charge: 0, qcCharge: 0, ecomCharge: 0, qcConfig, ecomConfig };
  }
  const qcCharge = computeSingleChannelCodCharge(qcConfig, input.qcValue);
  const ecomCharge = computeSingleChannelCodCharge(ecomConfig, input.courierValue);
  return {
    charge: round2(qcCharge + ecomCharge),
    qcCharge,
    ecomCharge,
    qcConfig,
    ecomConfig,
  };
}

const isNumField = (v: unknown) =>
  v === undefined ||
  v === null ||
  (typeof v === "number" ? Number.isFinite(v) : Number.isFinite(Number(v)) && String(v).trim() !== "");

function validateCodChargeConfig(cod: any, labelPrefix: string): string | null {
  if (cod === undefined || cod === null) return null;
  if (typeof cod !== "object") return `${labelPrefix} charge settings are invalid.`;
  if (cod.type !== undefined && cod.type !== "FIXED" && cod.type !== "PERCENTAGE") {
    return `${labelPrefix} charge type must be Fixed amount or Percentage.`;
  }
  for (const [key, label] of [
    ["value", `${labelPrefix} charge`],
    ["minCharge", `Minimum ${labelPrefix} charge`],
    ["maxCharge", `Maximum ${labelPrefix} charge`],
  ] as const) {
    const v = cod[key];
    if (!isNumField(v) || Number(v) < 0) return `${label} must be a number of 0 or more.`;
  }
  if (cod.type === "PERCENTAGE" && Number(cod.value) > 100) return `${labelPrefix} charge percentage cannot exceed 100%.`;
  const cMin = nonNeg(cod.minCharge);
  const cMax = nonNeg(cod.maxCharge);
  if (cMin > 0 && cMax > 0 && cMin > cMax) return `Minimum ${labelPrefix} charge cannot be more than the maximum.`;
  if (cod.enabled === true && nonNeg(cod.value) <= 0 && cMin <= 0) {
    return `Enter a ${labelPrefix} charge (amount or percentage) greater than 0, or turn ${labelPrefix} charges off.`;
  }
  return null;
}

/**
 * Validates the admin's courier shipping + COD settings (effective = current settings merged
 * with the update). Returns an error message, or null when valid.
 */
export function validateCourierChargeSettings(effective: any): string | null {
  const fee = effective?.ecommerceShippingFee;
  if (!isNumField(fee) || Number(fee) < 0) return "Shipping charge must be a number of 0 or more.";

  const ecomCodErr = validateCodChargeConfig(effective?.codChargeConfig, "COD");
  if (ecomCodErr) return ecomCodErr;

  const qcCodErr = validateCodChargeConfig(effective?.quickCommerceCodChargeConfig, "Quick Commerce COD");
  if (qcCodErr) return qcCodErr;

  return null;
}
