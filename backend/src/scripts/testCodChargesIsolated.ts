/**
 * Fixed courier shipping + COD charges (admin Billing & Charges → Shipping & COD Charges).
 * Also guards that no live carrier rate is used for the customer's shipping charge.
 *
 * NEVER reads MONGODB_URI/MONGO_URI: in-memory MongoDB replica set only. No Shiprocket calls
 * (mock courier).
 * Run: npm run test:cod-charges
 */
import assert from "node:assert/strict";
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

import Order from "../models/Order";
import Customer from "../models/Customer";
import Seller from "../models/Seller";
import Product from "../models/Product";
import Category from "../models/Category";
import Cart from "../models/Cart";
import AppSettings from "../models/AppSettings";
import { createOrder, switchOrderToCod } from "../modules/customer/controllers/customerOrderController";
import { addToCart, getCart } from "../modules/customer/controllers/customerCartController";
import { updateAppSettings } from "../modules/admin/controllers/adminSettingsController";
import * as cartCharges from "../services/cartChargesService";
import { evaluateCodCharge, evaluateCourierShipping, validateCourierChargeSettings } from "../services/cartChargesService";
import * as shippingService from "../services/shipping/shippingService";
import { computeShippingRecovery } from "../services/shipping/shippingRecoveryService";
import { buildShiprocketForwardPayload, shiprocketProvider } from "../services/shipping/shiprocketProvider";

const results: string[] = [];
async function check(name: string, fn: () => Promise<void> | void) {
  try { await fn(); results.push(`PASS ${name}`); } catch (e: any) { results.push(`FAIL ${name}\n     ${e?.message || e}`); }
}

// Resolves when the handler responds: asyncHandler-wrapped controllers do not return their promise.
const call = (handler: any, req: any): Promise<any> =>
  new Promise((resolve, reject) => {
    const res: any = {
      statusCode: 200,
      body: null,
      status(code: number) { this.statusCode = code; return this; },
      json(payload: any) { this.body = payload; resolve(this); return this; },
    };
    Promise.resolve(
      handler({ app: { get: () => null }, headers: {}, query: {}, params: {}, ...req }, res, (e: any) => (e ? reject(e) : resolve(res))),
    ).catch(reject);
  });

let seq = 0;
const uniq = () => `${Date.now()}${++seq}`;
const INDORE = { lat: 22.7196, lng: 75.8577 };

const COD_FIXED_50 = { enabled: true, type: "FIXED", value: 50, minCharge: 0, maxCharge: 0 };

