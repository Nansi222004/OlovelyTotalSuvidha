/**
 * Isolated test (in-memory MongoDB, no Razorpay / Shiprocket calls) for switching an unpaid
 * online order to Cash on Delivery.
 *   npx tsx src/scripts/testSwitchToCod.ts
 */
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";

process.env.NODE_ENV = "development"; // mock payments allowed → no Razorpay call without keys
delete process.env.RAZORPAY_KEY_ID;
delete process.env.RAZORPAY_KEY_SECRET;

let failed = 0;
const check = async (name: string, fn: () => Promise<void>) => {
  try { await fn(); console.log(`PASS ${name}`); } catch (e: any) { failed++; console.log(`FAIL ${name}: ${e.message}`); }
};

const mkRes = () => {
  const r: any = { statusCode: 200, body: null };
  r.status = (c: number) => { r.statusCode = c; return r; };
  r.json = (b: any) => { r.body = b; return r; };
  return r;
};

(async () => {
  const mem = await MongoMemoryServer.create();
  await mongoose.connect(mem.getUri());
  const Order = (await import("../models/Order")).default;
  const Payment = (await import("../models/Payment")).default;
  const { switchOrderToCod } = await import("../modules/customer/controllers/customerOrderController");
  const paymentService = await import("../services/paymentService");

  const customerId = new mongoose.Types.ObjectId();
  const mkOnlineOrder = async (over: any = {}) => Order.create({
    orderNumber: `ORD${Date.now()}${Math.random().toString().slice(2, 6)}`,
    customer: customerId, customerName: "Test", customerEmail: "t@example.com", customerPhone: "9000000001",
    deliveryAddress: { address: "Street", city: "Indore", pincode: "452001" },
    subtotal: 145, tax: 0, shipping: 90, platformFee: 6, discount: 0, total: 241,
    paymentMethod: "Online", paymentStatus: "Pending", status: "Pending",
    onlineAmountDue: 241, onlineAmountPaid: 0, codAmountPending: 0, walletAmountUsed: 0,
    orderType: "QUICK_COMMERCE", items: [], fulfillmentGroups: [],
    ...over,
  });
  const call = async (orderId: any, userId: any = customerId) => {
    const res = mkRes();
    await switchOrderToCod({ params: { id: String(orderId) }, user: { userId: String(userId) }, app: { get: () => undefined } } as any, res);
    return res;
  };

  await check("unpaid online order → switched to COD (same order, ₹241 to collect)", async () => {
    const o = await mkOnlineOrder();
    const res = await call(o._id);
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    const after: any = await Order.findById(o._id).lean();
    assert.equal(after.paymentMethod, "COD");
    assert.equal(after.status, "Received");
    assert.equal(after.codAmountPending, 241);
    assert.equal(after.onlineAmountDue, 0);
    assert.ok(after.paymentSwitchedToCodAt);
    assert.equal(await Order.countDocuments({ customer: customerId }), 1, "no duplicate order");
  });

  await check("wallet part kept: ₹50 wallet → COD collects ₹191", async () => {
    const o = await mkOnlineOrder({ walletAmountUsed: 50, onlineAmountDue: 191 });
    const res = await call(o._id);
    assert.equal(res.statusCode, 200);
    assert.equal(((await Order.findById(o._id).lean()) as any).codAmountPending, 191);
  });

  await check("second switch of the same order is refused (409)", async () => {
    const o = await mkOnlineOrder();
    await call(o._id);
    const res = await call(o._id);
    assert.equal(res.statusCode, 409);
    assert.equal(res.body.code, "ORDER_NOT_SWITCHABLE");
  });

  await check("already paid online → refused, stays Online/Paid", async () => {
    const o = await mkOnlineOrder({ paymentStatus: "Paid", status: "Received" });
    const res = await call(o._id);
    assert.equal(res.statusCode, 409);
    const after: any = await Order.findById(o._id).lean();
    assert.equal(after.paymentMethod, "Online");
  });

  await check("payment recorded at gateway → refused with ONLINE_PAYMENT_RECEIVED, no cash asked", async () => {
    const o = await mkOnlineOrder();
    await Payment.create({ order: o._id, customer: customerId, paymentMethod: "Online", paymentGateway: "Razorpay",
      razorpayOrderId: "order_x", razorpayPaymentId: "pay_x", amount: 241, currency: "INR", status: "Completed" });
    const res = await call(o._id);
    assert.equal(res.statusCode, 409);
    assert.equal(res.body.code, "ONLINE_PAYMENT_RECEIVED");
    assert.equal(((await Order.findById(o._id).lean()) as any).paymentMethod, "Online");
  });

  await check("another customer cannot switch the order (404)", async () => {
    const o = await mkOnlineOrder();
    const res = await call(o._id, new mongoose.Types.ObjectId());
    assert.equal(res.statusCode, 404);
  });

  await check("COD order is plain COD already → refused", async () => {
    const o = await mkOnlineOrder({ paymentMethod: "COD", status: "Received", codAmountPending: 241, onlineAmountDue: 0 });
    const res = await call(o._id);
    assert.equal(res.statusCode, 409);
  });

  await check("late payment capture on a switched order never marks it Paid", async () => {
    const o = await mkOnlineOrder();
    await call(o._id);
    const r: any = await paymentService.capturePayment(String(o._id), "order_mock_1", "pay_mock_1", "sig_mock_1");
    assert.equal(r.success, false);
    const after: any = await Order.findById(o._id).lean();
    assert.equal(after.paymentMethod, "COD");
    assert.equal(after.paymentStatus, "Pending");
  });

  await check("customer Pay Now on COD order flips to Online/Paid, clears codAmountPending, and notifies rider room", async () => {
    const riderId = new mongoose.Types.ObjectId();
    const o = await mkOnlineOrder({
      paymentMethod: "COD",
      paymentStatus: "Pending",
      status: "Out for Delivery",
      deliveryBoy: riderId,
      codAmountPending: 127,
      onlineAmountDue: 0,
      total: 127,
      doorstepQrCodeId: "qr_old_123",
      doorstepQrAmount: 127,
      codPayNowRazorpayOrderId: "order_mock_paynow_127",
    });
    const emitted: Array<{ room: string; event: string; payload: any }> = [];
    const fakeIo = {
      to: (room: string) => ({
        emit: (event: string, payload: any) => emitted.push({ room, event, payload }),
      }),
    };
    const r: any = await paymentService.capturePayment(
      String(o._id),
      "order_mock_paynow_127",
      "pay_mock_paynow_127",
      "sig_mock_paynow_127",
      fakeIo,
    );
    assert.equal(r.success, true, JSON.stringify(r));
    const after: any = await Order.findById(o._id).lean();
    assert.equal(after.paymentMethod, "Online");
    assert.equal(after.paymentStatus, "Paid");
    assert.equal(after.codAmountPending, 0);
    assert.equal(after.onlineAmountPaid, 127);
    assert.equal(after.codPayNowRazorpayOrderId, undefined);
    assert.equal(after.doorstepQrCodeId, undefined);
    const riderNotified = emitted.some(
      (e) => e.room === `delivery-${riderId}` && e.event === "order-updated" && e.payload.paidViaOrderCheckout === true && e.payload.codAmountPending === 0,
    );
    assert.equal(riderNotified, true, "delivery partner room receives order-updated");
  });

  await mongoose.disconnect();
  await mem.stop();
  console.log(`\nSwitch-to-COD tests: ${failed ? "FAILED" : "all passed"} (${failed} failed)`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
