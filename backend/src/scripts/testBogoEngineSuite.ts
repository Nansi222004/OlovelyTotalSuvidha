/**
 * BOGO engine suite: pure calculation tests (no database).
 * Run: npm run test:bogo-engine
 */
import { computeBogo, computePromotionAwareRefund, BogoPromotion, BogoLine, sortPromotions } from "../services/bogoEngine";
import { computeCouponDiscount } from "../services/couponService";
import { sellerBasisItem, itemSellerCommission } from "../services/financeMath";
import { getDeliveryPartnerQcContext } from "../modules/delivery/utils/deliveryOrderScopingHelper";

let passed = 0;
let failed = 0;
const eq = (name: string, actual: any, expected: any) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) {
    passed += 1;
    console.log(`PASS ${name}`);
  } else {
    failed += 1;
    console.log(`FAIL ${name}\n   expected: ${JSON.stringify(expected)}\n   actual:   ${JSON.stringify(actual)}`);
  }
};

const promo = (id: string, buy: number, get: number, extra: Partial<BogoPromotion> = {}, bogo: Partial<BogoPromotion["bogo"]> = {}): BogoPromotion => ({
  id,
  title: `P-${id}`,
  priority: 100,
  createdAt: "2026-01-01T00:00:00Z",
  ownerType: "Admin",
  ...extra,
  bogo: { buyQuantity: buy, getQuantity: get, freeDiscountPercent: 100, ...bogo },
});
const line = (lineId: string, productId: string, unitPrice: number, quantity: number, extra: Partial<BogoLine> = {}): BogoLine => ({
  lineId, productId, unitPrice, quantity, categoryId: "catA", sellerId: "s1", ...extra,
});

// ── Core quantity rules ───────────────────────────────────────────────────────
{
  const r = computeBogo([promo("p", 1, 1, {}, { sameProductOnly: true })], [line("L1", "shampoo", 199, 2)]);
  eq("B1G1 same product: 2 units → 1 free", [r.totalDiscount, r.lines.L1.freeQuantity], [199, 1]);
}
{
  const r = computeBogo([promo("p", 1, 1, {}, { sameProductOnly: true })], [line("L1", "shampoo", 199, 3)]);
  eq("B1G1 odd quantity: 3 units → 1 free", [r.totalDiscount, r.lines.L1.freeQuantity], [199, 1]);
}
{
  const r = computeBogo([promo("p", 1, 1, {}, { sameProductOnly: true })], [line("L1", "shampoo", 199, 4)]);
  eq("B1G1 repeated cycles: 4 units → 2 free", [r.totalDiscount, r.applications[0].cycles], [398, 2]);
}
{
  const r = computeBogo([promo("p", 2, 1)], [line("L1", "shampoo", 100, 3)]);
  eq("B2G1: 3 qualifying units → 1 free", r.lines.L1.freeQuantity, 1);
  const r2 = computeBogo([promo("p", 2, 1)], [line("L1", "shampoo", 100, 2)]);
  eq("B2G1: 2 units → nothing free", r2.totalDiscount, 0);
  eq("B2G1: 2 units → nudge asks for 1 more", r2.nudges[0]?.unitsNeeded, 1);
}
{
  const r = computeBogo([promo("p", 3, 2)], [line("L1", "shampoo", 50, 5)]);
  eq("B3G2: 5 units → 2 free", [r.lines.L1.freeQuantity, r.totalDiscount], [2, 100]);
  const r2 = computeBogo([promo("p", 3, 2)], [line("L1", "shampoo", 50, 9)]);
  eq("B3G2: 9 units → 1 cycle (2 free), 4 left over", [r2.applications[0].cycles, r2.lines.L1.freeQuantity], [1, 2]);
  const r3 = computeBogo([promo("p", 3, 2)], [line("L1", "shampoo", 50, 10)]);
  eq("B3G2: 10 units → 4 free", r3.lines.L1.freeQuantity, 4);
}

