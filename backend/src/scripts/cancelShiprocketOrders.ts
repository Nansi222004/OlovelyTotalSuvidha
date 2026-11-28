/**
 * Cancel specific orders AT SHIPROCKET ONLY (frees the courier pickup and triggers Shiprocket's
 * freight / COD-charge reversal to the wallet). Our DB is NOT modified.
 *
 * Safety: an order is only cancelled when the linked app order is already closed
 * (Cancelled / Rejected / Returned). Active app orders are refused unless --force is given.
 *
 * DRY RUN by default (read-only). Add --apply to actually cancel.
 *
 *   npx tsx src/scripts/cancelShiprocketOrders.ts --ids=1764486517
 *   npx tsx src/scripts/cancelShiprocketOrders.ts --ids=1764486517,1764708205 --apply
 */
import dotenv from "dotenv";
dotenv.config();
import mongoose from "mongoose";
import Order from "../models/Order";
import { shiprocketHttpClient } from "../services/shipping/shiprocketHttpClient";
import { ShiprocketProvider } from "../services/shipping/shiprocketProvider";

const args = process.argv.slice(2);
const APPLY = args.includes("--apply");
const FORCE = args.includes("--force");
const ids = ((args.find((a) => a.startsWith("--ids=")) || "").split("=")[1] || "")
  .split(",")
  .map((s) => s.trim().replace(/^#/, ""))
  .filter(Boolean);

const CLOSED_APP_STATUSES = ["Cancelled", "Rejected", "Returned"];
const FINAL_SR_STATUSES = ["CANCELED", "CANCELLED", "DELIVERED", "RTO DELIVERED"];

async function showSr(id: string) {
  const r: any = await shiprocketHttpClient.request({ method: "GET", url: `/v1/external/orders/show/${id}` });
  const d = r?.data || r;
  return {
    status: String(d?.status || ""),
    shipment: d?.shipments?.status || "-",
    awb: d?.shipments?.awb || "-",
    courier: d?.shipments?.courier || "-",
    payment: `${d?.payment_method} ₹${d?.total}`,
    customer: d?.customer_name,
  };
}

async function wallet() {
  const w: any = await shiprocketHttpClient.request({ method: "GET", url: "/v1/external/account/details/wallet-balance" });
  return (w?.data || w)?.balance_amount;
}

(async () => {
  if (!ids.length) throw new Error("Pass --ids=<shiprocketOrderId>[,<id>...]");
  await mongoose.connect(process.env.MONGODB_URI as string);
  console.log(`Mode: ${APPLY ? "APPLY (will cancel at Shiprocket)" : "DRY RUN (no changes)"} | wallet before: ₹${await wallet()}\n`);

  const provider = new ShiprocketProvider();
  for (const id of ids) {
    const before = await showSr(id);
    const app: any = await Order.findOne({ "fulfillmentGroups.thirdPartyOrderDetails.externalOrderId": id })
      .select("orderNumber status paymentStatus")
      .lean();
    const appLabel = app ? `${app.orderNumber} (${app.status}/${app.paymentStatus})` : "NOT IN APP";
    console.log(`SR#${id} | ${before.customer} | ${before.payment} | SR=${before.status} / ${before.shipment} | awb=${before.awb} ${before.courier} | app=${appLabel}`);

    if (FINAL_SR_STATUSES.includes(before.status.toUpperCase())) {
      console.log("  -> skip: already final at Shiprocket\n");
      continue;
    }
    if (app && !CLOSED_APP_STATUSES.includes(app.status) && !FORCE) {
      console.log(`  -> REFUSED: app order is still '${app.status}'. Use --force only if you are sure.\n`);
      continue;
    }
    if (!APPLY) {
      console.log("  -> would cancel at Shiprocket (dry run)\n");
      continue;
    }
    const res = await provider.cancelShipment(id, "Order closed in app");
    const after = await showSr(id);
    console.log(`  -> ${res.success ? "OK" : "FAILED"}: ${res.message}`);
    console.log(`  -> now SR=${after.status} / ${after.shipment} | awb=${after.awb}\n`);
  }

  console.log(`Wallet after: ₹${await wallet()} (reversals can take a while to post; check Passbook)`);
  await mongoose.disconnect();
})().catch((e) => {
  console.error("ERR", e?.response?.data || e.message);
  process.exit(1);
});
