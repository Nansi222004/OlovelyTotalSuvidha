/**
 * Isolated B-6 (Financial Reporting & KPI Alignment) & B-7 (Self-Delivery Cleanup) test suite.
 * Uses MongoMemoryReplSet — never touches production MongoDB or live payment/shipping gateways.
 *
 * Run: node scripts/runTypeScriptTest.cjs src/scripts/testB6B7FinancialReportingIsolated.ts
 */
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";

delete process.env.MONGODB_URI;
delete process.env.MONGO_URI;
process.env.NODE_ENV = "test";
process.env.JWT_SECRET = "test-only-secret";

import Customer from "../models/Customer";
import Seller from "../models/Seller";
import Product from "../models/Product";
import Order from "../models/Order";
import OrderItem from "../models/OrderItem";
import Commission from "../models/Commission";
import Return from "../models/Return";
import {
  getFinanceKpis,
  getGroupedNetSales,
  getTopSellersKpis,
  getSalesByLocationKpis,
  parseIstDateRange,
} from "../services/financeKpiService";
import { buildSellerOrderEarning, settleSellerCommissions } from "../services/sellerSettlementService";
import { updateOrderStatus as sellerUpdateOrderStatus } from "../modules/seller/controllers/orderController";
import { getOrderCODBreakdown, exportOrders } from "../modules/admin/controllers/adminOrderController";

type Result = { name: string; pass: boolean; detail: string };
const results: Result[] = [];
async function check(name: string, fn: () => Promise<string | void>) {
  try {
    results.push({ name, pass: true, detail: (await fn()) || "" });
  } catch (e: any) {
    results.push({ name, pass: false, detail: e?.message || String(e) });
  }
}
const expectTrue = (label: string, v: any) => {
  if (!v) throw new Error(label);
};
const expectEq = (label: string, a: any, b: any) => {
  if (a !== b) throw new Error(`${label}: expected ${b}, got ${a}`);
};

const runController = (handler: any, req: any): Promise<{ statusCode: number; body: any; headers: Record<string, string> }> => {
  return new Promise((resolve, reject) => {
    let statusCode = 200;
    const headers: Record<string, string> = {};
    const res: any = {
      status(c: number) {
        statusCode = c;
        return res;
      },
      json(d: any) {
        resolve({ statusCode, body: d, headers });
        return res;
      },
      send(d: any) {
        resolve({ statusCode, body: d, headers });
        return res;
      },
      setHeader(k: string, v: string) {
        headers[k.toLowerCase()] = v;
      },
    };
    Promise.resolve(handler(req, res, (err: any) => (err ? reject(err) : undefined))).catch(reject);
  });
};