// ── Cheapest eligible item ────────────────────────────────────────────────────
{
  const lines = [line("L1", "shampoo", 199, 1), line("L2", "conditioner", 149, 1), line("L3", "facewash", 99, 1)];
  const r = computeBogo([promo("p", 1, 1)], lines);
  eq("Different products B1G1: cheapest (face wash ₹99) is free", [r.totalDiscount, r.lines.L3.freeQuantity, r.lines.L1.freeQuantity], [99, 1, 0]);
  const rev = computeBogo([promo("p", 1, 1)], [...lines].reverse());
  eq("Deterministic regardless of cart order", rev.totalDiscount, r.totalDiscount);
}
{
  const r = computeBogo([promo("p", 1, 1)], [line("L1", "a", 100, 1), line("L2", "b", 100, 1)]);
  eq("Equal prices: exactly one unit free, stable choice", [r.totalDiscount, r.lines.L1.freeQuantity + r.lines.L2.freeQuantity], [100, 1]);
  const again = computeBogo([promo("p", 1, 1)], [line("L2", "b", 100, 1), line("L1", "a", 100, 1)]);
  eq("Equal prices: same unit chosen on repeat", [again.lines.L1, again.lines.L2], [r.lines.L1, r.lines.L2]);
}
{
  // Buy shampoo, get conditioner (different eligible sets)
  const p = promo("p", 1, 1, {}, { buyProductIds: ["shampoo"], getProductIds: ["conditioner"] });
  const r = computeBogo([p], [line("L1", "shampoo", 199, 1), line("L2", "conditioner", 249, 1), line("L3", "facewash", 9, 1)]);
  eq("Buy X get different product Y: conditioner free even though pricier", [r.totalDiscount, r.lines.L2.freeQuantity], [249, 1]);
  eq("Ineligible product (face wash) never free", r.lines.L3.freeQuantity, 0);
  const none = computeBogo([p], [line("L2", "conditioner", 249, 2)]);
  eq("Only get-eligible items in cart → no offer", none.totalDiscount, 0);
}
{
  // Buy-only unit must not be stolen as a free candidate
  const p = promo("p", 1, 1, {}, { buyProductIds: ["A"], getProductIds: ["A", "B"] });
  const r = computeBogo([p], [line("L1", "A", 50, 1), line("L2", "B", 100, 1)]);
  eq("Buy-first allocation keeps the only buy unit as trigger", [r.totalDiscount, r.lines.L2.freeQuantity], [100, 1]);
}
{
  // Category eligibility
  const p = promo("p", 1, 1, {}, { buyCategoryIds: ["hair"] });
  const r = computeBogo([p], [line("L1", "x", 120, 1, { categoryId: "hair" }), line("L2", "y", 80, 1, { categoryId: "hair" }), line("L3", "z", 10, 1, { categoryId: "food" })]);
  eq("Category scope: free item from eligible category only", [r.totalDiscount, r.lines.L3.freeQuantity], [80, 0]);
  const sub = computeBogo([p], [line("L1", "x", 120, 1, { categoryId: "c", subcategoryId: "hair" }), line("L2", "y", 80, 1, { categoryId: "c", subcategoryId: "hair" })]);
  eq("Subcategory id matches category list", sub.totalDiscount, 80);
}
{
  // Same-product-only: mixed products do not pair across products
  const p = promo("p", 1, 1, {}, { sameProductOnly: true });
  const r = computeBogo([p], [line("L1", "a", 100, 1), line("L2", "b", 50, 1)]);
  eq("Same-product-only: one unit each of two products → nothing free", r.totalDiscount, 0);
  const r2 = computeBogo([p], [line("L1", "a", 100, 2), line("L2", "b", 50, 3)]);
  eq("Same-product-only: free units come from the same product", [r2.lines.L1.freeQuantity, r2.lines.L2.freeQuantity], [1, 1]);
  const r3 = computeBogo([p], [line("L1", "a", 100, 1, {}), line("L2", "a", 90, 1, {})]);
  eq("Same product across two variant lines pairs, cheaper variant free", [r3.totalDiscount, r3.lines.L2.freeQuantity], [90, 1]);
}

