import mongoose, { Document, Schema } from "mongoose";

export interface ICoupon extends Document {
  code: string;
  title?: string;
  image?: string;
  description?: string;

  // Discount Type
  discountType: "Percentage" | "Fixed" | "BuyXGetY";
  discountValue: number; // BuyXGetY: mirrors bogo.freeDiscountPercent

  /**
   * Buy X Get Y configuration (only for discountType "BuyXGetY").
   * Applied automatically at cart/checkout; no code entry needed.
   * Empty buy lists = every product (in the owner's scope) qualifies as a buy item.
   * Empty get lists = the free item comes from the same pool as the buy items.
   */
  bogo?: {
    buyQuantity: number;
    getQuantity: number;
    freeWeightGrams?: number; // >= 50 when offering free weight (50g+)
    freeDiscountPercent: number; // 1-100, default 100 (fully free)
    buyProductIds: mongoose.Types.ObjectId[];
    buyCategoryIds: mongoose.Types.ObjectId[];
    getProductIds: mongoose.Types.ObjectId[];
    getCategoryIds: mongoose.Types.ObjectId[];
    sameProductOnly: boolean;
  };
  /** BuyXGetY offers apply without a code. */
  isAutomatic?: boolean;
  /** Lower number = evaluated first when several automatic offers compete for the same units. */
  priority?: number;
  /** Who created it. Seller offers only ever apply to that seller's own products. */
  ownerType?: "Admin" | "Seller";
  seller?: mongoose.Types.ObjectId;
  /** Who absorbs the discount: PLATFORM (admin offers) or SELLER (seller offers). */
  fundedBy?: "PLATFORM" | "SELLER";

  // Limits
  minimumPurchase?: number;
  maximumDiscount?: number;

  // Validity
  startDate: Date;
  endDate: Date;
  isActive: boolean;

  // Usage Limits
  usageLimit?: number; // Total usage limit
  usageCount: number; // Current usage count
  usageLimitPerUser?: number; // Per user limit

  // Applicability
  applicableTo: "All" | "Category" | "Product" | "Seller";
  applicableIds?: mongoose.Types.ObjectId[]; // Category/Product/Seller IDs

  // Created By
  createdBy: mongoose.Types.ObjectId;

  createdAt: Date;
  updatedAt: Date;
}

const CouponSchema = new Schema<ICoupon>(
  {
    code: {
      type: String,
      required: [true, "Coupon code is required"],
      unique: true,
      trim: true,
      uppercase: true,
    },
    title: {
      type: String,
      trim: true,
    },
    image: {
      type: String,
      trim: true,
    },
    description: {
      type: String,
      trim: true,
    },

    // Discount Type
    discountType: {
      type: String,
      enum: ["Percentage", "Fixed", "BuyXGetY"],
      required: [true, "Discount type is required"],
    },
    discountValue: {
      type: Number,
      required: [true, "Discount value is required"],
      min: [0, "Discount value cannot be negative"],
    },

    bogo: {
      buyQuantity: { type: Number, min: [1, "Buy quantity must be at least 1"] },
      getQuantity: { type: Number, min: [1, "Get quantity must be at least 1"] },
      freeWeightGrams: { type: Number, min: [50, "Free weight must be at least 50g"] },
      freeDiscountPercent: {
        type: Number,
        min: [1, "Free item discount must be at least 1%"],
        max: [100, "Free item discount cannot exceed 100%"],
        default: 100,
      },
      buyProductIds: [{ type: Schema.Types.ObjectId, ref: "Product" }],
      buyCategoryIds: [{ type: Schema.Types.ObjectId, ref: "Category" }],
      getProductIds: [{ type: Schema.Types.ObjectId, ref: "Product" }],
      getCategoryIds: [{ type: Schema.Types.ObjectId, ref: "Category" }],
      sameProductOnly: { type: Boolean, default: false },
    },
    isAutomatic: { type: Boolean, default: false },
    priority: { type: Number, default: 100 },
    ownerType: { type: String, enum: ["Admin", "Seller"], default: "Admin" },
    seller: { type: Schema.Types.ObjectId, ref: "Seller" },
    fundedBy: { type: String, enum: ["PLATFORM", "SELLER"], default: "PLATFORM" },

    // Limits
    minimumPurchase: {
      type: Number,
      min: [0, "Minimum purchase cannot be negative"],
    },
    maximumDiscount: {
      type: Number,
      min: [0, "Maximum discount cannot be negative"],
    },

    // Validity
    startDate: {
      type: Date,
      required: [true, "Start date is required"],
    },
    endDate: {
      type: Date,
      required: [true, "End date is required"],
    },
    isActive: {
      type: Boolean,
      default: true,
    },

    // Usage Limits
    usageLimit: {
      type: Number,
      min: [0, "Usage limit cannot be negative"],
    },
    usageCount: {
      type: Number,
      default: 0,
      min: [0, "Usage count cannot be negative"],
    },
    usageLimitPerUser: {
      type: Number,
      min: [0, "Usage limit per user cannot be negative"],
    },

    // Applicability
    applicableTo: {
      type: String,
      enum: ["All", "Category", "Product", "Seller"],
      default: "All",
    },
    applicableIds: [
      {
        type: Schema.Types.ObjectId,
      },
    ],

    // Created By (an Admin id, or the Seller id for seller-created offers)
    createdBy: {
      type: Schema.Types.ObjectId,
      ref: "Admin",
      required: [true, "Created by is required"],
    },
  },
  {
    timestamps: true,
  }
);

CouponSchema.pre("validate", function (next) {
  const doc = this as any;
  if (doc.discountType === "BuyXGetY") {
    const b = doc.bogo || {};
    if (!b.buyQuantity || !b.getQuantity) {
      return next(new Error("Buy quantity and Get quantity are required for Buy X Get Y offers"));
    }
    doc.isAutomatic = true;
    doc.discountValue = Number(b.freeDiscountPercent) || 100;
    if (doc.ownerType === "Seller") {
      if (!doc.seller) return next(new Error("Seller offers must reference the seller"));
      doc.fundedBy = "SELLER";
    } else {
      doc.fundedBy = "PLATFORM";
    }
  }
  next();
});

// Indexes for faster queries
CouponSchema.index({ isActive: 1, startDate: 1, endDate: 1 });
// Automatic offer lookup at cart/checkout time
CouponSchema.index({ discountType: 1, isActive: 1, startDate: 1, endDate: 1 });
CouponSchema.index({ seller: 1, discountType: 1 });

const Coupon = (mongoose.models.Coupon as mongoose.Model<ICoupon>) || mongoose.model<ICoupon>("Coupon", CouponSchema);

export default Coupon;