async function main() {
  const replset = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(replset.getUri());

  try {
    const cust = await Customer.create({
      name: "B6 Customer",
      email: "b6@t.test",
      phone: "9876543210",
      walletAmount: 0,
    });
    const sellerA = await Seller.create({
      sellerName: "Seller A",
      storeName: "Store A",
      email: "sa@t.test",
      mobile: "9876543211",
      password: "Password123!",
      category: "Grocery",
      commission: 10,
      status: "Approved",
    });
    const prodA = await Product.create({
      productName: "Item A",
      seller: sellerA._id,
      category: new mongoose.Types.ObjectId(),
      price: 1180,
      taxRate: 18,
      stock: 100,
      status: "Active",
      productType: "QUICK_COMMERCE",
    } as any);

    // 1. IST midnight boundary: 2026-11-10T18:29:59Z (Nov 10 IST) vs 2026-11-10T18:30:00Z (Nov 11 IST)
    const nov10Utc = new Date("2026-11-10T18:29:59.000Z"); // 23:59:59 IST Nov 10
    const nov11Utc = new Date("2026-11-10T18:30:00.000Z"); // 00:00:00 IST Nov 11

    const mkOrder = async (opts: {
      orderNumber: string;
      orderDate: Date;
      status: string;
      city: string;
      totalItem: number;
      discount?: number;
      sellerPromo?: number;
      shipping?: number;
      deliveryPreference?: "Self" | "Admin";
      paymentStatus?: string;
    }) => {
      const o = await Order.create({
        orderNumber: opts.orderNumber,
        customer: cust._id,
        customerName: cust.name,
        customerEmail: cust.email,
        customerPhone: cust.phone,
        orderDate: opts.orderDate,
        status: opts.status,
        paymentMethod: "COD",
        paymentStatus: opts.paymentStatus || "Pending",
        subtotal: opts.totalItem,
        discount: opts.discount || 0,
        sellerFundedPromotionDiscount: opts.sellerPromo || 0,
        shipping: opts.shipping ?? 40,
        platformFee: 5,
        tipAmount: 20,
        total: opts.totalItem - (opts.discount || 0) + (opts.shipping ?? 40) + 5 + 20,
        deliveryPreference: opts.deliveryPreference,
        deliveryAddress: { address: "123 Main", city: opts.city, pincode: "452001" },
        items: [],
      } as any);
      const oi = await OrderItem.create({
        order: o._id,
        product: prodA._id,
        seller: sellerA._id,
        productName: "Item A",
        quantity: 1,
        unitPrice: opts.totalItem,
        subtotal: opts.totalItem,
        total: opts.totalItem,
        taxRate: 18,
        taxAmount: Math.round(((opts.totalItem * 18) / 118) * 100) / 100,
        promotion: opts.sellerPromo ? { sellerFundedDiscount: opts.sellerPromo } : undefined,
      } as any);
      o.items = [oi._id as any];
      await o.save();
      return { o, oi };
    };

    // Normal delivered order on Nov 10 IST with ₹100 platform coupon & ₹40 shipping & ₹20 tip
    const { o: o1 } = await mkOrder({
      orderNumber: "ORD-NOV10",
      orderDate: nov10Utc,
      status: "Delivered",
      paymentStatus: "Paid",
      city: "Indore",
      totalItem: 1180,
      discount: 100,
    });

    // Cancelled order on Nov 10 IST (must be excluded from all GMV/NetSales/Location/TopSeller)
    await mkOrder({
      orderNumber: "ORD-CANCELLED",
      orderDate: nov10Utc,
      status: "Cancelled",
      city: "Indore",
      totalItem: 5000,
    });

    // Partial return on Nov 11 IST order (₹1180 order, ₹500 returned)
    const { o: o3, oi: oi3 } = await mkOrder({
      orderNumber: "ORD-NOV11-RET",
      orderDate: nov11Utc,
      status: "Delivered",
      paymentStatus: "Paid",
      city: "Bhopal",
      totalItem: 1180,
      sellerPromo: 180,
    });
    await Return.create({
      order: o3._id,
      orderItem: oi3._id,
      customer: cust._id,
      reason: "Damaged",
      quantity: 1,
      refundAmount: 500,
      status: "Completed",
    } as any);

    await check("B-6: IST midnight boundary separates Nov 10 and Nov 11 accurately", async () => {
      const nov10Range = parseIstDateRange("2026-11-10", "2026-11-10");
      const nov11Range = parseIstDateRange("2026-11-11", "2026-11-11");
      const k10 = await getFinanceKpis(nov10Range);
      const k11 = await getFinanceKpis(nov11Range);
      expectEq("Nov 10 GMV", k10.gmv, 1180);
      expectEq("Nov 10 NetSales (GMV - platform coupon)", k10.netSales, 1080);
      expectEq("Nov 11 GMV", k11.gmv, 1180);
      expectEq("Nov 11 NetSales (GMV - completed return)", k11.netSales, 680);
    });

    await check("B-6: getGroupedNetSales deducts completed return refunds and excludes Cancelled", async () => {
      const range = parseIstDateRange("2026-11-10", "2026-11-11");
      const daily = await getGroupedNetSales(range.from!, range.to!, "%Y-%m-%d");
      const d10 = daily.find((d) => d.date === "2026-11-10");
      const d11 = daily.find((d) => d.date === "2026-11-11");
      expectEq("Nov 10 daily net sales", d10?.value, 1080);
      expectEq("Nov 11 daily net sales", d11?.value, 680);
    });

    await check("B-6: getSalesByLocationKpis deducts completed returns & excludes shipping, tips, fees & Cancelled", async () => {
      const byLoc = await getSalesByLocationKpis();
      const kpis = await getFinanceKpis();
      const indore = byLoc.find((x: any) => x.location === "Indore");
      const bhopal = byLoc.find((x: any) => x.location === "Bhopal");
      expectEq("Indore merchandise net (1180 - 100 coupon)", indore?.amount, 1080);
      expectEq("Bhopal merchandise net (1180 - 500 completed return)", bhopal?.amount, 680);
      const sumCities = byLoc.reduce((s: number, x: any) => s + x.amount, 0);
      expectEq("Sum of city sales equals overall Net Sales", sumCities, kpis.netSales);
    });

    await check("B-6: getTopSellersKpis deducts sellerFundedDiscount and excludes Cancelled", async () => {
      const top = await getTopSellersKpis(10);
      expectEq("Seller count", top.length, 1);
      // 1180 (o1) + (1180 - 180 sellerPromo on o3) = 2180
      expectEq("Seller A net revenue", top[0].totalRevenue, 2180);
      expectEq("Seller A orders", top[0].totalOrders, 2);
    });

    await check("B-6 / B-3: buildSellerOrderEarning recomputes GST on post-seller-promo Commission", async () => {
      await Commission.create({
        order: o3._id,
        orderItem: oi3._id,
        seller: sellerA._id,
        type: "SELLER",
        orderAmount: 1000, // 1180 - 180 sellerPromo
        commissionRate: 10,
        commissionAmount: 84.75, // 10% of (1000 / 1.18 = 847.46)
        status: "OnHold",
        settlementChannel: "RIDER_COD",
      } as any);
      const earning = await buildSellerOrderEarning(o3._id.toString(), sellerA._id.toString());
      expectEq("taxableValue ex-GST on 1000", earning.taxableValue, 847.46);
      expectEq("gstIncluded on 1000", earning.gstIncluded, 152.54);
    });

    await check("B-6 / B-5: Seller settlement respects return window (OnHold -> Paid)", async () => {
      const comm = await Commission.create({
        order: o1._id,
        orderItem: o1.items[0],
        seller: sellerA._id,
        type: "SELLER",
        orderAmount: 1180,
        commissionRate: 10,
        commissionAmount: 100,
        status: "Pending",
        settlementChannel: "RIDER_COD",
      } as any);
      await settleSellerCommissions([comm._id], {
        deliveredAt: new Date(), // window open
      });
      const afterHold = await Commission.findById(comm._id);
      expectEq("Held in escrow while return window open", afterHold?.status, "OnHold");
    });

    await check("B-7: Seller updateOrderStatus rejects new deliveryPreference='Self' with 400", async () => {
      const { o: newOrder } = await mkOrder({
        orderNumber: "ORD-NEW-B7",
        orderDate: new Date(),
        status: "Received",
        city: "Indore",
        totalItem: 500,
      });
      const res = await runController(sellerUpdateOrderStatus, {
        params: { id: newOrder._id.toString() },
        body: { status: "Accepted", deliveryPreference: "Self" },
        user: { userId: sellerA._id.toString(), userType: "Seller" },
      });
      expectEq("HTTP 400 returned", res.statusCode, 400);
      expectTrue("Error mentions not supported", /not supported/i.test(res.body?.message || ""));
    });

    await check("B-7: Historical Self orders remain readable with truthful note & IST CSV export", async () => {
      const { o: oldSelf } = await mkOrder({
        orderNumber: "ORD-OLD-SELF",
        orderDate: nov10Utc,
        status: "Delivered",
        city: "Indore",
        totalItem: 500,
        deliveryPreference: "Self",
      });
      const codRes = await runController(getOrderCODBreakdown, {
        params: { id: oldSelf._id.toString() },
      });
      expectEq("COD breakdown 200", codRes.statusCode, 200);
      expectTrue(
        "Note states fee belongs to platform",
        /delivery fee belongs to platform/i.test(codRes.body?.data?.note || "")
      );
      expectTrue(
        "No misleading goes to seller(s) text",
        !/goes to seller/i.test(codRes.body?.data?.note || "")
      );

      const csvRes = await runController(exportOrders, {
        query: { dateFrom: "2026-11-10", dateTo: "2026-11-10" },
      });
      expectEq("CSV export 200", csvRes.statusCode, 200);
      expectTrue("CSV includes ORD-OLD-SELF (IST Nov 10)", String(csvRes.body).includes("ORD-OLD-SELF"));
      expectTrue("CSV marks Legacy Self Assigned", String(csvRes.body).includes("Legacy Self Assigned"));
    });
  } catch (err) {
    console.error("SUITE SETUP/EXECUTION ERROR:", err);
    throw err;
  } finally {
    await new Promise((r) => setTimeout(r, 300));
    await mongoose.disconnect();
    await replset.stop();
  }

  const passed = results.filter((r) => r.pass).length;
  for (const r of results) {
    console.log(`${r.pass ? "PASS" : "FAIL"}  ${r.name}${r.detail ? ` — ${r.detail}` : ""}`);
  }
  console.log(`\nB-6 / B-7 Isolated Suite: ${passed}/${results.length} passed`);
  if (passed !== results.length) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
