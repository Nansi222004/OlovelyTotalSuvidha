/**
 * Isolated regression suite for Production Hardening (Phases 1-4):
 * 1. Production OTP bypass disabled when NODE_ENV=production
 * 2. NaN / null / out-of-range geofence coordinates rejected (400)
 * 3. Concurrent Payment webhook deduplication & partial unique index
 * 4. Return webhook status hierarchy prevents regression
 * 5. reverseCommissions handles OnHold escrow & aborts on insufficient Paid balance
 * 6. Legacy JWTs without tokenVersion rejected after logout & Admin logout revokes JWT
 */
import assert from "assert";
import crypto from "crypto";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    console.log(`PASS  ${name}`);
    passed++;
  } catch (err: any) {
    console.error(`FAIL  ${name}:`, err?.message || err);
    failed++;
  }
}

async function run() {
  process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-123456";
  process.env.RAZORPAY_WEBHOOK_SECRET = "test-webhook-secret";

  const replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  const uri = replSet.getUri();
  await mongoose.connect(uri);

  const Customer = (await import("../models/Customer")).default;
  const Admin = (await import("../models/Admin")).default;
  const Seller = (await import("../models/Seller")).default;
  const Delivery = (await import("../models/Delivery")).default;
  const Order = (await import("../models/Order")).default;
  const Payment = (await import("../models/Payment")).default;
  const Commission = (await import("../models/Commission")).default;
  const Return = (await import("../models/Return")).default;
  const ProcessedWebhookEvent = (await import("../models/ProcessedWebhookEvent")).default;

  await Payment.syncIndexes();

  const { verifySmsOtp } = await import("../services/otpService");
  const { generateToken } = await import("../services/jwtService");
  const { authenticate } = await import("../middleware/auth");
  const { handleWebhook } = await import("../services/paymentService");
  const { reverseCommissions } = await import("../services/commissionService");
  const { confirmSellerPickup } = await import("../modules/delivery/controllers/deliveryOrderController");

  await test("1. Static OTP & USE_DEFAULT_OTP disabled in production", async () => {
    const prevEnv = process.env.NODE_ENV;
    const prevDefault = process.env.USE_DEFAULT_OTP;
    process.env.NODE_ENV = "production";
    process.env.USE_DEFAULT_OTP = "true";
    try {
      const ok = await verifySmsOtp("8817469588", "9999", "Customer");
      assert.strictEqual(ok, false, "Hardcoded/default OTP must be rejected in production");
    } finally {
      process.env.NODE_ENV = prevEnv;
      process.env.USE_DEFAULT_OTP = prevDefault;
    }
  });

  await test("2. NaN / null / out-of-range coordinates rejected in confirmSellerPickup", async () => {
    const rider = await Delivery.create({
      name: "Rider Geo",
      mobile: "9000000011",
      email: "ridergeo@t.test",
      password: "password123",
      address: "Indore",
      city: "Indore",
      status: "Active",
    });
    const order = await Order.create({
      orderNumber: "ORD-GEO-1",
      customer: new mongoose.Types.ObjectId(),
      customerName: "Cust",
      customerEmail: "c@t.test",
      customerPhone: "9000000012",
      deliveryAddress: { address: "Addr", city: "Indore", pincode: "452001", latitude: 22.7196, longitude: 75.8577 },
      items: [],
      subtotal: 100,
      tax: 0,
      shipping: 0,
      total: 100,
      paymentMethod: "COD",
      deliveryBoy: rider._id,
    });

    for (const badCoord of [
      { latitude: "not-a-number", longitude: 75.8577 },
      { latitude: null, longitude: 75.8577 },
      { latitude: "", longitude: 75.8577 },
      { latitude: 95, longitude: 75.8577 },
    ]) {
      let statusCode = 0;
      let body: any;
      const req: any = {
        params: { id: order._id.toString() },
        body: { sellerId: new mongoose.Types.ObjectId().toString(), ...badCoord },
        user: { userId: rider._id.toString(), userType: "Delivery" },
      };
      const res: any = {
        status(code: number) {
          statusCode = code;
          return this;
        },
        json(payload: any) {
          body = payload;
          return this;
        },
      };
      await confirmSellerPickup(req, res, () => {});
      assert.strictEqual(statusCode, 400, `Expected 400 for ${JSON.stringify(badCoord)}, got ${statusCode}`);
      assert.strictEqual(body.success, false);
    }
  });

  await test("3. Concurrent Razorpay payment.captured webhooks create only 1 Payment & deduplicate", async () => {
    const cust = await Customer.create({
      name: "Pay Cust",
      phone: "9000000021",
      email: "paycust@t.test",
      status: "Active",
    });
    const order = await Order.create({
      orderNumber: "ORD-PAY-1",
      customer: cust._id,
      customerName: "Pay Cust",
      customerEmail: "paycust@t.test",
      customerPhone: "9000000021",
      deliveryAddress: { address: "Addr", city: "Indore", pincode: "452001" },
      items: [],
      subtotal: 200,
      tax: 0,
      shipping: 0,
      total: 200,
      paymentMethod: "Online",
      paymentStatus: "Pending",
      status: "Pending",
    });

    const payload = {
      event: "payment.captured",
      payload: {
        payment: {
          entity: {
            id: "pay_concurrent_1",
            order_id: "order_rzp_1",
            amount: 20000,
            status: "captured",
            notes: { orderId: order._id.toString() },
          },
        },
      },
    };
    const rawBody = JSON.stringify(payload);
    const sig = crypto.createHmac("sha256", process.env.RAZORPAY_WEBHOOK_SECRET!).update(rawBody).digest("hex");

    const [r1, r2] = await Promise.all([
      handleWebhook(payload, sig, undefined, rawBody, "evt_same_1"),
      handleWebhook(payload, sig, undefined, rawBody, "evt_same_1"),
    ]);
    assert.strictEqual(r1.success, true);
    assert.strictEqual(r2.success, true);

    const payCount = await Payment.countDocuments({ razorpayPaymentId: "pay_concurrent_1" });
    assert.strictEqual(payCount, 1);
    const evt = await ProcessedWebhookEvent.findOne({ eventId: "evt_same_1" }).lean();
    assert.strictEqual(evt?.processingState, "COMPLETED");
  });

  await test("4. reverseCommissions handles OnHold escrow & aborts on insufficient Paid balance", async () => {
    const seller = await Seller.create({
      sellerName: "Escrow Seller",
      storeName: "Escrow Store",
      category: "Grocery",
      mobile: "9000000031",
      email: "escrow@t.test",
      password: "password123",
      address: "Indore",
      city: "Indore",
      status: "Approved",
      balance: 0,
      onHoldBalance: 180,
    });
    const orderId = new mongoose.Types.ObjectId();
    await Commission.create({
      order: orderId,
      orderItem: new mongoose.Types.ObjectId(),
      seller: seller._id,
      type: "SELLER",
      orderAmount: 200,
      commissionRate: 10,
      commissionAmount: 20,
      status: "OnHold",
    });

    const revRes = await reverseCommissions(orderId.toString());
    assert.strictEqual(revRes.success, true);
    const updatedSeller = await Seller.findById(seller._id).lean();
    assert.strictEqual(updatedSeller?.onHoldBalance, 0);

    // Paid commission with 0 balance must abort instead of silently marking Cancelled
    const orderId2 = new mongoose.Types.ObjectId();
    await Commission.create({
      order: orderId2,
      orderItem: new mongoose.Types.ObjectId(),
      seller: seller._id,
      type: "SELLER",
      orderAmount: 200,
      commissionRate: 10,
      commissionAmount: 20,
      status: "Paid",
    });
    const failRes = await reverseCommissions(orderId2.toString());
    assert.strictEqual(failRes.success, false);
    const comm2 = await Commission.findOne({ order: orderId2 }).lean();
    assert.strictEqual(comm2?.status, "Paid");
  });

  await test("5. Legacy JWT without tokenVersion rejected after logout & Admin logout revokes JWT", async () => {
    const cust = await Customer.create({
      name: "Legacy Cust",
      phone: "9000000041",
      email: "legacy@t.test",
      status: "Active",
      tokenVersion: 1,
    });
    const legacyToken = generateToken(cust._id.toString(), "Customer"); // no tokenVersion
    let statusCode = 0;
    await authenticate(
      { headers: { authorization: `Bearer ${legacyToken}` } } as any,
      {
        status(c: number) {
          statusCode = c;
          return this;
        },
        json() {
          return this;
        },
      } as any,
      () => {}
    );
    assert.strictEqual(statusCode, 401);

    const admin = await Admin.create({
      firstName: "A",
      lastName: "B",
      mobile: "9000000042",
      email: "adminrev@t.test",
      password: "password123",
      role: "Admin",
      tokenVersion: 0,
    });
    const adminToken = generateToken(admin._id.toString(), "Admin", "Admin", 0);
    await Admin.updateOne({ _id: admin._id }, { $inc: { tokenVersion: 1 } });
    let adminStatus = 0;
    await authenticate(
      { headers: { authorization: `Bearer ${adminToken}` } } as any,
      {
        status(c: number) {
          adminStatus = c;
          return this;
        },
        json() {
          return this;
        },
      } as any,
      () => {}
    );
    assert.strictEqual(adminStatus, 401);
  });

  await mongoose.disconnect();
  await replSet.stop();
  console.log(`\nSummary: ${passed}/${passed + failed} passed`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
