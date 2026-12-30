import { Request, Response } from "express";
import { asyncHandler } from "../../../utils/asyncHandler";
import Coupon from "../../../models/Coupon";
import { buildPromotionPayload, getPromotionStats } from "../../../services/promotionValidation";

/** Fields a client may never set on any coupon/offer (ownership, funding, counters). */
const PROTECTED_FIELDS = ["ownerType", "seller", "fundedBy", "isAutomatic", "usageCount", "createdBy", "_id", "createdAt", "updatedAt"];

/**
 * Create a new coupon
 */
export const createCoupon = asyncHandler(
  async (req: Request, res: Response) => {
    // Buy X Get Y: automatic, platform-funded offer (code generated server-side)
    if (req.body?.discountType === "BuyXGetY") {
      const built = await buildPromotionPayload(req.body, { ownerType: "Admin" });
      if (!built.ok) {
        return res.status(400).json({ success: false, message: built.message });
      }
      const offer = await Coupon.create({ ...built.data, createdBy: req.user?.userId });
      return res.status(201).json({
        success: true,
        message: "Buy X Get Y offer created successfully",
        data: offer,
      });
    }

    const {
      code,
      title,
      image,
      description,
      discountType,
      discountValue,
      minimumPurchase,
      maximumDiscount,
      startDate,
      endDate,
      usageLimit,
      usageLimitPerUser,
      applicableTo,
      applicableIds,
      isActive,
    } = req.body;

    if (!code || !discountType || !discountValue || !startDate || !endDate) {
      return res.status(400).json({
        success: false,
        message:
          "Code, discount type, discount value, start date, and end date are required",
      });
    }

    if (!["Percentage", "Fixed"].includes(discountType)) {
      return res.status(400).json({
        success: false,
        message: "Discount type must be Percentage or Fixed",
      });
    }

    if (!Number.isFinite(Number(discountValue)) || Number(discountValue) <= 0) {
      return res.status(400).json({
        success: false,
        message: "Discount value must be greater than 0",
      });
    }

    if (new Date(startDate) > new Date(endDate)) {
      return res.status(400).json({
        success: false,
        message: "Start date must be before or equal to end date",
      });
    }

    if (discountType === "Percentage" && discountValue > 100) {
      return res.status(400).json({
        success: false,
        message: "Percentage discount cannot exceed 100%",
      });
    }

    const coupon = await Coupon.create({
      code: code.toUpperCase(),
      title,
      image,
      description,
      discountType,
      discountValue,
      minimumPurchase,
      maximumDiscount,
      startDate: new Date(startDate),
      endDate: new Date(endDate),
      usageLimit,
      usageLimitPerUser,
      applicableTo: applicableTo || "All",
      applicableIds,
      createdBy: req.user?.userId,
      // Draft coupons are saved inactive; defaults to active when not specified.
      isActive: isActive !== false,
    });

    return res.status(201).json({
      success: true,
      message: "Coupon created successfully",
      data: coupon,
    });
  }
);

/**
 * Get all coupons
 */
