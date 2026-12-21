/**
 * Buy X Get Y: database-backed integration tests. Fully isolated.
 *
 * NEVER reads MONGODB_URI/MONGO_URI: starts an in-memory MongoDB replica set (transactions).
 * Shipping is forced to the mock provider and Shiprocket credentials are removed, so no
 * external call is possible. Expected values are worked out by hand from the business rules.
 *
 * Run: npm run test:bogo-integration
 */
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";

delete process.env.MONGODB_URI;
delete process.env.MONGO_URI;
delete process.env.SHIPROCKET_EMAIL;
delete process.env.SHIPROCKET_PASSWORD;
process.env.SHIPPING_PROVIDER = "mock";
process.env.NODE_ENV = "test";
process.env.USE_MOCK_PAYMENT = "true";
process.env.FINANCE_SCHEDULER_ENABLED = "false";

import Coupon from "../models/Coupon";
import Order from "../models/Order";
import OrderItem from "../models/OrderItem";
import Commission from "../models/Commission";
import Customer from "../models/Customer";
import Seller from "../models/Seller";
import Product from "../models/Product";
import Category from "../models/Category";
import AppSettings from "../models/AppSettings";
import {
  reservePromotionUsage,
  releasePromotionUsage,
  filterByPerUserLimit,
  evaluatePromotionsForLines,
  loadActivePromotionDocs,
} from "../services/promotionService";
import { buildPromotionPayload } from "../services/promotionValidation";
import {
  promotionAwareRefundForOrder,
  reconcileSellerFundedCommissions,
  unitsGoneBefore,
} from "../services/promotionSettlementService";
import { settleCancelledOrderItems } from "../services/orderPartCancellationService";
import { ensureSellerCommissions } from "../services/sellerSettlementService";
import { createOrder } from "../modules/customer/controllers/customerOrderController";
import Delivery from "../models/Delivery";
import Return from "../models/Return";
import { getOrderDetails as getDeliveryOrderDetails } from "../modules/delivery/controllers/deliveryOrderController";
import { getOrders as getSellerOrders } from "../modules/seller/controllers/orderController";
import { buildSellerInvoiceScope } from "../utils/sellerInvoiceScoping";
import { getFinanceKpis } from "../services/financeKpiService";

type Result = { name: string; pass: boolean; detail: string };
const results: Result[] = [];
const near = (a: number, b: number) => Math.abs((Number(a) || 0) - b) < 0.011;
async function check(name: string, fn: () => Promise<string | void>) {
  try {
    results.push({ name, pass: true, detail: (await fn()) || "" });
  } catch (e: any) {
    results.push({ name, pass: false, detail: (process.env.AUDIT_DEBUG ? e?.stack : e?.message) || String(e) });
  }
}
const expectEq = (label: string, actual: any, expected: number) => {
  if (!near(actual, expected)) throw new Error(`${label}: expected ${expected}, got ${actual}`);
};
const invokeHandler = (handler: any, req: any) =>
  new Promise<{ statusCode: number; body: any }>((resolve, reject) => {
    const res: any = {
      statusCode: 200,
      status(c: number) { this.statusCode = c; return this; },
      json(body: any) { resolve({ statusCode: this.statusCode, body }); return this; },
    };
    Promise.resolve(handler(req, res, (err: any) => { if (err) reject(err); })).catch(reject);
  });
const expectTrue = (label: string, v: any) => {
  if (!v) throw new Error(label);
};

let seq = 0;
const uniq = () => `${Date.now()}${++seq}`;
const day = 24 * 3600 * 1000;
const adminId = new mongoose.Types.ObjectId();

const mkCustomer = () => {
  const u = uniq();
  return Customer.create({ name: `Cust ${u}`, email: `c${u}@t.test`, phone: `9${u.slice(-9)}`, walletAmount: 0 });
};
const mkSeller = () => {
  const u = uniq();
  return Seller.create({
    sellerName: `Seller ${u}`, storeName: `Store ${u}`, email: `s${u}@t.test`, mobile: `8${u.slice(-9)}`,
    category: "General", commissionRate: 10, commission: 10, balance: 0, onHoldBalance: 0, status: "Approved",
  });
};
let category: any;
const mkProduct = (seller: any, price: number, extra: Record<string, any> = {}) =>
  Product.create({
    productName: `Prod ${uniq()}`, price, discPrice: price, stock: 100, isReturnable: true, maxReturnDays: 7,
    seller: seller._id, category: category._id, headerCategoryId: new mongoose.Types.ObjectId(),
    status: "Active", publish: true, productType: "ECOMMERCE", ...extra,
  });
const mkOffer = (extra: Record<string, any> = {}, bogo: Record<string, any> = {}) =>
  Coupon.create({
    code: `BOGO-${uniq()}`, title: "Test offer", discountType: "BuyXGetY", discountValue: 100,
    bogo: { buyQuantity: 1, getQuantity: 1, freeDiscountPercent: 100, ...bogo },
    startDate: new Date(Date.now() - day), endDate: new Date(Date.now() + 7 * day),
    isActive: true, createdBy: adminId, ...extra,
  });

