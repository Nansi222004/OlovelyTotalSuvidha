/**
 * Isolated tests for Delivery App doorstep COD -> Online UPI QR flow.
 * Never reads MONGODB_URI/MONGO_URI; Razorpay is replaced by an in-process fake.
 *
 * Run: npm run test:delivery-cod-qr
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";

delete process.env.MONGODB_URI;
delete process.env.MONGO_URI;
process.env.NODE_ENV = "test";
process.env.USE_MOCK_PAYMENT = "true";
process.env.RAZORPAY_WEBHOOK_SECRET = "delivery_qr_test_webhook_secret";
process.env.FINANCE_SCHEDULER_ENABLED = "false";

import AppSettings from "../models/AppSettings";
import CashCollection from "../models/CashCollection";
import Commission from "../models/Commission";
import Customer from "../models/Customer";
import Delivery from "../models/Delivery";
import Order from "../models/Order";
import OrderItem from "../models/OrderItem";
import Payment from "../models/Payment";
import Product from "../models/Product";
import Seller from "../models/Seller";
import * as commissionService from "../services/commissionService";
import * as courierCodService from "../services/courierCodService";
import {
  closeDeliveryCodQr,
  createDeliveryCodQr,
  DeliveryCodQrError,
  getDeliveryCodQrStatus,
  reconcilePendingDoorstepQrBeforeOtp,
  setDeliveryQrClientForTests,
} from "../services/deliveryCodQrService";
import { settleCancelledOrderItems } from "../services/orderPartCancellationService";
import { handleWebhook } from "../services/paymentService";
import { getDeliveryPartnerQcContext } from "../modules/delivery/utils/deliveryOrderScopingHelper";

type FakeQr = {
  id: string;
  status: string;
  close_reason?: string;
  payment_amount: number;
  notes: any;
  payments_count_received: number;
  payments: any[];
  close_by: number;
};
const qrs = new Map<string, FakeQr>();
let qrSeq = 0;

setDeliveryQrClientForTests({
  async create(params: any) {
    const qr: FakeQr = {
      id: `qr_DELIV${++qrSeq}`,
      status: "active",
      payment_amount: params.payment_amount,
      notes: params.notes,
      payments_count_received: 0,
      payments: [],
      close_by: params.close_by,
    };
    qrs.set(qr.id, qr);
    return { ...qr, image_url: `https://rzp.io/i/${qr.id}` };
  },
  async fetch(id: string) {
    const qr = qrs.get(id);
    if (!qr) throw { error: { description: "QR not found" } };
    return qr;
  },
  async fetchAllPayments(id: string) {
    return { items: qrs.get(id)?.payments || [] };
  },
  async close(id: string) {
    const qr = qrs.get(id);
    if (qr) {
      qr.status = "closed";
      qr.close_reason = "on_demand";
    }
    return qr;
  },
});

const payQr = (id: string, rupees: number, status = "captured") => {
  const qr = qrs.get(id)!;
  const payId = `pay_DLV${qr.payments.length + 1}_${id}`;
  qr.payments.push({ id: payId, amount: Math.round(rupees * 100), status, method: "upi" });
  qr.payments_count_received = qr.payments.length;
  qr.status = "closed";
  qr.close_reason = "paid";
  return payId;
};

let seq = 0;
const uniq = () => `${Date.now()}${++seq}`;

async function setupBase() {
  const u = uniq();
  const cust = await Customer.create({
    name: `Cust ${u}`,
    email: `c${u}@t.test`,
    phone: `9${u.slice(-9)}`,
  });
  const seller = await Seller.create({
    sellerName: `Seller ${u}`,
    storeName: `Store ${u}`,
    email: `s${u}@t.test`,
    mobile: `8${u.slice(-9)}`,
    category: "Grocery",
    commissionRate: 10,
    commission: 10,
    balance: 0,
    onHoldBalance: 0,
    status: "Approved",
  });
  const rider = await Delivery.create({
    name: `Rider ${u}`,
    mobile: `7${u.slice(-9)}`,
    email: `r${u}@t.test`,
    password: "Password@123",
    commissionRate: 5,
    balance: 0,
    cashCollected: 0,
    pendingAdminPayout: 0,
    status: "Active",
    location: { type: "Point", coordinates: [75.8, 22.7] },
  });
  const prodQc = await Product.create({
    productName: `QC Prod ${u}`,
    price: 200,
    discPrice: 200,
    stock: 100,
    isReturnable: true,
    maxReturnDays: 7,
    seller: seller._id,
    category: new mongoose.Types.ObjectId(),
    headerCategoryId: new mongoose.Types.ObjectId(),
    productType: "QUICK_COMMERCE",
  });
  const prodEcom = await Product.create({
    productName: `Ecom Prod ${u}`,
    price: 500,
    discPrice: 500,
    stock: 100,
    isReturnable: true,
    maxReturnDays: 7,
    seller: seller._id,
    category: new mongoose.Types.ObjectId(),
    headerCategoryId: new mongoose.Types.ObjectId(),
    productType: "ECOMMERCE",
  });
  return { cust, seller, rider, prodQc, prodEcom };
}

async function run() {
  const replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  const results: string[] = [];
  const check = async (name: string, fn: () => Promise<void>) => {
    try {
      await fn();
      results.push(`PASS ${name}`);
    } catch (e: any) {
      results.push(`FAIL ${name}\n     ${e?.stack || e?.message || e}`);
    }
  };

  try {
    await mongoose.connect(replSet.getUri("olovely_delivery_cod_qr_test"));
    await AppSettings.create({
      appName: "Olovely",
      businessName: "Olovely Test",
      globalCommissionRate: 10,
      deliveryCommissionRate: 5,
    } as any);

    await check("1. Pure QC COD -> QR generated, paid to Admin, zero rider cash debt on delivery", async () => {
      const { cust, seller, rider, prodQc } = await setupBase();
      const order: any = await Order.create({
        orderNumber: `ORD${uniq()}`,
        customer: cust._id,
        customerName: cust.name,
        customerEmail: cust.email,
        customerPhone: cust.phone,
        deliveryAddress: { address: "MG Rd", city: "Indore", pincode: "452001" },
        subtotal: 200,
        shipping: 30,
        platformFee: 5,
        tipAmount: 15,
        total: 250,
        codAmountPending: 250,
        paymentMethod: "COD",
        paymentStatus: "Pending",
        status: "Out for Delivery",
        deliveryBoy: rider._id,
        deliveryBoyStatus: "Picked Up",
        orderType: "QUICK_COMMERCE",
        items: [],
      });
      const item = await OrderItem.create({
        order: order._id,
        product: prodQc._id,
        seller: seller._id,
        productName: prodQc.productName,
        unitPrice: 200,
        quantity: 1,
        total: 200,
        commissionRate: 10,
        productType: "QUICK_COMMERCE",
        fulfillmentType: "LOCAL_DELIVERY",
      });
      order.items = [item._id];
      order.fulfillmentGroups = [
        {
          groupId: "FG_QC",
          fulfillmentType: "LOCAL_DELIVERY",
          status: "OutForDelivery",
          items: [item._id],
          deliveryBoy: rider._id,
          subtotal: 200,
          shippingFee: 30,
        },
      ];
      await order.save();

      const qr = await createDeliveryCodQr(String(order._id), String(rider._id));
      assert.equal(qr.amount, 250);
      assert.ok(qr.qrCodeId.startsWith("qr_"));

      // Re-creating while active reuses the same QR
      const reused = await createDeliveryCodQr(String(order._id), String(rider._id));
      assert.equal(reused.qrCodeId, qr.qrCodeId);

      // Customer scans and pays ₹250 directly to Admin
      const rzpPayId = payQr(qr.qrCodeId, 250);
      const status = await getDeliveryCodQrStatus(String(order._id), qr.qrCodeId, String(rider._id));
      assert.equal(status.paid, true);
      assert.equal(status.settled, true);
      assert.equal(status.paymentId, rzpPayId);

      const paidOrder: any = await Order.findById(order._id).populate("items");
      assert.equal(paidOrder.qcDoorstepOnlinePaid, true);
      assert.equal(paidOrder.paymentMethod, "Online");
      assert.equal(paidOrder.paymentStatus, "Paid");
      assert.equal(paidOrder.codAmountPending, 0);
      assert.equal(paidOrder.onlineAmountPaid, 250);

      const payDoc = await Payment.findOne({ order: order._id, razorpayPaymentId: rzpPayId }).lean();
      assert.ok(payDoc);
      assert.equal(payDoc!.amount, 250);
      assert.equal(payDoc!.status, "Completed");

      // Delivery app context now shows ₹0 cash to collect
      const qcCtx = getDeliveryPartnerQcContext(paidOrder, String(rider._id));
      assert.equal(qcCtx.assignedQcCodAmount, 0);

      // Deliver order -> rider gets earning + tip, zero cash debt / CashCollection, seller gets PREPAID commission
      paidOrder.status = "Delivered";
      paidOrder.deliveredAt = new Date();
      paidOrder.fulfillmentGroups[0].status = "Delivered";
      await paidOrder.save();

      const fin = await commissionService.recordDeliveryFinancials(String(order._id), String(rider._id));
      assert.equal(fin.success, true);

      const updatedRider: any = await Delivery.findById(rider._id).lean();
      assert.equal(updatedRider.pendingAdminPayout, 0);
      assert.equal(updatedRider.cashCollected, 0);
      assert.ok(updatedRider.balance > 0, "Rider must still receive delivery fee + tip");
      assert.equal(await CashCollection.countDocuments({ order: order._id }), 0);

      const sellerComm: any = await Commission.findOne({ order: order._id, type: "SELLER" }).lean();
      assert.equal(sellerComm.settlementChannel, "PREPAID");
      assert.equal(sellerComm.status, "OnHold");
    });

    await check("2. Race guard: closing QR after capture refuses Cash switch & settles Online", async () => {
      const { cust, seller, rider, prodQc } = await setupBase();
      const order: any = await Order.create({
        orderNumber: `ORD${uniq()}`,
        customer: cust._id,
        customerName: cust.name,
        customerEmail: cust.email,
        customerPhone: cust.phone,
        deliveryAddress: { address: "MG Rd", city: "Indore", pincode: "452001" },
        subtotal: 150,
        shipping: 20,
        platformFee: 0,
        tipAmount: 0,
        total: 170,
        codAmountPending: 170,
        paymentMethod: "COD",
        paymentStatus: "Pending",
        status: "Out for Delivery",
        deliveryBoy: rider._id,
        orderType: "QUICK_COMMERCE",
        items: [],
      });
      const item = await OrderItem.create({
        order: order._id,
        product: prodQc._id,
        seller: seller._id,
        productName: prodQc.productName,
        unitPrice: 150,
        quantity: 1,
        total: 150,
        commissionRate: 10,
        productType: "QUICK_COMMERCE",
        fulfillmentType: "LOCAL_DELIVERY",
      });
      order.items = [item._id];
      order.fulfillmentGroups = [
        {
          groupId: "FG_QC",
          fulfillmentType: "LOCAL_DELIVERY",
          status: "OutForDelivery",
          items: [item._id],
          deliveryBoy: rider._id,
          subtotal: 150,
          shippingFee: 20,
        },
      ];
      await order.save();

      const qr = await createDeliveryCodQr(String(order._id), String(rider._id));
      payQr(qr.qrCodeId, 170);

      const closeRes = await closeDeliveryCodQr(String(order._id), qr.qrCodeId, String(rider._id));
      assert.equal(closeRes.closed, false);
      assert.equal(closeRes.alreadyPaid, true);

      const refreshed: any = await Order.findById(order._id).lean();
      assert.equal(refreshed.qcDoorstepOnlinePaid, true);
      assert.equal(refreshed.codAmountPending, 0);
    });

    await check("3. MIXED COD order -> QR collects only QC share, courier COD stays untouched", async () => {
      const { cust, seller, rider, prodQc, prodEcom } = await setupBase();
      const order: any = await Order.create({
        orderNumber: `ORD${uniq()}`,
        customer: cust._id,
        customerName: cust.name,
        customerEmail: cust.email,
        customerPhone: cust.phone,
        deliveryAddress: { address: "MG Rd", city: "Indore", pincode: "452001" },
        subtotal: 700,
        shipping: 60,
        platformFee: 2,
        tipAmount: 10,
        total: 772,
        codAmountPending: 772,
        paymentMethod: "COD",
        paymentStatus: "Pending",
        status: "Out for Delivery",
        deliveryBoy: rider._id,
        orderType: "MIXED",
        items: [],
      });
      const qcItem = await OrderItem.create({
        order: order._id,
        product: prodQc._id,
        seller: seller._id,
        productName: prodQc.productName,
        unitPrice: 200,
        quantity: 1,
        total: 200,
        commissionRate: 10,
        productType: "QUICK_COMMERCE",
        fulfillmentType: "LOCAL_DELIVERY",
      });
      const ecomItem = await OrderItem.create({
        order: order._id,
        product: prodEcom._id,
        seller: seller._id,
        productName: prodEcom.productName,
        unitPrice: 500,
        quantity: 1,
        total: 500,
        commissionRate: 10,
        productType: "ECOMMERCE",
        fulfillmentType: "COURIER_SHIPPING",
      });
      order.items = [qcItem._id, ecomItem._id];
      order.fulfillmentGroups = [
        {
          groupId: "FG_QC",
          fulfillmentType: "LOCAL_DELIVERY",
          status: "OutForDelivery",
          items: [qcItem._id],
          deliveryBoy: rider._id,
          subtotal: 200,
          shippingFee: 20,
        },
        {
          groupId: "FG_ECOM",
          fulfillmentType: "COURIER_SHIPPING",
          status: "Shipped",
          items: [ecomItem._id],
          subtotal: 500,
          shippingFee: 40,
        },
      ];
      await order.save();

      // Rider collects ONLY QC items (200) + QC shipping (20) + tip (10) = ₹230
      const qr = await createDeliveryCodQr(String(order._id), String(rider._id));
      assert.equal(qr.amount, 230);

      payQr(qr.qrCodeId, 230);
      await getDeliveryCodQrStatus(String(order._id), qr.qrCodeId, String(rider._id));

      const afterPay: any = await Order.findById(order._id).populate("items");
      assert.equal(afterPay.qcDoorstepOnlinePaid, true);
      assert.equal(afterPay.paymentMethod, "COD", "MIXED order keeps COD for courier share");
      assert.equal(afterPay.codAmountPending, 542);
      assert.equal(await courierCodService.computeCourierCodAmount(afterPay), 542);

      // Complete both QC and courier deliveries
      afterPay.fulfillmentGroups[0].status = "Delivered";
      afterPay.fulfillmentGroups[1].status = "Delivered";
      afterPay.deliveryBoyStatus = "Delivered";
      afterPay.status = "Delivered";
      afterPay.deliveredAt = new Date();
      await afterPay.save();

      await commissionService.recordDeliveryFinancials(String(order._id), String(rider._id));

      const updatedRider: any = await Delivery.findById(rider._id).lean();
      assert.equal(updatedRider.pendingAdminPayout, 0);
      assert.equal(updatedRider.cashCollected, 0);
      assert.equal(await CashCollection.countDocuments({ order: order._id }), 0);

      const qcComm: any = await Commission.findOne({ orderItem: qcItem._id, type: "SELLER" }).lean();
      const ecomComm: any = await Commission.findOne({ orderItem: ecomItem._id, type: "SELLER" }).lean();
      assert.equal(qcComm.settlementChannel, "PREPAID");
      assert.equal(ecomComm.settlementChannel, "COURIER_COD");
    });

    await check("4. Razorpay payment.captured / qr_code.credited webhook finalizes without refunding", async () => {
      const { cust, seller, rider, prodQc } = await setupBase();
      const order: any = await Order.create({
        orderNumber: `ORD${uniq()}`,
        customer: cust._id,
        customerName: cust.name,
        customerEmail: cust.email,
        customerPhone: cust.phone,
        deliveryAddress: { address: "MG Rd", city: "Indore", pincode: "452001" },
        subtotal: 120,
        shipping: 0,
        platformFee: 0,
        tipAmount: 0,
        total: 120,
        codAmountPending: 120,
        paymentMethod: "COD",
        paymentStatus: "Pending",
        status: "Out for Delivery",
        deliveryBoy: rider._id,
        orderType: "QUICK_COMMERCE",
        items: [],
      });
      const item = await OrderItem.create({
        order: order._id,
        product: prodQc._id,
        seller: seller._id,
        productName: prodQc.productName,
        unitPrice: 120,
        quantity: 1,
        total: 120,
        commissionRate: 10,
        productType: "QUICK_COMMERCE",
        fulfillmentType: "LOCAL_DELIVERY",
      });
      order.items = [item._id];
      await order.save();

      const qr = await createDeliveryCodQr(String(order._id), String(rider._id));
      const webhookBody = {
        event: "payment.captured",
        payload: {
          payment: {
            entity: {
              id: `pay_wh_${uniq()}`,
              amount: 12000,
              status: "captured",
              qr_code_id: qr.qrCodeId,
              notes: { source: "DELIVERY_COD_QR", orderId: String(order._id) },
            },
          },
        },
      };
      const raw = JSON.stringify(webhookBody);
      const sig = crypto
        .createHmac("sha256", process.env.RAZORPAY_WEBHOOK_SECRET!)
        .update(raw)
        .digest("hex");

      const whRes = await handleWebhook(webhookBody, sig, undefined, raw);
      assert.equal(whRes.success, true);

      const refreshed: any = await Order.findById(order._id).lean();
      assert.equal(refreshed.qcDoorstepOnlinePaid, true);
      assert.equal(refreshed.paymentMethod, "Online");
      assert.equal(refreshed.paymentStatus, "Paid");
      assert.equal(refreshed.codAmountPending, 0);
    });

    await check("5. Unassigned rider is rejected from generating QR", async () => {
      const { cust, seller, rider, prodQc } = await setupBase();
      const otherRider = await Delivery.create({
        name: "Other Rider",
        mobile: `7${uniq().slice(-9)}`,
        email: `other${uniq()}@t.test`,
        password: "Password@123",
        status: "Active",
      });
      const order: any = await Order.create({
        orderNumber: `ORD${uniq()}`,
        customer: cust._id,
        customerName: cust.name,
        customerEmail: cust.email,
        customerPhone: cust.phone,
        deliveryAddress: { address: "MG Rd", city: "Indore", pincode: "452001" },
        subtotal: 100,
        shipping: 0,
        total: 100,
        codAmountPending: 100,
        paymentMethod: "COD",
        paymentStatus: "Pending",
        status: "Out for Delivery",
        deliveryBoy: rider._id,
        orderType: "QUICK_COMMERCE",
        items: [],
      });
      const item = await OrderItem.create({
        order: order._id,
        product: prodQc._id,
        seller: seller._id,
        productName: prodQc.productName,
        unitPrice: 100,
        quantity: 1,
        total: 100,
        commissionRate: 10,
        productType: "QUICK_COMMERCE",
        fulfillmentType: "LOCAL_DELIVERY",
      });
      order.items = [item._id];
      await order.save();

      await assert.rejects(
        () => createDeliveryCodQr(String(order._id), String(otherRider._id)),
        (err: any) => err instanceof DeliveryCodQrError && err.statusCode === 403,
      );
    });

    await check("6. OTP guard reconciles paid QR & closes unpaid QR; MIXED full-cancel refunds doorstep QR", async () => {
      const { cust, seller, rider, prodQc, prodEcom } = await setupBase();
      // Case A: OTP reconciliation closes unpaid QR when completing in Cash
      const cashOrder: any = await Order.create({
        orderNumber: `ORD${uniq()}`,
        customer: cust._id,
        customerName: cust.name,
        customerEmail: cust.email,
        customerPhone: cust.phone,
        deliveryAddress: { address: "MG Rd", city: "Indore", pincode: "452001" },
        subtotal: 100,
        shipping: 0,
        total: 100,
        codAmountPending: 100,
        paymentMethod: "COD",
        paymentStatus: "Pending",
        status: "Out for Delivery",
        deliveryBoy: rider._id,
        orderType: "QUICK_COMMERCE",
        items: [],
      });
      const cItem = await OrderItem.create({
        order: cashOrder._id,
        product: prodQc._id,
        seller: seller._id,
        productName: prodQc.productName,
        unitPrice: 100,
        quantity: 1,
        total: 100,
        commissionRate: 10,
        productType: "QUICK_COMMERCE",
        fulfillmentType: "LOCAL_DELIVERY",
      });
      cashOrder.items = [cItem._id];
      await cashOrder.save();

      const unpaidQr = await createDeliveryCodQr(String(cashOrder._id), String(rider._id));
      const recRes = await reconcilePendingDoorstepQrBeforeOtp(String(cashOrder._id), String(rider._id), {
        closeIfUnpaid: true,
      });
      assert.equal(recRes.paidOnline, false);
      assert.equal(qrs.get(unpaidQr.qrCodeId)?.status, "closed");
      const cashAfter: any = await Order.findById(cashOrder._id).lean();
      assert.equal(cashAfter.doorstepQrCodeId, undefined);

      // Case B: MIXED order with doorstep QR paid -> full cancellation refunds doorstep QR onlineAmountPaid
      const mixedOrder: any = await Order.create({
        orderNumber: `ORD${uniq()}`,
        customer: cust._id,
        customerName: cust.name,
        customerEmail: cust.email,
        customerPhone: cust.phone,
        deliveryAddress: { address: "MG Rd", city: "Indore", pincode: "452001" },
        subtotal: 700,
        shipping: 60,
        platformFee: 0,
        tipAmount: 0,
        total: 760,
        codAmountPending: 760,
        paymentMethod: "COD",
        paymentStatus: "Pending",
        status: "Out for Delivery",
        deliveryBoy: rider._id,
        orderType: "MIXED",
        items: [],
      });
      const mQc = await OrderItem.create({
        order: mixedOrder._id,
        product: prodQc._id,
        seller: seller._id,
        productName: prodQc.productName,
        unitPrice: 200,
        quantity: 1,
        total: 200,
        commissionRate: 10,
        productType: "QUICK_COMMERCE",
        fulfillmentType: "LOCAL_DELIVERY",
      });
      const mEcom = await OrderItem.create({
        order: mixedOrder._id,
        product: prodEcom._id,
        seller: seller._id,
        productName: prodEcom.productName,
        unitPrice: 500,
        quantity: 1,
        total: 500,
        commissionRate: 10,
        productType: "ECOMMERCE",
        fulfillmentType: "COURIER_SHIPPING",
      });
      mixedOrder.items = [mQc._id, mEcom._id];
      mixedOrder.fulfillmentGroups = [
        {
          groupId: "FG_QC",
          fulfillmentType: "LOCAL_DELIVERY",
          status: "OutForDelivery",
          items: [mQc._id],
          deliveryBoy: rider._id,
          subtotal: 200,
          shippingFee: 20,
        },
        {
          groupId: "FG_ECOM",
          fulfillmentType: "COURIER_SHIPPING",
          status: "Shipped",
          items: [mEcom._id],
          subtotal: 500,
          shippingFee: 40,
        },
      ];
      await mixedOrder.save();

      const mQr = await createDeliveryCodQr(String(mixedOrder._id), String(rider._id));
      payQr(mQr.qrCodeId, 220);
      await getDeliveryCodQrStatus(String(mixedOrder._id), mQr.qrCodeId, String(rider._id));

      const cancelRes = await settleCancelledOrderItems(String(mixedOrder._id), [String(mQc._id), String(mEcom._id)], {
        reason: "Test full cancel after doorstep QR",
      });
      assert.equal(cancelRes.success, true);
      assert.equal(cancelRes.codReduced, 540);
      assert.equal(cancelRes.refunded, 220);
    });
  } finally {
    setDeliveryQrClientForTests(null);
    await mongoose.disconnect();
    await replSet.stop();
  }

  console.log(results.join("\n"));
  const failed = results.filter((r) => r.startsWith("FAIL")).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  if (failed) process.exit(1);
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
