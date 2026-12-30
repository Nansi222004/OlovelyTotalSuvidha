/**
 * Read-only audit script for Payment.razorpayPaymentId uniqueness readiness.
 * Run before creating the partial unique index in staging/production:
 *   npx tsx src/scripts/auditDuplicatePayments.ts
 */
import mongoose from "mongoose";
import dotenv from "dotenv";
import Payment from "../models/Payment";

dotenv.config();

async function runAudit() {
  const uri = process.env.MONGODB_URI || process.env.MONGO_URI;
  if (!uri) {
    throw new Error("MONGODB_URI or MONGO_URI is required");
  }

  await mongoose.connect(uri);

  const [nullOrMissingCount, emptyStringCount, duplicates] = await Promise.all([
    Payment.countDocuments({
      $or: [{ razorpayPaymentId: { $exists: false } }, { razorpayPaymentId: null }],
    }),
    Payment.countDocuments({ razorpayPaymentId: "" }),
    Payment.aggregate([
      { $match: { razorpayPaymentId: { $type: "string", $gt: "" } } },
      {
        $group: {
          _id: "$razorpayPaymentId",
          count: { $sum: 1 },
          paymentIds: { $push: "$_id" },
          statuses: { $push: "$status" },
        },
      },
      { $match: { count: { $gt: 1 } } },
    ]),
  ]);

  console.log("=== Payment.razorpayPaymentId Read-Only Audit ===");
  console.log(`Missing / null razorpayPaymentId: ${nullOrMissingCount}`);
  console.log(`Empty string razorpayPaymentId:   ${emptyStringCount}`);
  console.log(`Duplicate non-empty IDs found:    ${duplicates.length}`);
  if (duplicates.length > 0) {
    console.log(JSON.stringify(duplicates, null, 2));
  } else {
    console.log("SAFE: Zero duplicate non-empty razorpayPaymentId records.");
  }

  await mongoose.disconnect();
}

runAudit().catch((err) => {
  console.error("Audit failed:", err?.message || err);
  process.exit(1);
});