async function unitChecks() {
  // ── COD charge rules ────────────────────────────────────────────────────────
  await check("COD fixed: ₹50 on a COD order with courier items", () => {
    assert.equal(evaluateCodCharge({ codChargeConfig: COD_FIXED_50 }, { isCod: true, courierValue: 364 }).charge, 50);
  });
  await check("COD percentage: 2% of ₹364 = ₹7.28", () => {
    const s = { codChargeConfig: { enabled: true, type: "PERCENTAGE", value: 2, minCharge: 0, maxCharge: 0 } };
    assert.equal(evaluateCodCharge(s, { isCod: true, courierValue: 364 }).charge, 7.28);
  });
  await check("COD min/max: 2% with min ₹30 → ₹30; 5% of ₹2000 with max ₹40 → ₹40", () => {
    const min = { codChargeConfig: { enabled: true, type: "PERCENTAGE", value: 2, minCharge: 30, maxCharge: 0 } };
    assert.equal(evaluateCodCharge(min, { isCod: true, courierValue: 364 }).charge, 30);
    const max = { codChargeConfig: { enabled: true, type: "PERCENTAGE", value: 5, minCharge: 0, maxCharge: 40 } };
    assert.equal(evaluateCodCharge(max, { isCod: true, courierValue: 2000 }).charge, 40);
  });
  await check("no COD charge: prepaid, disabled, or no courier items", () => {
    assert.equal(evaluateCodCharge({ codChargeConfig: COD_FIXED_50 }, { isCod: false, courierValue: 364 }).charge, 0);
    assert.equal(evaluateCodCharge({ codChargeConfig: { ...COD_FIXED_50, enabled: false } }, { isCod: true, courierValue: 364 }).charge, 0);
    assert.equal(evaluateCodCharge({ codChargeConfig: COD_FIXED_50 }, { isCod: true, courierValue: 0 }).charge, 0);
    assert.equal(evaluateCodCharge({}, { isCod: true, courierValue: 364 }).charge, 0, "old settings (no config) → off");
  });

  // ── Courier shipping rules ──────────────────────────────────────────────────
  const sub = { ecomSubtotal: 364, cartSubtotal: 364 };
  await check("fixed shipping: ₹40 below the ₹499 threshold, free at/above it", () => {
    const s = { ecommerceShippingFee: 40, ecommerceFreeShippingThreshold: 499 };
    const r = evaluateCourierShipping(s, sub);
    assert.deepEqual([r.fee, r.freeThreshold, r.amountToFree], [40, 499, 135]);
    assert.equal(evaluateCourierShipping(s, { ecomSubtotal: 499, cartSubtotal: 499 }).fee, 0);
  });
  await check("free shipping: courier threshold 0 → falls back to the global free-delivery threshold", () => {
    const s = { ecommerceShippingFee: 40, ecommerceFreeShippingThreshold: 0, freeDeliveryThreshold: 300 };
    assert.equal(evaluateCourierShipping(s, sub).fee, 0);
    assert.equal(evaluateCourierShipping(s, { ecomSubtotal: 200, cartSubtotal: 200 }).fee, 40);
  });
  await check("shipping disabled → ₹0", () => {
    assert.equal(evaluateCourierShipping({ ecommerceShippingEnabled: false, ecommerceShippingFee: 90 }, sub).fee, 0);
  });
  await check("regression: leftover dynamic settings are ignored → the fixed fee is charged", () => {
    const s = {
      ecommerceShippingFee: 90, ecommerceFreeShippingThreshold: 0,
      ecommerceShippingChargeType: "DYNAMIC", ecommerceShippingMinCharge: 150, ecommerceShippingMaxCharge: 60,
    };
    assert.equal(evaluateCourierShipping(s, sub).fee, 90);
  });
  await check("regression: no live-rate code remains (charge service, shipping service, Shiprocket provider)", () => {
    for (const name of ["needsDynamicCourierQuote", "getCourierShippingConfig"]) {
      assert.equal((cartCharges as any)[name], undefined, `cartChargesService.${name} still exported`);
    }
    for (const name of ["quoteCourierShippingForOrder", "clearFreightQuoteCache", "DEFAULT_ITEM_WEIGHT_KG"]) {
      assert.equal((shippingService as any)[name], undefined, `shippingService.${name} still exported`);
    }
    assert.equal((shiprocketProvider as any).quoteFreight, undefined, "Shiprocket quoteFreight still present");
    assert.equal(typeof shippingService.syncShipmentProviderCharges, "function", "actual-cost sync must stay");
    assert.equal(typeof (shiprocketProvider as any).getShipmentCharges, "function", "actual-cost read must stay");
    assert.equal(typeof shiprocketProvider.createShipment, "function", "booking must stay");
  });
  // ── Settings validation ─────────────────────────────────────────────────────
  await check("settings validation rejects bad COD / shipping settings", () => {
    assert.match(String(validateCourierChargeSettings({ codChargeConfig: { enabled: true, type: "PERCENTAGE", value: 150 } })), /100%/);
    assert.match(String(validateCourierChargeSettings({ codChargeConfig: { enabled: true, type: "FIXED", value: 10, minCharge: 50, maxCharge: 20 } })), /Minimum COD/);
    assert.match(String(validateCourierChargeSettings({ codChargeConfig: { enabled: true, type: "FIXED", value: 0 } })), /greater than 0/);
    assert.match(String(validateCourierChargeSettings({ codChargeConfig: { type: "BOGUS" } })), /COD charge type/);
    assert.match(String(validateCourierChargeSettings({ ecommerceShippingFee: -5 })), /0 or more/);
    assert.equal(validateCourierChargeSettings({ codChargeConfig: COD_FIXED_50, ecommerceShippingFee: 90 }), null);
  });

  // ── Shiprocket payload: COD charge reaches the carrier exactly once ─────────
  await check("Shiprocket payload: COD charge is inside transaction_charges once; carrier collects exactly the COD amount", () => {
    // items 268 + shipping 90 + platform fee 6 + COD charge 51 = 415 to collect
    const payload: any = buildShiprocketForwardPayload({
      idempotencyKey: "OLV-test-1", orderId: "o", fulfillmentGroupId: "g", source: "CUSTOMER_ORDER",
      customerName: "C", customerPhone: "9000000000",
      shippingAddress: { address: "A", city: "Indore", pincode: "452001" },
      items: [{ productId: "p".repeat(24), productName: "Chikki", quantity: 2, unitPrice: 134 }],
      subtotal: 268, shippingCharges: 90, paymentMethod: "COD", codAmount: 415,
      pickupDetails: { sellerId: "s", sellerName: "S", pickupAddress: "", pickupPincode: "370110", pickupLocationName: "X" },
    } as any);
    assert.equal(payload.payment_method, "COD");
    assert.equal(payload.transaction_charges, 57, "platform fee 6 + COD charge 51");
    assert.equal(payload.total_discount, 0);
    assert.equal(payload.sub_total + payload.shipping_charges + payload.transaction_charges - payload.total_discount, 415);
  });

  // ── Recovery maths (the 21 Dec live order, with a ₹51 COD charge) ──────────
  await check("recovery: ₹90 shipping + ₹51 COD vs Shiprocket ₹299.16 (incl. ₹51 COD fee) → −₹158.16", () => {
    const r = computeShippingRecovery({
      paymentMethod: "COD", subtotal: 268, codCharge: 51,
      fulfillmentGroups: [{
        groupId: "FG_ECOM_1", fulfillmentType: "COURIER_SHIPPING", status: "Shipped", shippingFee: 90,
        shippingDetails: { awbNumber: "80218579265" },
        thirdPartyOrderDetails: { externalOrderId: "1826243638", providerCharges: { totalCharge: 299.16, freightCharge: 248.16, codCharge: 51 } },
      }],
    });
    assert.equal(r.totalCollected, 141);
    assert.equal(r.carrierFreight, 248.16);
    assert.equal(r.carrierCodFee, 51);
    assert.equal(r.totalShippingCost, 299.16);
    assert.equal(r.difference, -158.16);
    assert.equal(r.recoveryPercent, 47.13);
    assert.equal(r.chargesPending, false);
  });
  await check("recovery: booked shipment without carrier charges → difference unknown, flagged pending", () => {
    const r = computeShippingRecovery({
      paymentMethod: "COD", subtotal: 100, codCharge: 50,
      fulfillmentGroups: [{ groupId: "g", fulfillmentType: "COURIER_SHIPPING", status: "Shipped", shippingFee: 40, thirdPartyOrderDetails: { externalOrderId: "1" } }],
    });
    assert.equal(r.difference, null);
    assert.equal(r.chargesPending, true);
  });
}

