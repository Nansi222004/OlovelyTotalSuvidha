import mongoose, { Document, Schema } from "mongoose";

export interface IOrderItem extends Document {
  order: mongoose.Types.ObjectId;
  product: mongoose.Types.ObjectId;
  seller: mongoose.Types.ObjectId;

  // Product Details (snapshot at time of order)
  productName: string;
  productImage?: string;
  sku?: string;
  /** Immutable HSN snapshot captured at checkout. */
  hsnCode?: string;

  // Pricing
  unitPrice: number;
  quantity: number;
  total: number;

  // Immutable commerce / tax invoice snapshots captured at checkout
  productType: "QUICK_COMMERCE" | "ECOMMERCE";
  fulfillmentType: "LOCAL_DELIVERY" | "COURIER_SHIPPING";
  ownerType: "PLATFORM" | "VENDOR";
  billingEntityName: string;
  billingEntityGstin?: string;
  taxRate: number;
  /** GST included in `total`; it is informational and must not be added again. */
  taxAmount: number;

  // Variation
  variation?: string;
  variantTitle?: string;
  /** ObjectId of the specific variation purchased — used for variation-level stock restoration. */
  variationId?: mongoose.Types.ObjectId;

  // Wholesale Snapshot (immutable at order creation time)
  isWholesale: boolean;
  /** Wholesale unit price at time of order. Null for retail orders. */
  wholesalePrice?: number;
  /** MOQ at time of order — snapshot for audit trail. */
  wholesaleMinimumQuantity?: number;

  // Status
  status: "Pending" | "Shipped" | "Delivered" | "Cancelled" | "Returned";
  // Per-seller acceptance tracking (independent of main order status)
  sellerStatus: "Pending" | "Accepted" | "Rejected";
  /** Set once the cancellation of this item has been settled (stock, commission, money). */
  cancellationSettledAt?: Date;
  subtotal: number;
  orderId?: string;
  commissionRate: number;
  commissionAmount: number;

  // Return Policy Snapshot
  isReturnable: boolean;
  returnWindowDays: number;
  returnDeadline?: Date;

  /**
   * Buy X Get Y snapshot (checkout time). `total` stays the gross line value; the free-unit
   * discount on this line is `promoDiscount`, split by who funds it. Seller-funded discount
   * reduces the seller's commission base and payout (see sellerBasisItem in financeMath).
   */
  promotion?: {
    promotionIds: string[];
    freeQuantity: number;
    freeWeightGrams?: number;
    promoDiscount: number;
    platformFundedDiscount: number;
    sellerFundedDiscount: number;
    /** Category snapshot so the offer can be re-evaluated on returns/cancellations. */
    categoryId?: string;
    subcategoryId?: string;
  };

  createdAt: Date;
  updatedAt: Date;
}

const OrderItemSchema = new Schema<IOrderItem>(
  {
    order: {
      type: Schema.Types.ObjectId,
      ref: "Order",
      required: [true, "Order is required"],
    },
    product: {
      type: Schema.Types.ObjectId,
      ref: "Product",
      required: [true, "Product is required"],
    },
    seller: {
      type: Schema.Types.ObjectId,
      ref: "Seller",
      required: [true, "Seller is required"],
    },

    // Product Details (snapshot)
    productName: {
      type: String,
      required: [true, "Product name is required"],
      trim: true,
    },
    productImage: {
      type: String,
      trim: true,
    },
    sku: {
      type: String,
      trim: true,
    },
    hsnCode: {
      type: String,
      trim: true,
    },

    // Pricing
    unitPrice: {
      type: Number,
      required: [true, "Unit price is required"],
      min: [0, "Unit price cannot be negative"],
    },
    quantity: {
      type: Number,
      required: [true, "Quantity is required"],
      min: [1, "Quantity must be at least 1"],
    },
    total: {
      type: Number,
      required: [true, "Total is required"],
      min: [0, "Total cannot be negative"],
    },
    productType: {
      type: String,
      enum: ["QUICK_COMMERCE", "ECOMMERCE"],
      default: "QUICK_COMMERCE",
    },
    fulfillmentType: {
      type: String,
      enum: ["LOCAL_DELIVERY", "COURIER_SHIPPING"],
      default: "LOCAL_DELIVERY",
    },
    ownerType: {
      type: String,
      enum: ["PLATFORM", "VENDOR"],
      default: "VENDOR",
    },
    billingEntityName: {
      type: String,
      trim: true,
      default: "",
    },
    billingEntityGstin: {
      type: String,
      trim: true,
    },
    taxRate: {
      type: Number,
      default: 0,
      min: 0,
      max: 100,
    },
    taxAmount: {
      type: Number,
      default: 0,
      min: 0,
    },

    // Variation
    variation: {
      type: String,
      trim: true,
    },
    variantTitle: {
      type: String,
      trim: true,
    },
    variationId: {
      type: Schema.Types.ObjectId,
    },

    // Wholesale Snapshot (immutable at order creation time)
    isWholesale: {
      type: Boolean,
      default: false,
    },
    wholesalePrice: {
      type: Number,
      min: [0, 'Wholesale price cannot be negative'],
    },
    wholesaleMinimumQuantity: {
      type: Number,
      min: [1, 'Wholesale minimum quantity must be at least 1'],
    },

    // Status
    status: {
      type: String,
      enum: ["Pending", "Shipped", "Delivered", "Cancelled", "Returned"],
      default: "Pending",
    },
    // Per-seller acceptance tracking
    sellerStatus: {
      type: String,
      enum: ["Pending", "Accepted", "Rejected"],
      default: "Pending",
    },
    // Set once the cancellation of this item has been settled (stock, commission, money).
    cancellationSettledAt: {
      type: Date,
    },
    commissionRate: {
      type: Number,
      default: 0,
    },
    commissionAmount: {
      type: Number,
      default: 0,
    },
    subtotal: {
      type: Number,
      default: 0,
    },
    orderId: {
      type: String,
      trim: true,
    },
    // Return Policy Snapshot
    isReturnable: {
      type: Boolean,
      default: true,
    },
    promotion: {
      type: new Schema(
        {
          promotionIds: [{ type: String }],
          freeQuantity: { type: Number, default: 0, min: 0 },
          freeWeightGrams: { type: Number, default: 0, min: 0 },
          promoDiscount: { type: Number, default: 0, min: 0 },
          platformFundedDiscount: { type: Number, default: 0, min: 0 },
          sellerFundedDiscount: { type: Number, default: 0, min: 0 },
          categoryId: { type: String },
          subcategoryId: { type: String },
        },
        { _id: false },
      ),
      default: undefined,
    },
    returnWindowDays: {
      type: Number,
      default: 7,
    },
    returnDeadline: {
      type: Date,
    },
  },
  {
    timestamps: true,
  }
);

// Indexes for faster queries
OrderItemSchema.index({ order: 1 });
OrderItemSchema.index({ product: 1 });
OrderItemSchema.index({ seller: 1 });

const OrderItem = (mongoose.models.OrderItem as mongoose.Model<IOrderItem>) || mongoose.model<IOrderItem>("OrderItem", OrderItemSchema);

export default OrderItem;