export const getCoupons = asyncHandler(async (req: Request, res: Response) => {
  const {
    page = 1,
    limit = 10,
    isActive,
    search,
    sortBy = "createdAt",
    sortOrder = "desc",
  } = req.query;

  const query: any = {};

  if (isActive !== undefined) query.isActive = isActive === "true";
  // ?discountType=BuyXGetY lists offers; ?discountType=codes lists Percentage/Fixed only
  const { discountType, ownerType } = req.query as any;
  if (discountType === "codes") query.discountType = { $in: ["Percentage", "Fixed"] };
  else if (["Percentage", "Fixed", "BuyXGetY"].includes(String(discountType))) query.discountType = discountType;
  if (ownerType === "Seller") query.ownerType = "Seller";
  else if (ownerType === "Admin") query.ownerType = { $ne: "Seller" };
  if (search) {
    const safeSearch = String(search).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    query.$or = [
      { code: { $regex: safeSearch, $options: "i" } },
      { title: { $regex: safeSearch, $options: "i" } },
      { description: { $regex: safeSearch, $options: "i" } },
    ];
  }

  const sort: any = {};
  sort[sortBy as string] = sortOrder === "asc" ? 1 : -1;

  const pageNum = Math.max(1, parseInt(page as string, 10) || 1);
  const limitNum = Math.max(1, parseInt(limit as string, 10) || 10);
  const skip = (pageNum - 1) * limitNum;

  const [coupons, total] = await Promise.all([
    Coupon.find(query)
      .populate("createdBy", "firstName lastName")
      .populate("seller", "storeName sellerName")
      .populate("bogo.buyProductIds bogo.getProductIds", "productName mainImage")
      .populate("bogo.buyCategoryIds bogo.getCategoryIds", "name")
      .sort(sort)
      .skip(skip)
      .limit(limitNum),
    Coupon.countDocuments(query),
  ]);

  // Redemption stats for Buy X Get Y offers on this page (read-only aggregation)
  const bogoIds = coupons.filter((c: any) => c.discountType === "BuyXGetY").map((c: any) => c._id);
  const stats = await getPromotionStats(bogoIds);
  const data = coupons.map((c: any) => {
    const obj = c.toObject();
    if (c.discountType === "BuyXGetY") obj.stats = stats.get(String(c._id)) || { orders: 0, discount: 0, freeUnits: 0 };
    return obj;
  });

  return res.status(200).json({
    success: true,
    message: "Coupons fetched successfully",
    data,
    pagination: {
      page: pageNum,
      limit: limitNum,
      total,
      pages: Math.ceil(total / parseInt(limit as string)),
    },
  });
});

/**
 * Get coupon by ID
 */
export const getCouponById = asyncHandler(
  async (req: Request, res: Response) => {
    const { id } = req.params;

    const coupon = await Coupon.findById(id).populate(
      "createdBy",
      "firstName lastName"
    );

    if (!coupon) {
      return res.status(404).json({
        success: false,
        message: "Coupon not found",
      });
    }

    return res.status(200).json({
      success: true,
      message: "Coupon fetched successfully",
      data: coupon,
    });
  }
);

/**
 * Update coupon
 */
export const updateCoupon = asyncHandler(
  async (req: Request, res: Response) => {
    const { id } = req.params;
    const updateData = { ...(req.body || {}) };
    for (const f of PROTECTED_FIELDS) delete updateData[f];

    const current = await Coupon.findById(id);
    if (!current) {
      return res.status(404).json({ success: false, message: "Coupon not found" });
    }
    const wantsBogo = updateData.discountType === "BuyXGetY";
    if (current.discountType === "BuyXGetY" || wantsBogo) {
      if (current.discountType !== "BuyXGetY" || (updateData.discountType && !wantsBogo)) {
        return res.status(400).json({
          success: false,
          message: "A coupon code cannot be converted to a Buy X Get Y offer (or back). Create a new one instead.",
        });
      }
      if (current.ownerType === "Seller") {
        // Seller-funded offers stay the seller's: admin may only switch them on/off.
        const keys = Object.keys(updateData).filter((k) => k !== "isActive");
        if (keys.length > 0 || typeof updateData.isActive !== "boolean") {
          return res.status(400).json({
            success: false,
            message: "Seller offers can only be activated or deactivated by admin",
          });
        }
        current.isActive = updateData.isActive;
      } else {
        const built = await buildPromotionPayload(updateData, { ownerType: "Admin" }, current);
        if (!built.ok) {
          return res.status(400).json({ success: false, message: built.message });
        }
        current.set(built.data!);
      }
      await current.save();
      await current.populate("createdBy", "firstName lastName");
      return res.status(200).json({
        success: true,
        message: "Offer updated successfully",
        data: current,
      });
    }
    delete updateData.bogo;
    delete updateData.priority;

    // Convert code to uppercase if provided
    if (updateData.code) {
      updateData.code = updateData.code.toUpperCase();
    }

    // Convert dates if provided
    if (updateData.startDate) {
      updateData.startDate = new Date(updateData.startDate);
    }
    if (updateData.endDate) {
      updateData.endDate = new Date(updateData.endDate);
    }

    if (updateData.discountValue !== undefined) {
      const dv = Number(updateData.discountValue);
      if (!Number.isFinite(dv) || dv <= 0) {
        return res.status(400).json({
          success: false,
          message: "Discount value must be greater than 0",
        });
      }
      if ((updateData.discountType || current.discountType) === "Percentage" && dv > 100) {
        return res.status(400).json({
          success: false,
          message: "Percentage discount cannot exceed 100%",
        });
      }
    }
    const effectiveStart = updateData.startDate ? new Date(updateData.startDate) : current.startDate;
    const effectiveEnd = updateData.endDate ? new Date(updateData.endDate) : current.endDate;
    if (effectiveStart && effectiveEnd && effectiveStart > effectiveEnd) {
      return res.status(400).json({
        success: false,
        message: "Start date must be before or equal to end date",
      });
    }

    const coupon = await Coupon.findByIdAndUpdate(id, updateData, {
      new: true,
      runValidators: true,
    }).populate("createdBy", "firstName lastName");

    if (!coupon) {
      return res.status(404).json({
        success: false,
        message: "Coupon not found",
      });
    }

    return res.status(200).json({
      success: true,
      message: "Coupon updated successfully",
      data: coupon,
    });
  }
);

