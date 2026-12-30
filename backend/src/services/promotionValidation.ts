/**
 * Validation for Buy X Get Y offers created by admins (platform-funded) and sellers
 * (seller-funded, own products only). Builds a clean Coupon payload from the request body:
 * only whitelisted fields are copied, so owner/funding/usage counters can never be set by a client.
 */
import crypto from "crypto";
import mongoose from "mongoose";
import Coupon from "../models/Coupon";
import Product from "../models/Product";
import Category from "../models/Category";
import Order from "../models/Order";

export type PromotionScope = { ownerType: "Admin" } | { ownerType: "Seller"; sellerId: string };

const MAX_QTY = 100;

const intIn = (v: any, min: number, max: number): number | null => {
  const n = Number(v);
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
};
const optNonNeg = (v: any): number | undefined | null => {
  if (v === undefined || v === null || v === "") return undefined;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
};
const optNonNegInt = (v: any): number | undefined | null => {
  const n = optNonNeg(v);
  if (n === undefined || n === null) return n;
  return Number.isInteger(n) ? n : null;
};
const idList = (v: any): string[] | null => {
  if (v === undefined || v === null || v === "") return [];
  if (!Array.isArray(v)) return null;
  const out = [...new Set(v.map((x: any) => String(x?._id ?? x?.id ?? x).trim()).filter(Boolean))];
  return out.every((x) => mongoose.Types.ObjectId.isValid(x)) ? out : null;
};