// ── Discount %, caps, minimum purchase ────────────────────────────────────────
{
  const r = computeBogo([promo("p", 1, 1, {}, { freeDiscountPercent: 50 })], [line("L1", "a", 200, 2)]);
  eq("Free discount 50%: second unit half price", r.totalDiscount, 100);
}
{
  const r = computeBogo([promo("p", 1, 1, { maximumDiscount: 150 })], [line("L1", "a", 100, 4)]);
  eq("Maximum discount caps the promotion", r.totalDiscount, 150);
  eq("Cap still marks both free units", r.lines.L1.freeQuantity, 2);
}
{
  const p = promo("p", 1, 1, { minimumPurchase: 500 });
  eq("Minimum purchase not met → no discount", computeBogo([p], [line("L1", "a", 100, 2)]).totalDiscount, 0);
  eq("Minimum purchase met → discount", computeBogo([p], [line("L1", "a", 100, 2), line("L2", "b", 400, 1, { categoryId: "other" })]).totalDiscount, 100);
}

// ── Multiple promotions, no double discount, seller scope, wholesale ─────────
{
  const a = promo("a", 1, 1, { priority: 1 });
  const b = promo("b", 1, 1, { priority: 2 });
  const r = computeBogo([b, a], [line("L1", "x", 100, 2)]);
  eq("Two overlapping offers: units discounted once", [r.totalDiscount, r.applications.length, r.applications[0].promotionId], [100, 1, "a"]);
  eq("Priority order is deterministic", sortPromotions([b, a]).map((p) => p.id), ["a", "b"]);
  const r4 = computeBogo([b, a], [line("L1", "x", 100, 4)]);
  eq("First offer takes every full cycle; second gets nothing", [r4.totalDiscount, r4.applications.map((x) => x.promotionId)], [200, ["a"]]);
  const scopedA = promo("a", 1, 1, { priority: 1 }, { buyProductIds: ["x"] });
  const r5 = computeBogo([b, scopedA], [line("L1", "x", 100, 2), line("L2", "y", 50, 2)]);
  eq("Second offer uses only units left by the first", [r5.totalDiscount, r5.applications.map((x) => x.promotionId), r5.lines.L1.freeQuantity, r5.lines.L2.freeQuantity], [150, ["a", "b"], 1, 1]);
}
{
  const sellerPromo = promo("s", 1, 1, { ownerType: "Seller", sellerId: "s1" });
  const r = computeBogo([sellerPromo], [line("L1", "a", 100, 1, { sellerId: "s1" }), line("L2", "b", 40, 1, { sellerId: "s2" })]);
  eq("Seller offer ignores other sellers' items", r.totalDiscount, 0);
  const r2 = computeBogo([sellerPromo], [line("L1", "a", 100, 2, { sellerId: "s1" })]);
  eq("Seller offer is seller-funded", [r2.sellerFundedDiscount, r2.platformFundedDiscount, r2.lines.L1.sellerFundedDiscount], [100, 0, 100]);
  const r3 = computeBogo([promo("a", 1, 1)], [line("L1", "a", 100, 2)]);
  eq("Admin offer is platform-funded", [r3.platformFundedDiscount, r3.sellerFundedDiscount], [100, 0]);
}
{
  const r = computeBogo([promo("p", 1, 1)], [line("L1", "a", 100, 2, { isWholesale: true })]);
  eq("Wholesale lines participate in BOGO", [r.totalDiscount, r.lines.L1.freeQuantity], [100, 1]);
  const r15 = computeBogo([promo("p", 15, 1, {}, { sameProductOnly: true })], [line("L1", "mirchi", 239, 16, { isWholesale: true })]);
  eq("Wholesale B15G1 same product: 16 units → 1 free", [r15.totalDiscount, r15.lines.L1.freeQuantity], [239, 1]);
  const ref = computePromotionAwareRefund({
    promotions: [promo("p", 15, 1, {}, { sameProductOnly: true })],
    lines: [line("L1", "mirchi", 239, 16, { isWholesale: true })],
    goneBefore: {},
    leaving: { L1: 1 },
    couponDiscount: 0,
  });
  eq("Wholesale B15G1 return 1 of 16 → refund ₹0 (free unit)", ref.refund, 0);
}

