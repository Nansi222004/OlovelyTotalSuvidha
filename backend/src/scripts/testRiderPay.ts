/**
 * Isolated tests (no database) for delivery partner distance pay.
 *   npx tsx src/scripts/testRiderPay.ts
 */
import assert from "node:assert/strict";
import { computeDistanceRiderPay, effectiveRiderKmRate, billableExtraKm, computeCustomerDistanceFee } from "../services/riderPayService";

const cfg = (c: Record<string, unknown>) => ({ isDistanceBased: true, ...c });

const cases: [string, unknown, number | null | undefined, number | null][] = [
  // New model: own base pay + own base distance + extra per km
  ["₹20 for 3 km + ₹7/km, 5 km ride → 20 + 2×7", cfg({ deliveryBoyBaseCharge: 20, deliveryBoyBaseDistance: 3, deliveryBoyKmRate: 7 }), 5, 34],
  ["₹20 for 3 km + ₹7/km, 2 km ride → base only", cfg({ deliveryBoyBaseCharge: 20, deliveryBoyBaseDistance: 3, deliveryBoyKmRate: 7 }), 2, 20],
  ["₹20 for 3 km + ₹7/km, exactly 3 km → base only", cfg({ deliveryBoyBaseCharge: 20, deliveryBoyBaseDistance: 3, deliveryBoyKmRate: 7 }), 3, 20],
  ["₹20 for 3 km + ₹7/km, 14.72 km road → 11.72 extra = 12 started km → 20 + 12×7", cfg({ deliveryBoyBaseCharge: 20, deliveryBoyBaseDistance: 3, deliveryBoyKmRate: 7 }), 14.72, 104],
  // Every started km beyond the base counts as a full km
  ["₹11 for 1 km + ₹6/km, 1.2 km → 1 extra km → 17", cfg({ deliveryBoyBaseCharge: 11, deliveryBoyBaseDistance: 1, deliveryBoyKmRate: 6 }), 1.2, 17],
  ["₹11 for 1 km + ₹6/km, exactly 2 km → 1 extra km → 17", cfg({ deliveryBoyBaseCharge: 11, deliveryBoyBaseDistance: 1, deliveryBoyKmRate: 6 }), 2, 17],
  ["₹11 for 1 km + ₹6/km, 2.001 km → 2 extra km → 23", cfg({ deliveryBoyBaseCharge: 11, deliveryBoyBaseDistance: 1, deliveryBoyKmRate: 6 }), 2.001, 23],
  ["old per-km-only config, 4.3 km → 5 km × ₹10", cfg({ deliveryBoyKmRate: 10 }), 4.3, 50],
  ["base pay only (no per-km)", cfg({ deliveryBoyBaseCharge: 25, deliveryBoyBaseDistance: 5, deliveryBoyKmRate: 0 }), 9, 25],
  // Backward compatible: base fields unset/0 → old distance × rate
  ["old config ₹10/km, 5 km → 50 (unchanged behaviour)", cfg({ deliveryBoyKmRate: 10 }), 5, 50],
  ["old config with explicit zeros", cfg({ deliveryBoyBaseCharge: 0, deliveryBoyBaseDistance: 0, deliveryBoyKmRate: 8 }), 5, 40],
  // Fallback to % commission (null)
  ["no partner pay configured → null (use %)", cfg({}), 5, null],
  ["Fixed Price mode → null", { isDistanceBased: false, deliveryBoyKmRate: 10 }, 5, null],
  // A measured 0 km (customer at the pickup point) still earns the base pay
  ["0 km measured, ₹11 for 1 km + ₹6/km → base ₹11", cfg({ deliveryBoyBaseCharge: 11, deliveryBoyBaseDistance: 1, deliveryBoyKmRate: 6 }), 0, 11],
  ["0 km measured, old per-km-only config → ₹0", cfg({ deliveryBoyKmRate: 10 }), 0, 0],
  ["missing distance → null", cfg({ deliveryBoyKmRate: 10 }), undefined, null],
  ["null distance → null", cfg({ deliveryBoyBaseCharge: 11, deliveryBoyKmRate: 6 }), null, null],
  ["negative distance → null", cfg({ deliveryBoyBaseCharge: 11, deliveryBoyKmRate: 6 }), -1, null],
  ["negative inputs ignored", cfg({ deliveryBoyBaseCharge: -5, deliveryBoyBaseDistance: -2, deliveryBoyKmRate: 6 }), 4, 24],
];

let failed = 0;
for (const [name, config, km, expected] of cases) {
  try {
    assert.equal(computeDistanceRiderPay(config as any, km as any), expected);
    console.log(`PASS ${name}`);
  } catch (e: any) {
    failed++;
    console.log(`FAIL ${name}: ${e.message}`);
  }
}
try {
  assert.equal(effectiveRiderKmRate(34, 5), 6.8);
  assert.equal(effectiveRiderKmRate(34, 0), 0);
  console.log("PASS effective ₹/km for reporting");
} catch (e: any) {
  failed++;
  console.log(`FAIL effective ₹/km: ${e.message}`);
}
// Customer fee (same full-km rule, total rounded up to ₹1) and float-noise safety
const extra: [string, () => void][] = [
  ["billable km: 3.3 − 1.3 is 2 km, not 3 (float noise)", () => assert.equal(billableExtraKm(3.3, 1.3), 2)],
  ["billable km: below or at base → 0", () => { assert.equal(billableExtraKm(0.8, 1), 0); assert.equal(billableExtraKm(1, 1), 0); }],
  ["customer ₹15 for 1 km + ₹6.5/km, 1.2 km → 15 + 6.5 = 21.5 → ₹22", () => assert.equal(computeCustomerDistanceFee({ baseCharge: 15, baseDistance: 1, kmRate: 6.5 }, 1.2), 22)],
  ["customer ₹15 for 1 km + ₹6.5/km, 0.6 km → ₹15", () => assert.equal(computeCustomerDistanceFee({ baseCharge: 15, baseDistance: 1, kmRate: 6.5 }, 0.6), 15)],
  ["customer ₹15 for 1 km + ₹6.5/km, 3.0 km → 15 + 13 = ₹28", () => assert.equal(computeCustomerDistanceFee({ baseCharge: 15, baseDistance: 1, kmRate: 6.5 }, 3), 28)],
  ["customer ₹15.5 base, 1.2 km → 15.5 + 6.5 = ₹22 (one rounding, cart = order)", () => assert.equal(computeCustomerDistanceFee({ baseCharge: 15.5, baseDistance: 1, kmRate: 6.5 }, 1.2), 22)],
];
for (const [name, fn] of extra) {
  try {
    fn();
    console.log(`PASS ${name}`);
  } catch (e: any) {
    failed++;
    console.log(`FAIL ${name}: ${e.message}`);
  }
}
console.log(`\nRider pay tests: ${cases.length + 1 + extra.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