const generateCode = async (): Promise<string> => {
  for (let i = 0; i < 5; i++) {
    const code = `BOGO-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
    if (!(await Coupon.exists({ code }))) return code;
  }
  throw new Error("Could not generate a unique offer code");
};

export interface PromotionPayloadResult {
  ok: boolean;
  message?: string;
  data?: Record<string, any>;
}

/**
 * Validates a create/update body. `existing` is the stored offer on update (fields not sent
 * keep their stored value).
 */
export const buildPromotionPayload = async (
  body: any,
  scope: PromotionScope,
  existing?: any,
): Promise<PromotionPayloadResult> => {
  const fail = (message: string): PromotionPayloadResult => ({ ok: false, message });
  const src = { ...(existing ? (existing.toObject ? existing.toObject() : existing) : {}), ...body };
  const bogoIn = { ...(existing?.bogo ? (existing.bogo.toObject ? existing.bogo.toObject() : existing.bogo) : {}), ...(body?.bogo || {}) };
  // Accept flat fields too (simple forms)
  for (const k of ["buyQuantity", "getQuantity", "freeWeightGrams", "freeDiscountPercent", "buyProductIds", "getProductIds", "buyCategoryIds", "getCategoryIds", "sameProductOnly"]) {
    if (body?.[k] !== undefined) bogoIn[k] = body[k];
  }

  const title = String(src.title || "").trim();
  if (!title) return fail("Offer title is required");
  if (title.length > 120) return fail("Offer title must be at most 120 characters");

  const buyQuantity = intIn(bogoIn.buyQuantity, 1, MAX_QTY);
  if (buyQuantity === null) return fail(`Buy quantity must be a whole number from 1 to ${MAX_QTY}`);

  const rawWeight = bogoIn.freeWeightGrams;
  const hasFreeWeight = rawWeight !== undefined && rawWeight !== null && rawWeight !== "" && Number(rawWeight) > 0;
  let freeWeightGrams: number | undefined;
  if (hasFreeWeight) {
    const w = intIn(rawWeight, 50, 100000);
    if (w === null) return fail("Free weight must be a whole number from 50g to 100000g (100kg)");
    freeWeightGrams = w;
  }

  const getQuantity = hasFreeWeight ? (intIn(bogoIn.getQuantity, 1, MAX_QTY) ?? 1) : intIn(bogoIn.getQuantity, 1, MAX_QTY);
  if (getQuantity === null) return fail(`Get quantity must be a whole number from 1 to ${MAX_QTY}`);
  const freeDiscountPercent =
    bogoIn.freeDiscountPercent === undefined || bogoIn.freeDiscountPercent === "" ? 100 : intIn(bogoIn.freeDiscountPercent, 1, 100);
  if (freeDiscountPercent === null) return fail("Free item discount must be a whole number from 1 to 100 (%)");

  const buyProductIds = idList(bogoIn.buyProductIds);
  const getProductIds = idList(bogoIn.getProductIds);
  const buyCategoryIds = idList(bogoIn.buyCategoryIds);
  const getCategoryIds = idList(bogoIn.getCategoryIds);
  if (!buyProductIds || !getProductIds || !buyCategoryIds || !getCategoryIds) return fail("Invalid product or category selection");
  const sameProductOnly = bogoIn.sameProductOnly === true || bogoIn.sameProductOnly === "true";

  // Products must exist (and, for sellers, belong to the seller)
  const allProductIds = [...new Set([...buyProductIds, ...getProductIds])];
  if (allProductIds.length > 0) {
    const products = await Product.find({ _id: { $in: allProductIds } }).select("seller").lean();
    if (products.length !== allProductIds.length) return fail("One or more selected products do not exist");
    if (scope.ownerType === "Seller" && products.some((p: any) => String(p.seller) !== String(scope.sellerId))) {
      return fail("You can only create offers on your own products");
    }
  }
  const allCategoryIds = [...new Set([...buyCategoryIds, ...getCategoryIds])];
  if (allCategoryIds.length > 0) {
    const count = await Category.countDocuments({ _id: { $in: allCategoryIds } });
    if (count !== allCategoryIds.length) return fail("One or more selected categories do not exist");
  }

  const startDate = new Date(src.startDate);
  const endDate = new Date(src.endDate);
  if (!src.startDate || Number.isNaN(startDate.getTime())) return fail("A valid start date is required");
  if (!src.endDate || Number.isNaN(endDate.getTime())) return fail("A valid end date is required");
  if (endDate < startDate) return fail("End date must be on or after the start date");

  const minimumPurchase = optNonNeg(src.minimumPurchase);
  const maximumDiscount = optNonNeg(src.maximumDiscount);
  const usageLimit = optNonNegInt(src.usageLimit);
  const usageLimitPerUser = optNonNegInt(src.usageLimitPerUser);
  if (minimumPurchase === null) return fail("Minimum purchase must be 0 or more");
  if (maximumDiscount === null) return fail("Maximum discount must be 0 or more");
  if (usageLimit === null) return fail("Usage limit must be a whole number, 0 or more");
  if (usageLimitPerUser === null) return fail("Per-customer limit must be a whole number, 0 or more");
  const priority = src.priority === undefined || src.priority === "" ? 100 : intIn(src.priority, 0, 10000);
  if (priority === null) return fail("Priority must be a whole number from 0 to 10000");

  const data: Record<string, any> = {
    title,
    description: typeof src.description === "string" ? src.description.trim().slice(0, 500) : undefined,
    image: typeof src.image === "string" ? src.image.trim() : undefined,
    discountType: "BuyXGetY",
    discountValue: freeDiscountPercent,
    bogo: {
      buyQuantity,
      getQuantity,
      ...(freeWeightGrams !== undefined ? { freeWeightGrams } : {}),
      freeDiscountPercent,
      buyProductIds,
      getProductIds,
      buyCategoryIds,
      getCategoryIds,
      sameProductOnly,
    },
    isAutomatic: true,
    priority,
    minimumPurchase,
    maximumDiscount,
    usageLimit,
    usageLimitPerUser,
    startDate,
    endDate,
    isActive: src.isActive === undefined ? true : src.isActive === true || src.isActive === "true",
    applicableTo: "All",
    applicableIds: [],
  };
  if (!existing) {
    data.code = await generateCode();
    data.ownerType = scope.ownerType;
    data.fundedBy = scope.ownerType === "Seller" ? "SELLER" : "PLATFORM";
    if (scope.ownerType === "Seller") data.seller = new mongoose.Types.ObjectId(scope.sellerId);
  }
  return { ok: true, data };
};

/** Redemption stats per offer (orders that were not cancelled, rejected or failed). */
export const getPromotionStats = async (promotionIds: any[]) => {
  const ids = promotionIds.filter((x) => mongoose.Types.ObjectId.isValid(String(x))).map((x) => new mongoose.Types.ObjectId(String(x)));
  if (ids.length === 0) return new Map<string, { orders: number; discount: number; freeUnits: number }>();
  const rows = await Order.aggregate([
    {
      $match: {
        "appliedPromotions.promotionId": { $in: ids },
        status: { $nin: ["Cancelled", "Rejected"] },
        paymentStatus: { $ne: "Failed" },
      },
    },
    { $unwind: "$appliedPromotions" },
    { $match: { "appliedPromotions.promotionId": { $in: ids } } },
    {
      $group: {
        _id: "$appliedPromotions.promotionId",
        orders: { $sum: 1 },
        discount: { $sum: { $ifNull: ["$appliedPromotions.discount", 0] } },
        freeUnits: { $sum: { $ifNull: ["$appliedPromotions.freeUnits", 0] } },
      },
    },
  ]);
  return new Map(
    rows.map((r: any) => [String(r._id), { orders: r.orders || 0, discount: Math.round((r.discount || 0) * 100) / 100, freeUnits: r.freeUnits || 0 }]),
  );
};
