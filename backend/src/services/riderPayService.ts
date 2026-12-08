/**
 * Delivery partner pay for distance-based Quick Commerce deliveries — mirrors the customer fee:
 *
 *   pay = deliveryBoyBaseCharge + billableExtraKm(distanceKm, deliveryBoyBaseDistance) × deliveryBoyKmRate
 *
 * Every started km beyond the base distance counts as a full km (1.2 km with a 1 km base → 1 extra
 * km; 2.01 km → 2 extra km). The customer fee uses the same rule (computeCustomerDistanceFee).
 *
 * With base pay and base distance left at 0 this is exactly the old `distanceKm × deliveryBoyKmRate`.
 * A measured distance of 0 km (customer at the pickup point) still earns the base pay.
 * Returns null when distance pay does not apply (not distance mode, no distance recorded, or no
 * partner pay configured), so callers keep their existing % commission fallback.
 */
export interface RiderDistancePayConfig {
  isDistanceBased?: boolean;
  deliveryBoyBaseCharge?: number;
  deliveryBoyBaseDistance?: number;
  deliveryBoyKmRate?: number;
}

const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
const nonNegative = (v: unknown) => Math.max(0, Number(v) || 0);

/**
 * Whole km charged beyond the base distance: every started km counts as a full km.
 * The distance is first rounded to the metre so float noise (e.g. 3.3 − 1.3 = 2.0000000000000004)
 * never bills an extra km.
 */
export function billableExtraKm(distanceKm: number, baseDistanceKm: number): number {
  const extra = Math.round((nonNegative(distanceKm) - nonNegative(baseDistanceKm)) * 1000) / 1000;
  return extra > 0 ? Math.ceil(extra) : 0;
}

export interface CustomerDistanceFeeConfig {
  baseCharge?: number;
  baseDistance?: number;
  kmRate?: number;
}

/** Customer's distance-based delivery fee, rounded up to the next rupee. */
export function computeCustomerDistanceFee(config: CustomerDistanceFeeConfig | null | undefined, distanceKm: number): number {
  const fee =
    nonNegative(config?.baseCharge) + billableExtraKm(distanceKm, nonNegative(config?.baseDistance)) * nonNegative(config?.kmRate);
  return Math.ceil(Math.round(fee * 100) / 100);
}

export function computeDistanceRiderPay(
  config: RiderDistancePayConfig | null | undefined,
  distanceKm: number | null | undefined,
): number | null {
  // null/undefined = distance never measured; 0 is a real measurement and gets the base pay.
  if (distanceKm === null || distanceKm === undefined || (distanceKm as unknown) === "") return null;
  const distance = Number(distanceKm);
  if (!config?.isDistanceBased || !Number.isFinite(distance) || distance < 0) return null;

  const basePay = nonNegative(config.deliveryBoyBaseCharge);
  const baseDistance = nonNegative(config.deliveryBoyBaseDistance);
  const kmRate = nonNegative(config.deliveryBoyKmRate);
  if (basePay <= 0 && kmRate <= 0) return null;

  return round2(basePay + billableExtraKm(distance, baseDistance) * kmRate);
}

/** Effective ₹/km for reporting (pay ÷ distance). */
export function effectiveRiderKmRate(pay: number, distanceKm: number): number {
  return distanceKm > 0 ? round2(pay / distanceKm) : 0;
}
