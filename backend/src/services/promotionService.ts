/**
 * Buy X Get Y (BOGO) promotions: database side.
 *
 * Offers are Coupon documents with discountType "BuyXGetY" (one coupon engine, not a parallel
 * system). They apply automatically: no code entry. The pure maths lives in bogoEngine.ts; this
 * file loads eligible offers, snapshots them onto orders, and reserves/releases usage atomically.
 */
import mongoose from "mongoose";
import Coupon from "../models/Coupon";
import Order from "../models/Order";
import {
  BogoLine,
  BogoPromotion,
  BogoResult,
  bogoLabel,
  computeBogo,
  round2,
} from "./bogoEngine";

export const BOGO_TYPE = "BuyXGetY";

const ids = (arr: any[] | undefined): string[] => (Array.isArray(arr) ? arr.map((x) => String(x?._id ?? x)) : []);

/**
 * Offers live right now. Same date leniency as code coupons: valid through the whole end day.
 * Offers whose global usage limit is already exhausted are skipped.
 */
export const loadActivePromotionDocs = async (now: Date = new Date()): Promise<any[]> => {
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);
  const docs = await Coupon.find({
    discountType: BOGO_TYPE,
    isActive: true,
    startDate: { $lte: now },
    endDate: { $gte: startOfToday },
  }).lean();
  return docs.filter((d: any) => !(Number(d.usageLimit) > 0 && Number(d.usageCount || 0) >= Number(d.usageLimit)));
};

/**
 * Drops offers this customer has already used `usageLimitPerUser` times
 * (orders that were not cancelled, rejected or failed count as a use).
 */
export const filterByPerUserLimit = async (docs: any[], customerId?: string | null): Promise<any[]> => {
  const limited = docs.filter((d) => Number(d.usageLimitPerUser) > 0);
  if (!customerId || limited.length === 0 || !mongoose.Types.ObjectId.isValid(String(customerId))) return docs;
  const promoIds = limited.map((d) => new mongoose.Types.ObjectId(String(d._id)));
  const counts = await Order.aggregate([
    {
      $match: {
        customer: new mongoose.Types.ObjectId(String(customerId)),
        "appliedPromotions.promotionId": { $in: promoIds },
        status: { $nin: ["Cancelled", "Rejected"] },
        paymentStatus: { $ne: "Failed" },
      },
    },
    { $unwind: "$appliedPromotions" },
    { $match: { "appliedPromotions.promotionId": { $in: promoIds } } },
    { $group: { _id: "$appliedPromotions.promotionId", used: { $sum: 1 } } },
  ]);
  const used = new Map(counts.map((c: any) => [String(c._id), Number(c.used) || 0]));
  return docs.filter((d) => !(Number(d.usageLimitPerUser) > 0 && (used.get(String(d._id)) || 0) >= Number(d.usageLimitPerUser)));
};

/** Coupon document → engine input. */
export const toEnginePromotion = (doc: any): BogoPromotion => ({
  id: String(doc._id),
  code: doc.code,
  title: doc.title,
  priority: Number.isFinite(Number(doc.priority)) ? Number(doc.priority) : 100,
  createdAt: doc.createdAt,
  ownerType: doc.ownerType === "Seller" ? "Seller" : "Admin",
  sellerId: doc.seller ? String(doc.seller?._id ?? doc.seller) : null,
  fundedBy: doc.ownerType === "Seller" ? "SELLER" : "PLATFORM",
  minimumPurchase: Number(doc.minimumPurchase) || 0,
  maximumDiscount: Number(doc.maximumDiscount) || 0,
  bogo: {
    buyQuantity: Number(doc.bogo?.buyQuantity) || 0,
    getQuantity: Number(doc.bogo?.getQuantity) || 0,
    freeWeightGrams: Number(doc.bogo?.freeWeightGrams) >= 50 ? Number(doc.bogo.freeWeightGrams) : undefined,
    freeDiscountPercent: Number(doc.bogo?.freeDiscountPercent) || 100,
    buyProductIds: ids(doc.bogo?.buyProductIds),
    buyCategoryIds: ids(doc.bogo?.buyCategoryIds),
    getProductIds: ids(doc.bogo?.getProductIds),
    getCategoryIds: ids(doc.bogo?.getCategoryIds),
    sameProductOnly: Boolean(doc.bogo?.sameProductOnly),
  },
});