const callCreateOrder = async (userId: string, body: any) => {
  const req: any = { user: { userId, userType: "Customer" }, body, app: { get: () => null }, headers: {} };
  const res: any = {
    statusCode: 200,
    body: null,
    status(code: number) { this.statusCode = code; return this; },
    json(payload: any) { this.body = payload; return this; },
  };
  await createOrder(req, res);
  return res;
};
const orderBody = (lines: { product: any; qty: number }[], extra: Record<string, any> = {}) => ({
  items: lines.map((l) => ({ product: { id: String(l.product._id), name: l.product.productName }, quantity: l.qty })),
  address: { name: "T", phone: "9999999999", address: "Street 1", city: "Indore", state: "MP", pincode: "452001", latitude: 22.7, longitude: 75.8 },
  paymentMethod: "COD",
  ...extra,
});

async function main() {
  const replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: "wiredTiger" } });
  await mongoose.connect(replSet.getUri());
  try {
    // Seed the minimum the checkout needs (all in memory)
    await AppSettings.getSettings();
    category = await Category.create({ name: `Cat ${uniq()}`, slug: `cat-${uniq()}`, status: "Active" });
    await Promise.all([Coupon.syncIndexes(), Order.syncIndexes(), Commission.syncIndexes()]);

    // ── Usage limits & concurrency ─────────────────────────────────────────────
    await check("25 concurrent checkouts on an offer limited to 5 uses → exactly 5 reserved", async () => {
      const offer = await mkOffer({ usageLimit: 5 });
      const results = await Promise.all(
        Array.from({ length: 25 }, () => reservePromotionUsage([{ promotionId: offer._id }])),
      );
      const ok = results.filter((r) => r.ok).length;
      const after: any = await Coupon.findById(offer._id).lean();
      expectEq("successful reservations", ok, 5);
      expectEq("usageCount", after.usageCount, 5);
    });

    await check("Failed reservation gives back the uses already taken in the same checkout", async () => {
      const a = await mkOffer();
      const b = await mkOffer({ usageLimit: 1, usageCount: 1 });
      const r = await reservePromotionUsage([{ promotionId: a._id }, { promotionId: b._id, title: "B" }]);
      expectTrue("reservation must fail", !r.ok);
      expectEq("first offer usageCount restored", ((await Coupon.findById(a._id).lean()) as any).usageCount, 0);
    });

    await check("Release is idempotent (two concurrent cancellations release one use)", async () => {
      const offer = await mkOffer({ usageCount: 3 });
      const cust = await mkCustomer();
      const order = await Order.create({
        orderNumber: `ORD${uniq()}`, customer: cust._id, customerName: "x", customerEmail: "x@t.test", customerPhone: "9",
        deliveryAddress: { address: "a", city: "c", pincode: "452001" }, subtotal: 0, tax: 0, shipping: 0, platformFee: 0,
        discount: 0, total: 0, paymentMethod: "COD", status: "Cancelled",
        appliedPromotions: [{ promotionId: offer._id, label: "BUY 1 GET 1 FREE", ownerType: "Admin", fundedBy: "PLATFORM", buyQuantity: 1, getQuantity: 1, freeDiscountPercent: 100 }],
        promotionUsageReserved: true,
      });
      const [x, y] = await Promise.all([
        releasePromotionUsage(await Order.findById(order._id)),
        releasePromotionUsage(await Order.findById(order._id)),
      ]);
      expectEq("released once", Number(x) + Number(y), 1);
      expectEq("usageCount", ((await Coupon.findById(offer._id).lean()) as any).usageCount, 2);
    });

    await check("Per-customer limit: a customer who used the offer no longer gets it; others do", async () => {
      const offer = await mkOffer({ usageLimitPerUser: 1 });
      const used = await mkCustomer();
      const fresh = await mkCustomer();
      await Order.create({
        orderNumber: `ORD${uniq()}`, customer: used._id, customerName: "x", customerEmail: "x@t.test", customerPhone: "9",
        deliveryAddress: { address: "a", city: "c", pincode: "452001" }, subtotal: 0, tax: 0, shipping: 0, platformFee: 0,
        discount: 0, total: 0, paymentMethod: "COD", status: "Received",
        appliedPromotions: [{ promotionId: offer._id, label: "BUY 1 GET 1 FREE", ownerType: "Admin", fundedBy: "PLATFORM", buyQuantity: 1, getQuantity: 1, freeDiscountPercent: 100 }],
      });
      const docs = [(await Coupon.findById(offer._id).lean()) as any];
      expectEq("used customer", (await filterByPerUserLimit(docs, String(used._id))).length, 0);
      expectEq("fresh customer", (await filterByPerUserLimit(docs, String(fresh._id))).length, 1);
    });

    await check("Inactive, expired, future and exhausted offers are not loaded", async () => {
      const live = await mkOffer();
      const off = await mkOffer({ isActive: false });
      const old = await mkOffer({ startDate: new Date(Date.now() - 9 * day), endDate: new Date(Date.now() - 2 * day) });
      const future = await mkOffer({ startDate: new Date(Date.now() + 2 * day), endDate: new Date(Date.now() + 9 * day) });
      const full = await mkOffer({ usageLimit: 2, usageCount: 2 });
      const ids = new Set((await loadActivePromotionDocs()).map((d: any) => String(d._id)));
      expectTrue("live loaded", ids.has(String(live._id)));
      for (const [n, d] of [["inactive", off], ["expired", old], ["future", future], ["exhausted", full]] as const) {
        expectTrue(`${n} must not load`, !ids.has(String((d as any)._id)));
      }
      await Coupon.updateMany({}, { $set: { isActive: false } }); // isolate later tests
    });

    // ── Validation & ownership ─────────────────────────────────────────────────
    await check("Seller cannot target another seller's product; server sets owner/funding", async () => {
      const s1 = await mkSeller();
      const s2 = await mkSeller();
      const p2 = await mkProduct(s2, 100);
      const bad = await buildPromotionPayload(
        { title: "x", startDate: new Date(), endDate: new Date(Date.now() + day), bogo: { buyQuantity: 1, getQuantity: 1, buyProductIds: [String(p2._id)] } },
        { ownerType: "Seller", sellerId: String(s1._id) },
      );
      expectTrue("must reject foreign product", !bad.ok && /own products/.test(bad.message || ""));
      const good = await buildPromotionPayload(
        { title: "x", startDate: new Date(), endDate: new Date(Date.now() + day), ownerType: "Admin", fundedBy: "PLATFORM", usageCount: 99, bogo: { buyQuantity: 2, getQuantity: 1 } },
        { ownerType: "Seller", sellerId: String(s1._id) },
      );
      expectTrue("valid payload", good.ok);
      expectTrue("owner forced to Seller", good.data!.ownerType === "Seller" && good.data!.fundedBy === "SELLER");
      expectTrue("usageCount not copied", good.data!.usageCount === undefined);
      expectTrue("code generated", /^BOGO-[0-9A-F]{8}$/.test(good.data!.code));
      for (const body of [
        { title: "x", startDate: new Date(), endDate: new Date(), bogo: { buyQuantity: 0, getQuantity: 1 } },
        { title: "x", startDate: new Date(), endDate: new Date(), bogo: { buyQuantity: 1, getQuantity: 1, freeDiscountPercent: 150 } },
        { title: "x", startDate: new Date(Date.now() + day), endDate: new Date(), bogo: { buyQuantity: 1, getQuantity: 1 } },
        { title: "", startDate: new Date(), endDate: new Date(), bogo: { buyQuantity: 1, getQuantity: 1 } },
      ]) {
        const r = await buildPromotionPayload(body, { ownerType: "Admin" });
        expectTrue(`must reject ${JSON.stringify(body.bogo)} / title "${body.title}"`, !r.ok);
      }
    });

    // ── Checkout (createOrder) ─────────────────────────────────────────────────
    let platformOrder: any;
    await check("Checkout applies admin B1G1 automatically: cheaper item free, totals and snapshot stored", async () => {
      const offer = await mkOffer({ title: "Haircare B1G1" });
      const seller = await mkSeller();
      const shampoo = await mkProduct(seller, 199);
      const conditioner = await mkProduct(seller, 149);
      const cust = await mkCustomer();
      const res = await callCreateOrder(String(cust._id), orderBody([{ product: shampoo, qty: 1 }, { product: conditioner, qty: 1 }]));
      if (res.statusCode !== 201) throw new Error(`createOrder ${res.statusCode}: ${res.body?.message}`);
      const order: any = await Order.findById(res.body.data._id).lean();
      const items: any[] = await OrderItem.find({ order: order._id }).lean();
      const cond = items.find((i) => String(i.product) === String(conditioner._id));
      const sham = items.find((i) => String(i.product) === String(shampoo._id));
      expectEq("promotionDiscount", order.promotionDiscount, 149);
      expectEq("order.discount (coupon + promo)", order.discount, 149);
      expectEq("subtotal stays gross", order.subtotal, 348);
      expectEq("total", order.total, 348 - 149 + (order.platformFee || 0) + (order.shipping || 0) + (order.smallCartFee || 0));
      expectEq("conditioner free units", cond.promotion.freeQuantity, 1);
      expectEq("conditioner promo discount", cond.promotion.promoDiscount, 149);
      expectEq("platform-funded", cond.promotion.platformFundedDiscount, 149);
      expectEq("shampoo promo discount", sham.promotion.promoDiscount, 0);
      expectTrue("snapshot stored", order.appliedPromotions?.length === 1 && order.appliedPromotions[0].label === "BUY 1 GET 1 FREE");
      expectTrue("usage reserved flag", order.promotionUsageReserved === true);
      expectEq("usage reserved on offer", ((await Coupon.findById(offer._id).lean()) as any).usageCount, 1);
      platformOrder = { order, items, cust, offer, shampoo, conditioner };
      await Coupon.updateOne({ _id: offer._id }, { $set: { isActive: false } });
    });

    await check("Coupon code applies after BOGO (10% of the post-offer amount)", async () => {
      const offer = await mkOffer();
      await Coupon.create({
        code: `TEN${uniq()}`.slice(0, 12), discountType: "Percentage", discountValue: 10, startDate: new Date(Date.now() - day),
        endDate: new Date(Date.now() + day), isActive: true, createdBy: adminId,
      });
      const code = ((await Coupon.findOne({ discountType: "Percentage" }).sort({ createdAt: -1 }).lean()) as any).code;
      const seller = await mkSeller();
      const p = await mkProduct(seller, 200);
      const cust = await mkCustomer();
      const res = await callCreateOrder(String(cust._id), orderBody([{ product: p, qty: 2 }], { couponCode: code }));
      if (res.statusCode !== 201) throw new Error(`createOrder ${res.statusCode}: ${res.body?.message}`);
      const order: any = await Order.findById(res.body.data._id).lean();
      expectEq("promotionDiscount", order.promotionDiscount, 200);
      expectEq("couponDiscount = 10% of 200", order.couponDiscount, 20);
      expectEq("discount total", order.discount, 220);
      await Coupon.updateOne({ _id: offer._id }, { $set: { isActive: false } });
    });

    await check("A BOGO offer code typed as a coupon code is ignored (no double discount)", async () => {
      const offer = await mkOffer();
      const seller = await mkSeller();
      const p = await mkProduct(seller, 100);
      const cust = await mkCustomer();
      const res = await callCreateOrder(String(cust._id), orderBody([{ product: p, qty: 2 }], { couponCode: offer.code }));
      if (res.statusCode !== 201) throw new Error(`createOrder ${res.statusCode}: ${res.body?.message}`);
      const order: any = await Order.findById(res.body.data._id).lean();
      expectEq("discount = BOGO only", order.discount, 100);
      expectTrue("no coupon code stored", !order.couponCode);
      await Coupon.updateOne({ _id: offer._id }, { $set: { isActive: false } });
    });

    await check("Offer that hit its limit between cart and checkout → 409, no order, stock restored", async () => {
      const offer = await mkOffer({ usageLimit: 1 });
      const seller = await mkSeller();
      const p = await mkProduct(seller, 100);
      const cust = await mkCustomer();
      // Simulate the race: offer is evaluated as live, then someone else takes the last use.
      const origFindOneAndUpdate = Coupon.findOneAndUpdate.bind(Coupon);
      await Coupon.updateOne({ _id: offer._id }, { $set: { usageCount: 0 } });
      (Coupon as any).findOneAndUpdate = async (...args: any[]) => {
        await Coupon.updateOne({ _id: offer._id }, { $set: { usageCount: 1 } });
        (Coupon as any).findOneAndUpdate = origFindOneAndUpdate;
        return (origFindOneAndUpdate as any)(...args);
      };
      const before = await Order.countDocuments({ customer: cust._id });
      const res = await callCreateOrder(String(cust._id), orderBody([{ product: p, qty: 2 }]));
      (Coupon as any).findOneAndUpdate = origFindOneAndUpdate;
      expectEq("status", res.statusCode, 409);
      expectEq("orders created", (await Order.countDocuments({ customer: cust._id })) - before, 0);
      expectEq("stock untouched", ((await Product.findById(p._id).lean()) as any).stock, 100);
      await Coupon.updateOne({ _id: offer._id }, { $set: { isActive: false } });
    });

    // ── Cancellation with claw-back (platform-funded) ───────────────────────────
    await check("Cancel the free item of a COD B1G1 order → nothing owed back (COD unchanged)", async () => {
      if (!platformOrder) throw new Error("depends on checkout test");
      const { order, items, conditioner } = platformOrder;
      const cond = items.find((i: any) => String(i.product) === String(conditioner._id));
      const codBefore = order.codAmountPending;
      const r = await settleCancelledOrderItems(String(order._id), [String(cond._id)]);
      const after: any = await Order.findById(order._id).lean();
      expectTrue(`settled (${r.message})`, r.success);
      expectEq("COD reduced", r.codReduced, 0);
      expectEq("COD pending unchanged", after.codAmountPending, codBefore);
    });

    await check("Then cancel the buy item → order fully cancelled, offer use released", async () => {
      const { order, items, shampoo, offer } = platformOrder;
      const sham = items.find((i: any) => String(i.product) === String(shampoo._id));
      const r = await settleCancelledOrderItems(String(order._id), [String(sham._id)]);
      const after: any = await Order.findById(order._id).lean();
      expectTrue(`settled (${r.message})`, r.success);
      expectTrue("order cancelled", after.status === "Cancelled");
      expectEq("COD pending", after.codAmountPending, 0);
      expectTrue("release flag", after.promotionUsageReleased === true);
      expectEq("offer usage given back", ((await Coupon.findById(offer._id).lean()) as any).usageCount, 0);
    });

    await check("Cancel the buy item, keep the free one → COD reduced by buy − free (₹50)", async () => {
      const offer = await mkOffer();
      const seller = await mkSeller();
      const shampoo = await mkProduct(seller, 199);
      const conditioner = await mkProduct(seller, 149);
      const cust = await mkCustomer();
      const res = await callCreateOrder(String(cust._id), orderBody([{ product: shampoo, qty: 1 }, { product: conditioner, qty: 1 }]));
      if (res.statusCode !== 201) throw new Error(`createOrder ${res.statusCode}: ${res.body?.message}`);
      const order: any = await Order.findById(res.body.data._id).lean();
      const sham: any = await OrderItem.findOne({ order: order._id, product: shampoo._id }).lean();
      const r = await settleCancelledOrderItems(String(order._id), [String(sham._id)]);
      const after: any = await Order.findById(order._id).lean();
      expectEq("COD reduced", r.codReduced, 50);
      expectEq("COD pending", after.codAmountPending, order.codAmountPending - 50);
      await Coupon.updateOne({ _id: offer._id }, { $set: { isActive: false } });
    });

    // ── Seller-funded offers: commission base and reconciliation ────────────────
    await check("Seller-funded B1G1: seller commission/payout on the reduced amount; GST on the seller's consideration", async () => {
      const seller = await mkSeller();
      const offer = await mkOffer({ ownerType: "Seller", seller: seller._id, fundedBy: "SELLER", createdBy: seller._id });
      const shampoo = await mkProduct(seller, 199);
      const conditioner = await mkProduct(seller, 149);
      const cust = await mkCustomer();
      const res = await callCreateOrder(String(cust._id), orderBody([{ product: shampoo, qty: 1 }, { product: conditioner, qty: 1 }]));
      if (res.statusCode !== 201) throw new Error(`createOrder ${res.statusCode}: ${res.body?.message}`);
      const order: any = await Order.findById(res.body.data._id).lean();
      expectEq("sellerFundedPromotionDiscount", order.sellerFundedPromotionDiscount, 149);
      const items: any[] = await OrderItem.find({ order: order._id });
      await ensureSellerCommissions(order._id, items, "COURIER_COD");
      const comms: any[] = await Commission.find({ order: order._id, type: "SELLER" }).lean();
      const byItem = new Map(comms.map((c) => [String(c.orderItem), c]));
      const cond = items.find((i) => String(i.product) === String(conditioner._id))!;
      const sham = items.find((i) => String(i.product) === String(shampoo._id))!;
      expectEq("free item commission base", byItem.get(String(cond._id)).orderAmount, 0);
      expectEq("buy item commission base", byItem.get(String(sham._id)).orderAmount, 199);
      expectEq("free item GST snapshot", cond.taxAmount, 0);
      await Coupon.updateOne({ _id: offer._id }, { $set: { isActive: false } });
    });

    await check("Seller-funded: return the buy unit → refund ₹50; seller moved from ₹179.10 to ₹134.10 on hold", async () => {
      // Hand-built delivered order (OnHold commissions), 0% GST, 10% commission
      const seller = await mkSeller();
      const cust = await mkCustomer();
      const pBuy = await mkProduct(seller, 199);
      const pFree = await mkProduct(seller, 149);
      const promoId = new mongoose.Types.ObjectId();
      const order: any = await Order.create({
        orderNumber: `ORD${uniq()}`, customer: cust._id, customerName: "x", customerEmail: "x@t.test", customerPhone: "9",
        deliveryAddress: { address: "a", city: "c", pincode: "452001" }, subtotal: 348, tax: 0, shipping: 0, platformFee: 0,
        discount: 149, couponDiscount: 0, promotionDiscount: 149, sellerFundedPromotionDiscount: 149, total: 199,
        paymentMethod: "Online", paymentStatus: "Paid", status: "Delivered",
        appliedPromotions: [{ promotionId: promoId, label: "BUY 1 GET 1 FREE", ownerType: "Seller", seller: seller._id, fundedBy: "SELLER", buyQuantity: 1, getQuantity: 1, freeDiscountPercent: 100, buyProductIds: [], getProductIds: [], buyCategoryIds: [], getCategoryIds: [], sameProductOnly: false }],
      });
      const mk = (p: any, price: number, sf: number, free: number) =>
        OrderItem.create({
          order: order._id, product: p._id, seller: seller._id, productName: p.productName, unitPrice: price, quantity: 1,
          total: price, commissionRate: 10, taxRate: 0, taxAmount: 0, status: "Delivered", productType: "ECOMMERCE", fulfillmentType: "COURIER_SHIPPING",
          promotion: { promotionIds: [String(promoId)], freeQuantity: free, promoDiscount: sf, platformFundedDiscount: 0, sellerFundedDiscount: sf },
        });
      const buy = await mk(pBuy, 199, 0, 0);
      const free = await mk(pFree, 149, 149, 1);
      await Commission.create([
        { order: order._id, orderItem: buy._id, seller: seller._id, type: "SELLER", orderAmount: 199, commissionRate: 10, commissionAmount: 19.9, status: "OnHold" },
        { order: order._id, orderItem: free._id, seller: seller._id, type: "SELLER", orderAmount: 0, commissionRate: 10, commissionAmount: 0, status: "OnHold" },
      ]);
      await Seller.updateOne({ _id: seller._id }, { $set: { onHoldBalance: 179.1 } });

      const items = await OrderItem.find({ order: order._id });
      const goneBefore = await unitsGoneBefore(order._id, items, null);
      const leaving = { [String(buy._id)]: 1 };
      const refund = promotionAwareRefundForOrder(order, items, goneBefore, leaving);
      expectEq("customer refund", refund.refund, 50);
      const recon = await reconcileSellerFundedCommissions({ order, items, goneBefore, leaving, eventKey: "T1" });
      expectEq("seller net delta", recon.netDelta, -45);
      const s: any = await Seller.findById(seller._id).lean();
      expectEq("seller on hold", s.onHoldBalance, 134.1);
      const cBuy: any = await Commission.findOne({ orderItem: buy._id }).lean();
      const cFree: any = await Commission.findOne({ orderItem: free._id }).lean();
      expectTrue("returned line commission cancelled", cBuy.status === "Cancelled");
      expectEq("kept line base", cFree.orderAmount, 149);
      expectEq("kept line commission", cFree.commissionAmount, 14.9);
      // Idempotent: running the same event again changes nothing
      const again = await reconcileSellerFundedCommissions({ order, items: await OrderItem.find({ order: order._id }), goneBefore, leaving, eventKey: "T1" });
      expectEq("second run delta", again.netDelta, 0);
      expectEq("seller on hold after rerun", ((await Seller.findById(seller._id).lean()) as any).onHoldBalance, 134.1);
    });

    await check("Delivery order detail does not double-subtract BOGO and matches codAmountToCollect", async () => {
      const seller = await mkSeller();
      const cust = await mkCustomer();
      const prod = await mkProduct(seller, 100, { productType: "QUICK_COMMERCE" });
      const rider: any = await Delivery.create({
        name: "Rider BOGO",
        mobile: `98${String(uniq()).slice(-8)}`,
        email: `rider${uniq()}@t.test`,
        password: "hashedpassword",
        city: "Indore",
        status: "Active",
        isOnline: true,
      });
      const promoId = new mongoose.Types.ObjectId();
      const order: any = await Order.create({
        orderNumber: `ORD${uniq()}`,
        customer: cust._id,
        customerName: "Cust",
        customerEmail: "c@t.test",
        customerPhone: "9999999999",
        deliveryAddress: { address: "a", city: "Indore", pincode: "452001" },
        subtotal: 200,
        tax: 0,
        shipping: 20,
        platformFee: 0,
        smallCartFee: 0,
        tipAmount: 0,
        discount: 110,
        couponDiscount: 10,
        promotionDiscount: 100,
        sellerFundedPromotionDiscount: 0,
        total: 110,
        codAmountPending: 110,
        paymentMethod: "COD",
        paymentStatus: "Pending",
        status: "Received",
        orderType: "QUICK_COMMERCE",
        deliveryBoy: rider._id,
      });
      const item: any = await OrderItem.create({
        order: order._id,
        product: prod._id,
        seller: seller._id,
        productName: prod.productName,
        unitPrice: 100,
        quantity: 2,
        total: 200,
        commissionRate: 10,
        taxRate: 0,
        taxAmount: 0,
        status: "Pending",
        productType: "QUICK_COMMERCE",
        fulfillmentType: "LOCAL_DELIVERY",
        promotion: {
          promotionIds: [String(promoId)],
          freeQuantity: 1,
          promoDiscount: 100,
          platformFundedDiscount: 100,
          sellerFundedDiscount: 0,
        },
      });
      order.items = [item._id];
      order.fulfillmentGroups = [{
        groupId: "qc-1",
        fulfillmentType: "LOCAL_DELIVERY",
        seller: seller._id,
        deliveryBoy: rider._id,
        items: [item._id],
        subtotal: 200,
        shippingFee: 20,
        status: "Pending",
      }];
      await order.save();

      const { statusCode, body: payload } = await invokeHandler(getDeliveryOrderDetails, {
        params: { id: String(order._id) },
        user: { userId: String(rider._id) },
      });
      expectEq("HTTP 200", statusCode, 200);
      expectEq("assignedSubtotal (post-BOGO)", payload.data.assignedSubtotal, 100);
      expectEq("assignedTotal", payload.data.assignedTotal, 120);
      expectEq("promotionDiscount", payload.data.promotionDiscount, 100);
      expectEq("couponDiscount (non-BOGO only)", payload.data.couponDiscount, 10);
      expectEq("net collectible", payload.data.assignedTotal - payload.data.couponDiscount, payload.data.codAmountToCollect);
      expectEq("item promotion discount forwarded", payload.data.items[0].promotion.promoDiscount, 100);
    });

    await check("Seller invoice scoping and order list respect BOGO discounts", async () => {
      const seller = await mkSeller();
      const cust = await mkCustomer();
      const prod = await mkProduct(seller, 100, { productType: "QUICK_COMMERCE" });
      const promoId = new mongoose.Types.ObjectId();
      const order: any = await Order.create({
        orderNumber: `ORD${uniq()}`,
        customer: cust._id,
        customerName: "Cust",
        customerEmail: "c@t.test",
        customerPhone: "9999999999",
        deliveryAddress: { address: "a", city: "Indore", pincode: "452001" },
        subtotal: 200,
        tax: 0,
        shipping: 20,
        platformFee: 0,
        discount: 100,
        couponDiscount: 0,
        promotionDiscount: 100,
        sellerFundedPromotionDiscount: 100,
        total: 120,
        paymentMethod: "COD",
        paymentStatus: "Pending",
        status: "Received",
        orderType: "QUICK_COMMERCE",
        orderDate: new Date(),
        estimatedDeliveryDate: new Date(),
      });
      const item: any = await OrderItem.create({
        order: order._id,
        product: prod._id,
        seller: seller._id,
        productName: prod.productName,
        unitPrice: 100,
        quantity: 2,
        total: 200,
        commissionRate: 10,
        taxRate: 0,
        taxAmount: 0,
        status: "Pending",
        productType: "QUICK_COMMERCE",
        fulfillmentType: "LOCAL_DELIVERY",
        promotion: {
          promotionIds: [String(promoId)],
          freeQuantity: 1,
          promoDiscount: 100,
          platformFundedDiscount: 0,
          sellerFundedDiscount: 100,
        },
      });
      order.items = [item._id];
      const groups = [{
        groupId: "qc-1",
        fulfillmentType: "LOCAL_DELIVERY",
        seller: seller._id,
        items: [item._id],
        subtotal: 200,
        shippingFee: 20,
      }];
      order.fulfillmentGroups = groups;
      await order.save();

      const scope = buildSellerInvoiceScope([item], groups, "QUICK_COMMERCE");
      expectEq("scoped subtotal", scope.subtotal, 200);
      expectEq("scoped BOGO discount", scope.discount, 100);
      expectEq("scoped total net of BOGO", scope.total, 120);

      const { body: listPayload } = await invokeHandler(getSellerOrders, {
        query: { page: "1", limit: "10" },
        user: { userId: String(seller._id) },
      });
      const found = (listPayload.data || []).find((o: any) => String(o.id) === String(order._id));
      expectEq("seller order list net amount (seller-funded deducted)", found.amount, 100);
    });

    await check("Finance KPI does not double-subtract returned seller-funded BOGO from couponCostNet", async () => {
      const seller = await mkSeller();
      const cust = await mkCustomer();
      const prod = await mkProduct(seller, 100);
      const futureRangeStart = new Date("2099-01-01T00:00:00.000Z");
      const futureRangeEnd = new Date("2099-01-02T00:00:00.000Z");
      const orderDate = new Date("2099-01-01T12:00:00.000Z");

      // Order 1: Seller-funded B1G1 ₹100 x 2, customer paid ₹100, returned 1 free unit for ₹0 refund
      const o1: any = await Order.create({
        orderNumber: `ORD${uniq()}`, customer: cust._id, customerName: "c1", customerEmail: "c1@t.test", customerPhone: "9",
        deliveryAddress: { address: "a", city: "c", pincode: "452001" }, subtotal: 200, tax: 0, shipping: 0, platformFee: 0,
        discount: 100, couponDiscount: 0, promotionDiscount: 100, sellerFundedPromotionDiscount: 100, total: 100,
        paymentMethod: "Online", paymentStatus: "Paid", status: "Delivered", orderDate,
      });
      const it1: any = await OrderItem.create({
        order: o1._id, product: prod._id, seller: seller._id, productName: prod.productName, unitPrice: 100, quantity: 2,
        total: 200, commissionRate: 10, taxRate: 0, taxAmount: 0, status: "Delivered",
        promotion: { promotionIds: ["p1"], freeQuantity: 1, promoDiscount: 100, platformFundedDiscount: 0, sellerFundedDiscount: 100 },
      });
      await Return.create({
        order: o1._id, orderItem: it1._id, customer: cust._id, reason: "Damaged", status: "Completed",
        quantity: 1, refundAmount: 0,
      });

      // Order 2: Platform-funded coupon ₹30 on ₹200 order
      const o2: any = await Order.create({
        orderNumber: `ORD${uniq()}`, customer: cust._id, customerName: "c2", customerEmail: "c2@t.test", customerPhone: "9",
        deliveryAddress: { address: "a", city: "c", pincode: "452001" }, subtotal: 200, tax: 0, shipping: 0, platformFee: 0,
        discount: 30, couponDiscount: 30, promotionDiscount: 0, sellerFundedPromotionDiscount: 0, total: 170,
        paymentMethod: "Online", paymentStatus: "Paid", status: "Delivered", orderDate,
      });
      await OrderItem.create({
        order: o2._id, product: prod._id, seller: seller._id, productName: prod.productName, unitPrice: 200, quantity: 1,
        total: 200, commissionRate: 10, taxRate: 0, taxAmount: 0, status: "Delivered",
      });

      const kpi = await getFinanceKpis({ from: futureRangeStart, to: futureRangeEnd });
      expectEq("sellerFundedPromotionDiscount", kpi.sellerFundedPromotionDiscount, 100);
      expectEq("returnedCouponShare excludes seller-funded BOGO", kpi.returnedCouponShare, 0);
      expectEq("couponCostNet stays ₹30 (Order 2 platform coupon)", kpi.couponCostNet, 30);
    });

    await check("Wholesale B15G1 checkout applies automatically on wholesale unit price", async () => {
      await Coupon.updateMany({}, { $set: { isActive: false } });
      await AppSettings.updateOne({}, { $set: { "wholesaleSettings.wholesaleEnabled": true } });
      const wsCat = await Category.create({ name: `WSCat ${uniq()}`, slug: `ws-cat-${uniq()}`, status: "Active", wholesaleEnabled: true });
      const wsSeller = await Seller.create({
        sellerName: `WSSeller ${uniq()}`, storeName: `WSStore ${uniq()}`, email: `ws${uniq()}@t.test`, mobile: `7${uniq().slice(-9)}`,
        category: "General", commissionRate: 10, commission: 10, balance: 0, onHoldBalance: 0, status: "Approved", wholesaleEnabled: true,
      });
      const mirchi = await Product.create({
        productName: `SPECIAL MORA MIRCHI ${uniq()}`, price: 550, discPrice: 550, stock: 159, isReturnable: true, maxReturnDays: 7,
        seller: wsSeller._id, category: wsCat._id, headerCategoryId: new mongoose.Types.ObjectId(),
        status: "Active", publish: true, productType: "ECOMMERCE",
        wholesaleEnabled: true, wholesalePrice: 239, wholesaleMinimumQuantity: 15,
      });
      await mkOffer({ title: "CUSTUMBER HAPPY" }, { buyQuantity: 15, getQuantity: 1, sameProductOnly: true, buyProductIds: [String(mirchi._id)] });
      const cust = await mkCustomer();
      const res = await callCreateOrder(String(cust._id), {
        items: [{ product: { id: String(mirchi._id), name: mirchi.productName }, quantity: 16, isWholesale: true }],
        address: { name: "T", phone: "9999999999", address: "Street 1", city: "Indore", state: "MP", pincode: "452001", latitude: 22.7, longitude: 75.8 },
        paymentMethod: "COD",
      });
      if (res.statusCode !== 201) throw new Error(`wholesale createOrder ${res.statusCode}: ${res.body?.message}`);
      const order: any = await Order.findById(res.body.data._id).lean();
      const items: any[] = await OrderItem.find({ order: order._id }).lean();
      expectEq("wholesale subtotal (16 × 239)", order.subtotal, 3824);
      expectEq("wholesale promotionDiscount (1 free × 239)", order.promotionDiscount, 239);
      expectEq("OrderItem unitPrice", items[0].unitPrice, 239);
      expectTrue("OrderItem isWholesale", items[0].isWholesale === true);
      expectEq("OrderItem freeQuantity", items[0].promotion?.freeQuantity, 1);
      expectEq("OrderItem promoDiscount", items[0].promotion?.promoDiscount, 239);
    });
  } finally {
    await mongoose.disconnect();
    await replSet.stop();
  }

  const failed = results.filter((r) => !r.pass);
  for (const r of results) console.log(`${r.pass ? "PASS" : "FAIL"} ${r.name}${r.detail ? `\n   ${r.detail}` : ""}`);
  console.log(`\nBOGO integration tests: ${results.length - failed.length} passed, ${failed.length} failed`);
  process.exit(failed.length > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
