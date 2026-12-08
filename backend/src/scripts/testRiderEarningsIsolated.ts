/**
 * Delivery partner earnings: database-backed tests. Fully isolated.
 *
 * NEVER reads MONGODB_URI/MONGO_URI: starts an in-memory MongoDB replica set (transactions).
 * Expected values are worked out by hand from the pay rules.
 *
 * Run: npm run test:rider-earnings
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

import Order from "../models/Order";
import OrderItem from "../models/OrderItem";
import Commission from "../models/Commission";
import Customer from "../models/Customer";
import Seller from "../models/Seller";
import Delivery from "../models/Delivery";
import WalletTransaction from "../models/WalletTransaction";
import AppSettings from "../models/AppSettings";
import "../models/PlatformWallet";
import "../models/CashCollection";
import {
  distributeCommissions,
  processCODOrderDelivery,
  recordDeliveryFinancials,
  getCommissionSummary,
} from "../services/commissionService";
import { calculateEstimatedDeliveryBoyEarning } from "../services/orderNotificationHelpers";
import { istDayBounds } from "../utils/istDay";
import { orderTripDistanceKm, formatTripDistance } from "../utils/deliveryDistance";
import { getEarningsHistory } from "../modules/delivery/controllers/deliveryEarningController";
import { getAllOrdersHistory } from "../modules/delivery/controllers/deliveryOrderController";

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
const expectTrue = (label: string, v: any) => {
  if (!v) throw new Error(label);
};

let seq = 0;
const uniq = () => `${Date.now()}${++seq}`;

const setDeliveryConfig = (cfg: Record<string, any>) =>
  AppSettings.updateOne(
    {},
    {
      $set: {
        "deliveryConfig.isDistanceBased": false,
        "deliveryConfig.deliveryBoyBaseCharge": 0,
        "deliveryConfig.deliveryBoyBaseDistance": 0,
        "deliveryConfig.deliveryBoyKmRate": 0,
        ...Object.fromEntries(Object.entries(cfg).map(([k, v]) => [`deliveryConfig.${k}`, v])),
      },
    },
  );

const mkRider = (commissionRate?: number) => {
  const u = uniq();
  return Delivery.create({
    name: `Rider ${u}`, mobile: `7${u.slice(-9)}`, email: `r${u}@t.test`, password: "test-only-password",
    ...(commissionRate !== undefined ? { commissionRate } : {}),
  });
};
const mkSeller = () => {
  const u = uniq();
  return Seller.create({
    sellerName: `Seller ${u}`, storeName: `Store ${u}`, email: `s${u}@t.test`, mobile: `8${u.slice(-9)}`,
    category: "General", commissionRate: 10, commission: 10, balance: 0, onHoldBalance: 0, status: "Approved",
  });
};

/** Order with QC items (and optional courier items), assigned to `rider`. */
async function mkOrder(opts: {
  rider: any;
  seller: any;
  paymentMethod: "COD" | "Online";
  qc: number[];
  courier?: number[];
  cancelledQc?: number[];
  shipping?: number;
  distanceKm?: number | null;
  tip?: number;
  status?: string;
  qcGroupStatus?: string;
  courierGroupStatus?: string;
}) {
  const cust = await Customer.create({ name: `C ${uniq()}`, email: `c${uniq()}@t.test`, phone: `9${uniq().slice(-9)}`, walletAmount: 0 });
  const courier = opts.courier || [];
  const cancelled = opts.cancelledQc || [];
  const activeSub = [...opts.qc, ...courier].reduce((a, b) => a + b, 0);
  const shipping = opts.shipping ?? 0;
  const tip = opts.tip ?? 0;
  const order: any = await Order.create({
    orderNumber: `ORD${uniq()}`, customer: cust._id, customerName: "x", customerEmail: "x@t.test", customerPhone: "9",
    deliveryAddress: { address: "a", city: "c", pincode: "452001" },
    subtotal: activeSub, tax: 0, shipping, platformFee: 0, discount: 0, total: activeSub + shipping + tip,
    tipAmount: tip,
    paymentMethod: opts.paymentMethod, paymentStatus: opts.paymentMethod === "COD" ? "Pending" : "Paid",
    status: opts.status || "Delivered",
    orderType: courier.length ? "MIXED" : "QUICK_COMMERCE",
    deliveryBoy: opts.rider._id,
    deliveryBoyStatus: "Delivered",
    ...(opts.distanceKm !== undefined && opts.distanceKm !== null ? { deliveryDistanceKm: opts.distanceKm } : {}),
  });
  const mk = (price: number, qc: boolean, status = "Delivered") =>
    OrderItem.create({
      order: order._id, product: new mongoose.Types.ObjectId(), seller: opts.seller._id, productName: `P ${uniq()}`,
      unitPrice: price, quantity: 1, total: price, commissionRate: 10, taxRate: 0, taxAmount: 0, status,
      productType: qc ? "QUICK_COMMERCE" : "ECOMMERCE", fulfillmentType: qc ? "LOCAL_DELIVERY" : "COURIER_SHIPPING",
    });
  const qcItems = [
    ...(await Promise.all(opts.qc.map((p) => mk(p, true)))),
    ...(await Promise.all(cancelled.map((p) => mk(p, true, "Cancelled")))),
  ];
  const courierItems = await Promise.all(courier.map((p) => mk(p, false, opts.courierGroupStatus === "Delivered" ? "Delivered" : "Shipped")));
  order.items = [...qcItems, ...courierItems].map((i) => i._id);
  order.fulfillmentGroups = [
    { groupId: `QC-${uniq()}`, fulfillmentType: "LOCAL_DELIVERY", status: opts.qcGroupStatus || "Delivered", items: qcItems.map((i) => i._id), seller: opts.seller._id, deliveryBoy: opts.rider._id, shippingFee: shipping },
    ...(courierItems.length
      ? [{ groupId: `CR-${uniq()}`, fulfillmentType: "COURIER_SHIPPING", status: opts.courierGroupStatus || "Shipped", items: courierItems.map((i) => i._id), seller: opts.seller._id }]
      : []),
  ];
  await order.save();
  return order;
}