// ── Security: engine only trusts the lines it is given ───────────────────────
{
  const r = computeBogo([promo("p", 1, 1)], [line("L1", "a", -50, 2), line("L2", "b", 30, 0)]);
  eq("Negative/zero quantity or price lines are ignored", r.totalDiscount, 0);
  const r2 = computeBogo([promo("p", 0, 1)], [line("L1", "a", 100, 5)]);
  eq("Invalid buy quantity offer is skipped", r2.totalDiscount, 0);
}

// ── Coupon after BOGO (stacking) ─────────────────────────────────────────────
{
  const lines = [line("L1", "a", 200, 2)];
  const r = computeBogo([promo("p", 1, 1)], lines);
  const couponLines = lines.map((l) => ({ productId: l.productId, total: l.unitPrice * l.quantity - r.lines[l.lineId].promoDiscount }));
  const c = computeCouponDiscount({ discountType: "Percentage", discountValue: 10 }, couponLines);
  eq("Coupon applies to post-BOGO value (10% of ₹200)", c.discount, 20);
}

// ── Claw-back refunds ────────────────────────────────────────────────────────
{
  const promos = [promo("p", 1, 1)];
  const lines = [line("L1", "shampoo", 199, 1), line("L2", "conditioner", 149, 1)];
  const rFree = computePromotionAwareRefund({ promotions: promos, lines, goneBefore: {}, leaving: { L2: 1 }, couponDiscount: 0 });
  eq("Return the free item → refund ₹0", rFree.refund, 0);
  const rBuy = computePromotionAwareRefund({ promotions: promos, lines, goneBefore: {}, leaving: { L1: 1 }, couponDiscount: 0 });
  eq("Return the buy item, keep free → refund buy − free (₹50)", rBuy.refund, 50);
  const rBoth = computePromotionAwareRefund({ promotions: promos, lines, goneBefore: {}, leaving: { L1: 1, L2: 1 }, couponDiscount: 0 });
  eq("Return both → refund what was paid (₹199)", rBoth.refund, 199);
  const rSeq = computePromotionAwareRefund({ promotions: promos, lines, goneBefore: { L2: 1 }, leaving: { L1: 1 }, couponDiscount: 0 });
  eq("Free returned earlier, then buy item → refund ₹199 (total ₹199)", rSeq.refund, 199);
}
{
  const promos = [promo("p", 1, 1)];
  const lines = [line("L1", "shampoo", 100, 2)];
  const r = computePromotionAwareRefund({ promotions: promos, lines, goneBefore: {}, leaving: { L1: 1 }, couponDiscount: 0 });
  eq("Same product B1G1, return 1 of 2 → refund ₹0", r.refund, 0);
}
{
  // Coupon after BOGO: paid = 200 + 200 − 200 free − 10% coupon(20) = 180
  const promos = [promo("p", 1, 1)];
  const lines = [line("L1", "a", 200, 2)];
  const all = computePromotionAwareRefund({ promotions: promos, lines, goneBefore: {}, leaving: { L1: 2 }, couponDiscount: 20 });
  eq("Coupon + BOGO full return refunds exactly what was paid (₹180)", all.refund, 180);
}
{
  // Free item pricier than buy item: clamped at 0, never negative
  const p = promo("p", 1, 1, {}, { buyProductIds: ["cheap"], getProductIds: ["pricey"] });
  const lines = [line("L1", "cheap", 50, 1), line("L2", "pricey", 300, 1)];
  const r = computePromotionAwareRefund({ promotions: [p], lines, goneBefore: {}, leaving: { L1: 1 }, couponDiscount: 0 });
  eq("Refund is never negative", r.refund, 0);
}
{
  // B2G1 cancel 1 of 3: kept 2 no longer qualify → paid 200 before, 200 after → 0
  const r = computePromotionAwareRefund({ promotions: [promo("p", 2, 1)], lines: [line("L1", "a", 100, 3)], goneBefore: {}, leaving: { L1: 1 }, couponDiscount: 0 });
  eq("B2G1 partial cancel of 1 unit → refund ₹0 (offer lost)", r.refund, 0);
  const r2 = computePromotionAwareRefund({ promotions: [promo("p", 2, 1)], lines: [line("L1", "a", 100, 6)], goneBefore: {}, leaving: { L1: 3 }, couponDiscount: 0 });
  eq("B2G1 6→3 units: refund = 400 paid − 200 still owed = ₹200", r2.refund, 200);
}