/** Order snapshot → engine input (refunds use the offer exactly as it was at checkout). */
export const promotionsFromSnapshot = (applied: any[] | undefined): BogoPromotion[] =>
  (applied || []).map((a: any) => ({
    id: String(a.promotionId),
    code: a.code,
    title: a.title,
    priority: Number.isFinite(Number(a.priority)) ? Number(a.priority) : 100,
    createdAt: a.promotionCreatedAt,
    ownerType: a.ownerType === "Seller" ? "Seller" : "Admin",
    sellerId: a.seller ? String(a.seller) : null,
    fundedBy: a.fundedBy === "SELLER" ? "SELLER" : "PLATFORM",
    minimumPurchase: Number(a.minimumPurchase) || 0,
    maximumDiscount: Number(a.maximumDiscount) || 0,
    bogo: {
      buyQuantity: Number(a.buyQuantity) || 0,
      getQuantity: Number(a.getQuantity) || 0,
      freeWeightGrams: Number(a.freeWeightGrams) >= 50 ? Number(a.freeWeightGrams) : undefined,
      freeDiscountPercent: Number(a.freeDiscountPercent) || 100,
      buyProductIds: ids(a.buyProductIds),
      buyCategoryIds: ids(a.buyCategoryIds),
      getProductIds: ids(a.getProductIds),
      getCategoryIds: ids(a.getCategoryIds),
      sameProductOnly: Boolean(a.sameProductOnly),
    },
  }));

/** Loads eligible offers for a customer and evaluates them against server-priced lines. */
export const evaluatePromotionsForLines = async (
  lines: BogoLine[],
  customerId?: string | null,
): Promise<{ docs: any[]; result: BogoResult }> => {
  if (!lines.length) {
    return { docs: [], result: computeBogo([], []) };
  }
  const active = await loadActivePromotionDocs();
  const docs = await filterByPerUserLimit(active, customerId);
  const result = computeBogo(docs.map(toEnginePromotion), lines);
  return { docs, result };
};

/** Immutable snapshot of each offer that actually applied (config + outcome). */
export const buildAppliedPromotionSnapshots = (docs: any[], result: BogoResult) => {
  const byId = new Map(docs.map((d) => [String(d._id), d]));
  return result.applications
    .filter((a) => a.discount > 0 || a.freeUnits.length > 0 || (a.freeWeightGrams || 0) >= 50)
    .map((a) => {
      const d = byId.get(a.promotionId) || {};
      const p = toEnginePromotion({ ...d, _id: a.promotionId });
      return {
        promotionId: new mongoose.Types.ObjectId(a.promotionId),
        code: d.code,
        title: d.title,
        label: bogoLabel(p.bogo.buyQuantity, p.bogo.getQuantity, p.bogo.freeDiscountPercent, p.bogo.freeWeightGrams),
        ownerType: p.ownerType,
        seller: p.sellerId ? new mongoose.Types.ObjectId(p.sellerId) : undefined,
        fundedBy: p.fundedBy,
        priority: p.priority,
        promotionCreatedAt: d.createdAt,
        minimumPurchase: p.minimumPurchase || undefined,
        maximumDiscount: p.maximumDiscount || undefined,
        buyQuantity: p.bogo.buyQuantity,
        getQuantity: p.bogo.getQuantity,
        freeWeightGrams: p.bogo.freeWeightGrams,
        freeDiscountPercent: p.bogo.freeDiscountPercent,
        buyProductIds: p.bogo.buyProductIds || [],
        buyCategoryIds: p.bogo.buyCategoryIds || [],
        getProductIds: p.bogo.getProductIds || [],
        getCategoryIds: p.bogo.getCategoryIds || [],
        sameProductOnly: Boolean(p.bogo.sameProductOnly),
        cycles: a.cycles,
        freeUnits: a.freeUnits.reduce((s, u) => s + u.quantity, 0),
        totalFreeWeightGrams: a.freeWeightGrams || 0,
        discount: round2(a.discount),
      };
    });
};

