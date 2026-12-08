/**
 * Repair: delivered orders whose rider earning was never recorded.
 *
 * Before the Commission.commissionRate fix, distance-based rider pay above ₹100/km (e.g. ₹40 base
 * pay on a 0.3 km drop) failed validation. The failure rolled back the WHOLE delivery transaction,
 * so for those orders:
 *   - Prepaid: no rider commission, no rider credit, no tip credit, and no seller settlement.
 *   - COD:     no rider commission/credit, no rider cash debt (pendingAdminPayout / cashCollected),
 *              no CashCollection entry, no Pending RIDER_COD seller commissions.
 * The order itself stayed "Delivered", so nothing looked wrong except ₹0 earnings.
 *
 * This script finds orders whose quick-commerce part was delivered by a rider but that have no
 * DELIVERY_BOY commission, and (with --apply) re-runs the normal, idempotent delivery hook
 * (commissionService.recordDeliveryFinancials) for each one. Nothing else is changed.
 *
 * Usage (run against the target DB explicitly; nothing is changed without --apply):
 *   npx tsx src/scripts/migrations/repairMissingRiderEarnings.ts --uri "<mongodb-uri>"                  # report only
 *   npx tsx src/scripts/migrations/repairMissingRiderEarnings.ts --uri "<mongodb-uri>" --apply          # repair
 *   optional: --since 2026-01-01   only orders created on/after this date
 *             --limit 200          at most this many orders per run
 *
 * Review the report with Finance before --apply: COD repairs add the order's cash to the rider's
 * pending payout, which is correct only if that cash has not already been settled by hand.
 */
import mongoose from "mongoose";

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

async function main() {
  const uri = arg("uri");
  if (!uri) {
    console.error('Pass the target database explicitly: --uri "<mongodb-uri>"');
    process.exit(2);
  }
  const apply = process.argv.includes("--apply");
  const since = arg("since") ? new Date(String(arg("since"))) : undefined;
  const limit = Math.max(1, Number(arg("limit")) || 200);

  await mongoose.connect(uri);
  const Order = (await import("../../models/Order")).default;
  const Commission = (await import("../../models/Commission")).default;
  await import("../../models/OrderItem");
  const { isQcItem, resolveQcRiderId } = await import("../../services/sellerSettlementService");
  const { recordDeliveryFinancials } = await import("../../services/commissionService");

  try {
    const candidates = await Order.find({
      orderType: { $ne: "ECOMMERCE" },
      $or: [{ status: "Delivered" }, { deliveryBoyStatus: "Delivered" }],
      ...(since ? { createdAt: { $gte: since } } : {}),
    })
      .select("_id orderNumber status paymentMethod deliveryBoy deliveryBoyStatus fulfillmentGroups deliveryDistanceKm tipAmount items createdAt")
      .populate("items", "productType fulfillmentType status")
      .sort({ createdAt: 1 })
      .lean();

    const withRiderComm = new Set(
      (await Commission.find({ type: "DELIVERY_BOY", order: { $in: candidates.map((o: any) => o._id) } }).distinct("order")).map(String),
    );

    const missing = candidates.filter((o: any) => {
      if (withRiderComm.has(String(o._id))) return false;
      if (!resolveQcRiderId(o)) return false;
      const items: any[] = Array.isArray(o.items) ? o.items : [];
      if (!items.some((i) => isQcItem(i) && String(i.status || "") !== "Cancelled")) return false;
      const isCod = String(o.paymentMethod || "").toUpperCase() === "COD";
      // Prepaid orders not fully delivered are paid only once their QC part is delivered
      if (!isCod && o.status !== "Delivered") {
        const qc = (o.fulfillmentGroups || []).filter((g: any) => g.fulfillmentType === "LOCAL_DELIVERY" && g.status !== "Cancelled");
        return qc.length ? qc.every((g: any) => g.status === "Delivered") : o.deliveryBoyStatus === "Delivered";
      }
      return true;
    }).slice(0, limit);

    console.log(`Orders with a delivered QC part but no rider earning: ${missing.length}${missing.length === limit ? " (limit reached)" : ""}`);
    for (const o of missing as any[]) {
      console.log(
        `  ${o.orderNumber}  ${o.paymentMethod}  status=${o.status}  distanceKm=${o.deliveryDistanceKm ?? "-"}  tip=${o.tipAmount || 0}  rider=${resolveQcRiderId(o)}`,
      );
    }
    if (!apply) {
      console.log("\nReport only. Re-run with --apply to record the missing earnings.");
      return;
    }

    let ok = 0;
    let failed = 0;
    for (const o of missing as any[]) {
      try {
        const res: any = await recordDeliveryFinancials(String(o._id));
        if (res?.success === false) throw new Error(res.message);
        ok++;
        console.log(`  repaired ${o.orderNumber}`);
      } catch (e: any) {
        failed++;
        console.error(`  FAILED ${o.orderNumber}: ${e?.message || e}`);
      }
    }
    console.log(`\nRepaired ${ok}, failed ${failed}.`);
    if (failed) process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