// ── Seller-funded money (GST-inclusive prices, B-3 commission on taxable value) ──
{
  // ₹236 line incl. 18% GST, seller-funded discount ₹118 → seller consideration ₹118 (GST ₹18)
  const basis = sellerBasisItem({ total: 236, taxRate: 18, taxAmount: 18, promotion: { sellerFundedDiscount: 118 } });
  eq("Seller basis: total reduced by seller-funded discount", basis.total, 118);
  eq("Seller basis: GST recomputed on reduced value", basis.taxAmount, 18);
  eq("Seller basis: 10% commission on taxable ₹100", itemSellerCommission(basis, 10), 10);
  const plain = sellerBasisItem({ total: 236, taxRate: 18, taxAmount: 36 });
  eq("No seller-funded discount: item unchanged", [plain.total, plain.taxAmount], [236, 36]);
  const platform = sellerBasisItem({ total: 236, taxRate: 18, taxAmount: 36, promotion: { sellerFundedDiscount: 0 } });
  eq("Platform-funded offer: seller paid on full price", itemSellerCommission(platform, 10), 20);
  const free = sellerBasisItem({ total: 149, taxRate: 0, taxAmount: 0, promotion: { sellerFundedDiscount: 149 } });
  eq("Fully free seller-funded unit: base ₹0", [free.total, itemSellerCommission(free, 10)], [0, 0]);
}

// ── Mixed COD order: the rider never collects for a free Quick Commerce unit ──
{
  // QC: conditioner ₹149 (free), Courier: shampoo ₹199. Customer owes ₹199 in total.
  const rider = "rider-1";
  const qcItem = { _id: "qc-cond", seller: "s1", productType: "QUICK_COMMERCE", quantity: 1, total: 149, promotion: { promoDiscount: 149 } };
  const ecomItem = { _id: "ecom-sham", seller: "s1", productType: "ECOMMERCE", quantity: 1, total: 199, promotion: { promoDiscount: 0 } };
  const order = {
    _id: "6abe314298c31d92d0556701", orderType: "MIXED", status: "Out for Delivery", deliveryBoy: rider,
    paymentMethod: "COD", codAmountPending: 199, items: [qcItem, ecomItem],
    fulfillmentGroups: [
      { groupId: "FG_QC", fulfillmentType: "LOCAL_DELIVERY", status: "OutForDelivery", deliveryBoy: rider, items: ["qc-cond"], subtotal: 149, shippingFee: 0 },
      { groupId: "FG_ECOM", fulfillmentType: "COURIER_SHIPPING", status: "Shipped", items: ["ecom-sham"], subtotal: 199, shippingFee: 0 },
    ],
  };
  const ctx = getDeliveryPartnerQcContext(order, rider);
  eq("Rider collects ₹0 for a free QC unit (courier collects the ₹199)", ctx.assignedQcCodAmount, 0);
}

// ── Dynamic 50g+ free weight BOGO ─────────────────────────────────────────────
{
  const r = computeBogo([promo("p50", 1, 1, {}, { freeWeightGrams: 50 })], [line("L1", "sugar", 100, 2)]);
  eq("Free weight 50g: 2 units → 2 cycles → 100g free", r.applications[0]?.freeWeightGrams, 100);
  eq("Free weight 50g: line freeWeightGrams = 100g", r.lines["L1"].freeWeightGrams, 100);
  eq("Free weight 50g: discount stays ₹0 (bonus weight)", r.totalDiscount, 0);
}

{
  const r = computeBogo(
    [promo("p250", 2, 1, {}, { freeWeightGrams: 250, sameProductOnly: true })],
    [line("L1", "rice", 120, 3), line("L2", "dal", 90, 1)],
  );
  eq("Free weight 250g sameProductOnly: 3 rice + 1 dal → 1 cycle → 250g free", r.applications[0]?.freeWeightGrams, 250);
  eq("Free weight 250g: nudge for remaining rice & dal", r.nudges.length > 0, true);
}

console.log(`\nBOGO engine tests: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