/**
 * Atomically takes one use of every applied offer. Concurrency-safe: the usage-limit check and
 * the increment happen in one findOneAndUpdate, so two checkouts can never both take the last use.
 * On any failure the uses already taken are given back and the failing offer is reported.
 */
export const reservePromotionUsage = async (
  applied: { promotionId: any; title?: string; label?: string }[],
): Promise<{ ok: true } | { ok: false; failed: { promotionId: string; title?: string; label?: string } }> => {
  const taken: string[] = [];
  for (const a of applied) {
    const updated = await Coupon.findOneAndUpdate(
      {
        _id: a.promotionId,
        discountType: BOGO_TYPE,
        isActive: true,
        $or: [
          { usageLimit: { $exists: false } },
          { usageLimit: null },
          { usageLimit: { $lte: 0 } },
          { $expr: { $lt: [{ $ifNull: ["$usageCount", 0] }, "$usageLimit"] } },
        ],
      },
      { $inc: { usageCount: 1 } },
      { new: true, projection: { _id: 1 } },
    );
    if (!updated) {
      await givebackUsage(taken);
      return { ok: false, failed: { promotionId: String(a.promotionId), title: a.title, label: a.label } };
    }
    taken.push(String(a.promotionId));
  }
  return { ok: true };
};

const givebackUsage = async (promotionIds: string[]) => {
  for (const id of promotionIds) {
    await Coupon.updateOne({ _id: id, usageCount: { $gt: 0 } }, { $inc: { usageCount: -1 } });
  }
};

/** Gives back uses reserved for an order that never got persisted (checkout failure path). */
export const releaseUnpersistedReservation = async (applied: { promotionId: any }[]) =>
  givebackUsage(applied.map((a) => String(a.promotionId)));

/**
 * Gives back the uses of a fully cancelled / payment-failed order. Idempotent: the
 * promotionUsageReleased flag is claimed atomically first, so repeated calls (webhook retries,
 * several cancel paths) release at most once.
 */
export const releasePromotionUsage = async (order: any): Promise<boolean> => {
  if (!order?._id || !order.promotionUsageReserved || order.promotionUsageReleased) return false;
  const applied = Array.isArray(order.appliedPromotions) ? order.appliedPromotions : [];
  if (applied.length === 0) return false;
  const claim = await Order.updateOne(
    { _id: order._id, promotionUsageReserved: true, promotionUsageReleased: { $ne: true } },
    { $set: { promotionUsageReleased: true } },
  );
  if (claim.modifiedCount !== 1) return false;
  order.promotionUsageReleased = true;
  await givebackUsage(applied.map((a: any) => String(a.promotionId)));
  return true;
};

/** Best-effort wrapper for cancel/failure paths: never throws into the caller's flow. */
export const releasePromotionUsageSafely = async (order: any, context: string) => {
  try {
    await releasePromotionUsage(order);
  } catch (e) {
    console.error(`[BOGO] Usage release failed (${context}) for order ${order?._id}:`, e);
  }
};

/** Public badge data: what offers are live, for product cards / detail pages. */
export const listPublicActivePromotions = async () => {
  const docs = await loadActivePromotionDocs();
  return docs.map((d: any) => {
    const p = toEnginePromotion(d);
    return {
      id: p.id,
      title: d.title,
      description: d.description,
      label: bogoLabel(p.bogo.buyQuantity, p.bogo.getQuantity, p.bogo.freeDiscountPercent, p.bogo.freeWeightGrams),
      ownerType: p.ownerType,
      sellerId: p.sellerId,
      buyQuantity: p.bogo.buyQuantity,
      getQuantity: p.bogo.getQuantity,
      freeWeightGrams: p.bogo.freeWeightGrams,
      freeDiscountPercent: p.bogo.freeDiscountPercent,
      buyProductIds: p.bogo.buyProductIds,
      buyCategoryIds: p.bogo.buyCategoryIds,
      getProductIds: p.bogo.getProductIds,
      getCategoryIds: p.bogo.getCategoryIds,
      sameProductOnly: p.bogo.sameProductOnly,
      minimumPurchase: p.minimumPurchase || 0,
      endDate: d.endDate,
    };
  });
};