async function integrationChecks() {
  await AppSettings.getSettings();
  await Promise.all([Order.syncIndexes(), Seller.syncIndexes()]);
  const setSettings = (patch: any) => AppSettings.updateOne({}, { $set: patch });
  // Known baseline: platform fee 2, fixed courier shipping 40, free above 499, COD charge off.
  await setSettings({
    platformFee: 2, ecommerceShippingFee: 40, ecommerceFreeShippingThreshold: 499, freeDeliveryThreshold: 0,
    ecommerceShippingEnabled: true,
    codChargeConfig: { enabled: false, type: "FIXED", value: 0, minCharge: 0, maxCharge: 0 },
  });

  const category = await Category.create({ name: `Cat ${uniq()}`, slug: `cat-${uniq()}`, status: "Active" });
  const u0 = uniq();
  const seller = await Seller.create({
    sellerName: "Courier Store", storeName: "Courier Store", email: `s${u0}@t.test`, mobile: `8${u0.slice(-9)}`,
    category: "General", commissionRate: 10, commission: 10, status: "Approved",
    latitude: String(INDORE.lat), longitude: String(INDORE.lng), serviceRadiusKm: 10,
    location: { type: "Point", coordinates: [INDORE.lng, INDORE.lat] },
  });
  const product = await Product.create({
    productName: `Chikki ${uniq()}`, price: 100, discPrice: 100, stock: 500,
    seller: seller._id, category: category._id, headerCategoryId: new mongoose.Types.ObjectId(),
    status: "Active", publish: true, productType: "ECOMMERCE",
  });
  const mkCustomer = async (wallet = 0) => {
    const u = uniq();
    const c = await Customer.create({ name: "Cust", email: `c${u}@t.test`, phone: `9${u.slice(-9)}`, walletAmount: wallet });
    return { userId: String(c._id), userType: "Customer" };
  };
  const address = { name: "T", phone: "9999999999", address: "Street 1", city: "Indore", state: "MP", pincode: "452001", latitude: INDORE.lat, longitude: INDORE.lng };
  const place = async (user: any, paymentMethod: string, extra: any = {}) => {
    const r = await call(createOrder, {
      user,
      body: { items: [{ product: { id: String(product._id), name: product.productName }, quantity: 1 }], address, paymentMethod, ...extra },
    });
    assert.equal(r.statusCode, 201, `${r.statusCode} ${r.body?.message}`);
    return (await Order.findById(r.body.data._id).lean()) as any;
  };

  let fixedOrderId: any;
  await check("1. COD order, fixed ₹50 COD charge: total = 100 + 40 shipping + 2 fee + 50 = ₹192, all to collect", async () => {
    await setSettings({ codChargeConfig: COD_FIXED_50 });
    const o = await place(await mkCustomer(), "COD");
    fixedOrderId = o._id;
    assert.equal(o.codCharge, 50);
    assert.equal(o.total, 192);
    assert.equal(o.grandTotal, 192);
    assert.equal(o.codAmountPending, 192);
    assert.equal(o.shipping, 40);
  });

  await check("9. courier booking collects the COD charge once (booked COD amount = order COD amount)", async () => {
    const o: any = await Order.findById(fixedOrderId).lean();
    const g = (o.fulfillmentGroups || []).find((x: any) => x.fulfillmentType === "COURIER_SHIPPING");
    assert.ok(g?.thirdPartyOrderDetails?.externalOrderId, "mock shipment not booked");
    assert.equal(g.thirdPartyOrderDetails.codAmount, 192);
  });

  await check("2+6. COD percentage 2% with min ₹30: 2% of ₹100 = ₹2 → ₹30 minimum", async () => {
    await setSettings({ codChargeConfig: { enabled: true, type: "PERCENTAGE", value: 2, minCharge: 30, maxCharge: 0 } });
    const o = await place(await mkCustomer(), "COD");
    assert.equal(o.codCharge, 30);
    assert.equal(o.total, 172);
  });

  await check("6. COD percentage 50% with max ₹25 → ₹25", async () => {
    await setSettings({ codChargeConfig: { enabled: true, type: "PERCENTAGE", value: 50, minCharge: 0, maxCharge: 25 } });
    const o = await place(await mkCustomer(), "COD");
    assert.equal(o.codCharge, 25);
    assert.equal(o.total, 167);
  });

  await check("3. prepaid (online) order: no COD charge, total ₹142", async () => {
    await setSettings({ codChargeConfig: COD_FIXED_50 });
    const o = await place(await mkCustomer(), "Online");
    assert.equal(o.codCharge, 0);
    assert.equal(o.total, 142);
    assert.equal(o.onlineAmountDue, 142);
  });

  await check("3. fully wallet-paid order: no COD charge even if COD was picked", async () => {
    const o = await place(await mkCustomer(1000), "COD", { useWallet: true });
    assert.equal(o.paymentMethod, "Wallet");
    assert.equal(o.codCharge, 0);
    assert.equal(o.total, 142);
  });

  await check("3. part wallet + COD: COD charge applies to the cash part", async () => {
    const o = await place(await mkCustomer(42), "COD", { useWallet: true });
    assert.equal(o.paymentMethod, "COD");
    assert.equal(o.codCharge, 50);
    assert.equal(o.total, 192);
    assert.equal(o.walletAmountUsed, 42);
    assert.equal(o.codAmountPending, 150);
  });

  await check("4. COD charges disabled → ₹0", async () => {
    await setSettings({ "codChargeConfig.enabled": false });
    const o = await place(await mkCustomer(), "COD");
    assert.equal(o.codCharge, 0);
    assert.equal(o.total, 142);
  });

  await check("5. shipping charges disabled → courier shipping ₹0", async () => {
    await setSettings({ ecommerceShippingEnabled: false, codChargeConfig: COD_FIXED_50 });
    const o = await place(await mkCustomer(), "COD");
    assert.equal(o.shipping, 0);
    assert.equal(o.total, 152);
    await setSettings({ ecommerceShippingEnabled: true });
  });

  await check("7+8. admin changes COD charge → new orders use it, the earlier order keeps ₹50", async () => {
    await setSettings({ codChargeConfig: { enabled: true, type: "FIXED", value: 75, minCharge: 0, maxCharge: 0 } });
    const o = await place(await mkCustomer(), "COD");
    assert.equal(o.codCharge, 75);
    const old: any = await Order.findById(fixedOrderId).lean();
    assert.equal(old.codCharge, 50);
    assert.equal(old.total, 192);
    await setSettings({ codChargeConfig: COD_FIXED_50 });
  });

  await check("10. cart preview charges = order charges (subtotal + shipping + fee + COD charge = order total)", async () => {
    const user = await mkCustomer();
    const add = await call(addToCart, { user, body: { productId: String(product._id), quantity: 1 } });
    assert.ok(add.statusCode < 300, `${add.statusCode} ${add.body?.message}`);
    const cartRes = await call(getCart, { user, query: { pincode: "452001", latitude: String(INDORE.lat), longitude: String(INDORE.lng) } });
    assert.equal(cartRes.statusCode, 200, cartRes.body?.message);
    const c = cartRes.body.data;
    assert.equal(c.codCharge, 50);
    const previewCod = Number(c.total) - Number(c.promotionDiscount || 0) + Number(c.ecomShippingFee) + Number(c.platformFee) + Number(c.codCharge);
    const o = await place(user, "COD");
    assert.equal(o.total, previewCod);
    await Cart.deleteMany({});
  });

  await check("switch abandoned online order → COD adds the COD charge once; a repeat is refused", async () => {
    const user = await mkCustomer();
    const online = await place(user, "Online");
    assert.equal(online.total, 142);
    const r1 = await call(switchOrderToCod, { user, params: { id: String(online._id) } });
    assert.equal(r1.statusCode, 200, r1.body?.message);
    const after: any = await Order.findById(online._id).lean();
    assert.equal(after.paymentMethod, "COD");
    assert.equal(after.codCharge, 50);
    assert.equal(after.total, 192);
    assert.equal(after.codAmountPending, 192);
    const r2 = await call(switchOrderToCod, { user, params: { id: String(online._id) } });
    assert.equal(r2.statusCode, 409);
    const again: any = await Order.findById(online._id).lean();
    assert.equal(again.total, 192, "no second COD charge");
  });

  await check("admin settings API rejects an invalid COD config and keeps the old one", async () => {
    const r = await call(updateAppSettings, {
      user: { userId: String(new mongoose.Types.ObjectId()) },
      body: { codChargeConfig: { enabled: true, type: "PERCENTAGE", value: 120 } },
    });
    assert.equal(r.statusCode, 400, JSON.stringify(r.body));
    const s: any = await AppSettings.findOne().lean();
    assert.equal(s.codChargeConfig.value, 50);
  });

  await check("admin settings API saves fixed shipping + COD config and drops removed dynamic fields", async () => {
    const r = await call(updateAppSettings, {
      user: { userId: String(new mongoose.Types.ObjectId()) },
      body: {
        ecommerceShippingEnabled: true, ecommerceShippingFee: 90,
        ecommerceShippingChargeType: "DYNAMIC", ecommerceShippingMinCharge: 60, ecommerceShippingMaxCharge: 200,
        codChargeConfig: { enabled: true, type: "PERCENTAGE", value: 2, minCharge: 30, maxCharge: 80 },
      },
    });
    assert.equal(r.statusCode, 200, JSON.stringify(r.body));
    const s: any = await AppSettings.findOne().lean();
    assert.equal(s.ecommerceShippingFee, 90);
    assert.equal(s.ecommerceShippingChargeType, undefined, "dynamic type must not be stored");
    assert.equal(s.ecommerceShippingMinCharge, undefined);
    assert.equal(s.ecommerceShippingMaxCharge, undefined);
    assert.deepEqual([s.codChargeConfig.type, s.codChargeConfig.value, s.codChargeConfig.minCharge, s.codChargeConfig.maxCharge], ["PERCENTAGE", 2, 30, 80]);
  });

  await check("admin settings API rejects a negative shipping charge", async () => {
    const r = await call(updateAppSettings, { user: { userId: String(new mongoose.Types.ObjectId()) }, body: { ecommerceShippingFee: -5 } });
    assert.equal(r.statusCode, 400, JSON.stringify(r.body));
    assert.equal(((await AppSettings.findOne().lean()) as any).ecommerceShippingFee, 90);
  });

  await check("checkout uses the fixed admin fee (₹90 now) and stores no dynamic basis", async () => {
    await setSettings({ codChargeConfig: COD_FIXED_50 });
    const o = await place(await mkCustomer(), "COD");
    assert.equal(o.shipping, 90);
    assert.equal(o.total, 100 + 90 + 2 + 50);
    assert.equal(o.courierShippingBasis, undefined);
    await setSettings({ ecommerceShippingFee: 40 });
  });

  await check("free shipping: courier items at the ₹499 threshold ship free (5 × ₹100 = ₹500)", async () => {
    const r = await call(createOrder, {
      user: await mkCustomer(),
      body: { items: [{ product: { id: String(product._id), name: product.productName }, quantity: 5 }], address, paymentMethod: "Online" },
    });
    assert.equal(r.statusCode, 201, r.body?.message);
    const o: any = await Order.findById(r.body.data._id).lean();
    assert.equal(o.shipping, 0);
    assert.equal(o.codCharge, 0);
    assert.equal(o.total, 502);
  });

  await check("existing order totals are never rewritten by later settings changes", async () => {
    const old: any = await Order.findById(fixedOrderId).lean();
    assert.deepEqual([old.total, old.shipping, old.codCharge, old.codAmountPending], [192, 40, 50, 192]);
  });
}

async function main() {
  await unitChecks();
  const replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: "wiredTiger" } });
  await mongoose.connect(replSet.getUri());
  try {
    await integrationChecks();
  } finally {
    await mongoose.disconnect();
    await replSet.stop();
  }
  console.log(results.join("\n"));
  const failed = results.filter((r) => r.startsWith("FAIL")).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