const riderBalance = async (rider: any) => Number(((await Delivery.findById(rider._id).lean()) as any)?.balance || 0);

const callHandler = async (handler: any, req: any) => {
  const res: any = {
    statusCode: 200,
    body: null,
    status(code: number) { this.statusCode = code; return this; },
    json(payload: any) { this.body = payload; return this; },
  };
  // asyncHandler does not return the promise: wait for json() or next(err)
  await new Promise<void>((resolve, reject) => {
    const json = res.json.bind(res);
    res.json = (payload: any) => { json(payload); resolve(); return res; };
    handler(req, res, (err: any) => (err ? reject(err) : resolve()));
  });
  return res;
};

async function main() {
  const replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: "wiredTiger" } });
  await mongoose.connect(replSet.getUri());
  try {
    await AppSettings.getSettings();
    // Collections cannot be created inside a transaction on a fresh database: create them first
    await Promise.all(Object.values(mongoose.models).map((m: any) => m.createCollection().catch(() => undefined)));
    await Promise.all([Commission.syncIndexes(), Order.syncIndexes(), WalletTransaction.syncIndexes()]);
    const seller = await mkSeller();

    // ── 1. Distance pay above ₹100/km no longer fails validation ─────────────
    await check("Prepaid distance order, ₹40 base pay on a 0.3 km drop (₹133.33/km) → rider paid ₹40", async () => {
      await setDeliveryConfig({ isDistanceBased: true, deliveryBoyBaseCharge: 40, deliveryBoyBaseDistance: 1, deliveryBoyKmRate: 8 });
      const rider = await mkRider();
      const order = await mkOrder({ rider, seller, paymentMethod: "Online", qc: [200], distanceKm: 0.3 });
      const res: any = await distributeCommissions(String(order._id));
      expectTrue(`distribution must succeed (${res.message})`, res.success);
      const comm: any = await Commission.findOne({ order: order._id, type: "DELIVERY_BOY" }).lean();
      expectTrue("rider commission must exist", comm);
      expectEq("commissionAmount", comm.commissionAmount, 40);
      expectEq("commissionRate (₹/km)", comm.commissionRate, 133.33);
      expectTrue("payBasis DISTANCE", comm.payBasis === "DISTANCE");
      expectEq("distanceKm", comm.distanceKm, 0.3);
      expectEq("rider wallet", await riderBalance(rider), 40);
    });

    await check("COD distance order, ₹40 on 0.25 km (₹160/km) → commission saved and rider credited", async () => {
      const rider = await mkRider();
      const order = await mkOrder({ rider, seller, paymentMethod: "COD", qc: [300], distanceKm: 0.25 });
      await processCODOrderDelivery(String(order._id), undefined, String(rider._id));
      const comm: any = await Commission.findOne({ order: order._id, type: "DELIVERY_BOY" }).lean();
      expectTrue("rider commission must exist", comm);
      expectEq("commissionAmount", comm.commissionAmount, 40);
      expectEq("commissionRate (₹/km)", comm.commissionRate, 160);
      expectTrue("payBasis DISTANCE", comm.payBasis === "DISTANCE");
      expectEq("orderAmount = km", comm.orderAmount, 0.25);
      expectEq("rider wallet", await riderBalance(rider), 40);
    });

    await check("A percentage above 100 is still rejected (seller and percentage rider records)", async () => {
      const order = await mkOrder({ rider: await mkRider(), seller, paymentMethod: "Online", qc: [100], status: "Received" });
      let sellerErr = "";
      let riderErr = "";
      try {
        await Commission.create({ order: order._id, seller: seller._id, type: "SELLER", orderAmount: 100, commissionRate: 150, commissionAmount: 1 });
      } catch (e: any) { sellerErr = e.message; }
      try {
        await Commission.create({ order: order._id, type: "DELIVERY_BOY", payBasis: "PERCENTAGE", orderAmount: 100, commissionRate: 150, commissionAmount: 1 });
      } catch (e: any) { riderErr = e.message; }
      expectTrue("seller rate 150 must fail", /exceed 100/.test(sellerErr));
      expectTrue("percentage rider rate 150 must fail", /exceed 100/.test(riderErr));
    });

    // ── 6. COD percentage record shape ───────────────────────────────────────
    await check("COD percentage order with free delivery → orderAmount = QC subtotal, rate = rider's 10%", async () => {
      await setDeliveryConfig({ isDistanceBased: false });
      const rider = await mkRider(10);
      const order = await mkOrder({ rider, seller, paymentMethod: "COD", qc: [250, 150], shipping: 0 });
      await processCODOrderDelivery(String(order._id), undefined, String(rider._id));
      const comm: any = await Commission.findOne({ order: order._id, type: "DELIVERY_BOY" }).lean();
      expectEq("commissionAmount (10% of 400)", comm.commissionAmount, 40);
      expectEq("orderAmount", comm.orderAmount, 400);
      expectEq("commissionRate", comm.commissionRate, 10);
      expectTrue("payBasis PERCENTAGE", comm.payBasis === "PERCENTAGE");
    });

    // ── 2. Prepaid MIXED: rider paid when the QC part is delivered ───────────
    await check("Prepaid MIXED order: rider + tip paid on QC delivery, courier still in transit; paid once in total", async () => {
      const rider = await mkRider(10);
      const order = await mkOrder({
        rider, seller, paymentMethod: "Online", qc: [300], courier: [700], tip: 20,
        status: "Shipped", qcGroupStatus: "Delivered", courierGroupStatus: "Shipped",
      });
      const r1: any = await recordDeliveryFinancials(String(order._id), String(rider._id));
      expectTrue(`partial pay must succeed (${r1.message})`, r1.success);
      const comm: any = await Commission.findOne({ order: order._id, type: "DELIVERY_BOY" }).lean();
      expectEq("rider commission (10% of QC ₹300 only)", comm?.commissionAmount, 30);
      expectEq("rider wallet after QC delivery (30 + 20 tip)", await riderBalance(rider), 50);
      expectEq("no seller commission yet", await Commission.countDocuments({ order: order._id, type: "SELLER" }), 0);

      // Courier part lands later → full settlement must not pay the rider again
      await Order.updateOne(
        { _id: order._id },
        { $set: { status: "Delivered", "fulfillmentGroups.$[c].status": "Delivered" } },
        { arrayFilters: [{ "c.fulfillmentType": "COURIER_SHIPPING" }] },
      );
      await OrderItem.updateMany({ order: order._id }, { $set: { status: "Delivered" } });
      const r2: any = await recordDeliveryFinancials(String(order._id));
      expectTrue(`full settlement must succeed (${r2.message})`, r2.success);
      expectEq("rider commissions", await Commission.countDocuments({ order: order._id, type: "DELIVERY_BOY" }), 1);
      expectEq("rider wallet unchanged", await riderBalance(rider), 50);
      expectEq("seller commissions now created", await Commission.countDocuments({ order: order._id, type: "SELLER" }), 2);
      expectEq("rider credits in ledger", await WalletTransaction.countDocuments({ userId: rider._id, type: "Credit" }), 2);
    });

    await check("Prepaid MIXED order whose QC part is NOT delivered yet → rider not paid", async () => {
      const rider = await mkRider(10);
      const order = await mkOrder({
        rider, seller, paymentMethod: "Online", qc: [300], courier: [700],
        status: "Shipped", qcGroupStatus: "OutForDelivery", courierGroupStatus: "Delivered",
      });
      await Order.updateOne({ _id: order._id }, { $set: { deliveryBoyStatus: "Picked Up" } });
      await recordDeliveryFinancials(String(order._id));
      expectEq("rider commissions", await Commission.countDocuments({ order: order._id, type: "DELIVERY_BOY" }), 0);
      expectEq("rider wallet", await riderBalance(rider), 0);
    });

    // ── 3. Estimate matches the credited amount ──────────────────────────────
    await check("Popup estimate uses the rider's own rate and the QC subtotal only (no courier, no cancelled)", async () => {
      const rider = await mkRider(10);
      const order = await mkOrder({ rider, seller, paymentMethod: "COD", qc: [300], courier: [700], cancelledQc: [100], status: "Received" });
      const plain: any = await Order.findById(order._id).lean(); // items not populated, like the notifier
      expectEq("estimate for this rider (10% × 300)", await calculateEstimatedDeliveryBoyEarning(plain, String(rider._id)), 30);
      expectEq("broadcast estimate (default 5% × 300)", await calculateEstimatedDeliveryBoyEarning(plain), 15);
      await setDeliveryConfig({ isDistanceBased: true, deliveryBoyBaseCharge: 25, deliveryBoyBaseDistance: 2, deliveryBoyKmRate: 10 });
      expectEq("distance mode, no distance recorded → % fallback", await calculateEstimatedDeliveryBoyEarning(plain, String(rider._id)), 30);
      expectEq("distance mode, 3.5 km → 1.5 extra = 2 started km → 25 + 2×10", await calculateEstimatedDeliveryBoyEarning({ ...plain, deliveryDistanceKm: 3.5 }, String(rider._id)), 45);
      await setDeliveryConfig({ isDistanceBased: false });
    });

    // ── 4. IST day bounds ────────────────────────────────────────────────────
    await check("IST day: 01:30 IST on 9 Dec (20:00 UTC on 8 Dec) belongs to 9 Dec IST", async () => {
      const { start, end } = istDayBounds(new Date("2026-12-08T20:00:00.000Z"));
      expectTrue(`start ${start.toISOString()}`, start.toISOString() === "2026-12-08T18:30:00.000Z");
      expectTrue(`end ${end.toISOString()}`, end.toISOString() === "2026-12-09T18:29:59.999Z");
      const b = istDayBounds(new Date("2026-12-08T18:29:59.999Z"));
      expectTrue("23:59:59.999 IST stays on the same day", b.start.toISOString() === "2026-12-07T18:30:00.000Z");
    });

    // ── 5. Tips in summaries / history / orders ──────────────────────────────
    await check("Wallet summary, earnings history and order list include the credited tip; cancelled commission hidden", async () => {
      const rider = await mkRider(10);
      const paid = await mkOrder({ rider, seller, paymentMethod: "Online", qc: [500], tip: 30 });
      const res: any = await distributeCommissions(String(paid._id));
      expectTrue(`distribution (${res.message})`, res.success);
      // A second order whose rider commission was cancelled (e.g. returned), tip still credited
      const cancelled = await mkOrder({ rider, seller, paymentMethod: "Online", qc: [200] });
      await Commission.create({ order: cancelled._id, deliveryBoy: rider._id, type: "DELIVERY_BOY", payBasis: "PERCENTAGE", orderAmount: 200, commissionRate: 10, commissionAmount: 20, status: "Cancelled" });

      const summary: any = (await getCommissionSummary(String(rider._id), "DELIVERY_BOY")).data;
      expectEq("summary tips", summary.tips, 30);
      expectEq("summary commissionTotal", summary.commissionTotal, 50);
      expectEq("summary total (50 + 30)", summary.total, 80);
      expectEq("summary cancelled", summary.cancelled, 20);

      const hist = await callHandler(getEarningsHistory, { user: { userId: String(rider._id) } });
      const today = hist.body.data[0];
      expectTrue(`history today label (${today?.date})`, today?.date === "Today");
      expectEq("history amount", today.amount, 80);
      expectEq("history commission", today.commission, 50);
      expectEq("history tips", today.tips, 30);

      const list = await callHandler(getAllOrdersHistory, { user: { userId: String(rider._id) }, query: {} });
      const byId = new Map<string, any>(list.body.data.map((o: any) => [String(o.id), o]));
      expectEq("paid order earning (50 + 30 tip)", byId.get(String(paid._id))?.deliveryEarning, 80);
      expectEq("paid order tip", byId.get(String(paid._id))?.deliveryTip, 30);
      expectEq("cancelled commission not shown", byId.get(String(cancelled._id))?.deliveryEarning, 0);
    });

    await check("Rider order list shows the trip distance (3.208 km → 3.21 km, same as admin); none when not measured", async () => {
      const rider = await mkRider(10);
      const withKm = await mkOrder({ rider, seller, paymentMethod: "COD", qc: [89], distanceKm: 3.208, status: "Out for Delivery", qcGroupStatus: "OutForDelivery" });
      const noKm = await mkOrder({ rider, seller, paymentMethod: "COD", qc: [50], status: "Out for Delivery", qcGroupStatus: "OutForDelivery" });
      const list = await callHandler(getAllOrdersHistory, { user: { userId: String(rider._id) }, query: {} });
      const byId = new Map<string, any>(list.body.data.map((o: any) => [String(o.id), o]));
      expectEq("deliveryDistanceKm", byId.get(String(withKm._id))?.deliveryDistanceKm, 3.21);
      expectTrue(`distance label (${byId.get(String(withKm._id))?.distance})`, byId.get(String(withKm._id))?.distance === "3.21 km");
      expectTrue("no distance when not measured", byId.get(String(noKm._id))?.distance === null);
      expectTrue("helper: 0 km is a real distance", formatTripDistance(orderTripDistanceKm({ deliveryDistanceKm: 0 })) === "0.00 km");
      expectTrue("helper: missing → null", orderTripDistanceKm({}) === null);
    });

    await check("Legacy distance record (no payBasis, orderAmount = km) is labelled DISTANCE in the summary", async () => {
      const rider = await mkRider();
      const order = await mkOrder({ rider, seller, paymentMethod: "Online", qc: [100], distanceKm: 4 });
      await Commission.collection.insertOne({
        order: order._id, deliveryBoy: rider._id, type: "DELIVERY_BOY", orderAmount: 4, commissionRate: 12.5,
        commissionAmount: 50, status: "Paid", createdAt: new Date(), updatedAt: new Date(),
      });
      const summary: any = (await getCommissionSummary(String(rider._id), "DELIVERY_BOY")).data;
      const c = summary.commissions[0];
      expectTrue(`payBasis ${c.payBasis}`, c.payBasis === "DISTANCE");
      expectEq("distanceKm", c.distanceKm, 4);
    });
  } finally {
    await mongoose.disconnect();
    await replSet.stop();
  }

  const failed = results.filter((r) => !r.pass);
  for (const r of results) console.log(`${r.pass ? "PASS" : "FAIL"}  ${r.name}${r.detail ? `\n      ${r.detail}` : ""}`);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