/**
 * Delete coupon
 */
export const deleteCoupon = asyncHandler(
  async (req: Request, res: Response) => {
    const { id } = req.params;

    const coupon = await Coupon.findByIdAndDelete(id);

    if (!coupon) {
      return res.status(404).json({
        success: false,
        message: "Coupon not found",
      });
    }

    return res.status(200).json({
      success: true,
      message: "Coupon deleted successfully",
    });
  }
);

/**
 * Validate coupon
 */
export const validateCoupon = asyncHandler(
  async (req: Request, res: Response) => {
    const { code, amount, userId: _userId } = req.body;

    if (!code || !amount) {
      return res.status(400).json({
        success: false,
        message: "Coupon code and amount are required",
      });
    }

    const coupon = await Coupon.findOne({ code: code.toUpperCase(), discountType: { $ne: "BuyXGetY" } });

    if (!coupon) {
      return res.status(404).json({
        success: false,
        message: "Invalid coupon code",
      });
    }

    // Check if coupon is active
    if (!coupon.isActive) {
      return res.status(400).json({
        success: false,
        message: "Coupon is not active",
      });
    }

    // Check date validity
    const now = new Date();
    if (now < coupon.startDate || now > coupon.endDate) {
      return res.status(400).json({
        success: false,
        message: "Coupon is not valid at this time",
      });
    }

    // Check usage limit
    if (coupon.usageLimit && coupon.usageCount >= coupon.usageLimit) {
      return res.status(400).json({
        success: false,
        message: "Coupon usage limit exceeded",
      });
    }

    // Check minimum purchase
    if (coupon.minimumPurchase && amount < coupon.minimumPurchase) {
      return res.status(400).json({
        success: false,
        message: `Minimum purchase of ₹${coupon.minimumPurchase} required`,
      });
    }

    // Calculate discount
    let discount = 0;
    if (coupon.discountType === "Percentage") {
      discount = (amount * coupon.discountValue) / 100;
      if (coupon.maximumDiscount && discount > coupon.maximumDiscount) {
        discount = coupon.maximumDiscount;
      }
    } else {
      discount = Math.min(coupon.discountValue, amount);
    }

    return res.status(200).json({
      success: true,
      message: "Coupon is valid",
      data: {
        coupon: coupon.toObject(),
        discount,
        finalAmount: Math.max(0, amount - discount),
      },
    });
  }
);
