import mongoose, { Document, Schema } from "mongoose";

export interface IAppliedPromotion {
  promotionId: mongoose.Types.ObjectId;
  code?: string;
  title?: string;
  label: string;
  ownerType: "Admin" | "Seller";
  seller?: mongoose.Types.ObjectId;
  fundedBy: "PLATFORM" | "SELLER";
  priority?: number;
  promotionCreatedAt?: Date;
  minimumPurchase?: number;
  maximumDiscount?: number;
  buyQuantity: number;
  getQuantity: number;
  freeWeightGrams?: number;
  freeDiscountPercent: number;
  buyProductIds: string[];
  buyCategoryIds: string[];
  getProductIds: string[];
  getCategoryIds: string[];
  sameProductOnly: boolean;
  cycles: number;
  freeUnits: number;
  totalFreeWeightGrams?: number;
  discount: number;
}

export interface IOrder extends Document {
  // Order Info
  orderNumber: string;
  invoiceNumber?: string;
  orderDate: Date;
  timeSlot?: string;

  // Customer Info
  customer: mongoose.Types.ObjectId;
  customerName: string;
  customerEmail?: string;
  customerPhone: string;

  // Delivery Info
  deliveryAddress: {
    address: string;
    city: string;
    state?: string;
    pincode: string;
    landmark?: string;
    latitude?: number;
    longitude?: number;
  };

  // Order Items
  items: mongoose.Types.ObjectId[]; // References to OrderItem

  // Pricing
  subtotal: number;
  tax: number;
  shipping: number;
  // First Order Free Shipping snapshot fields
  firstOrderFreeShippingApplied?: boolean;
  normalShippingAmount?: number;
  shippingDiscount?: number;
  platformFee: number;
  /** Small cart fee charged because the Quick Commerce items were below the admin threshold (platform income). */
  smallCartFee?: number;
  /**
   * Combined COD charge collected from the customer (`qcCodCharge + ecomCodCharge`), fixed at
   * placement / switch to COD from the admin's settings at that time.
   */
  codCharge?: number;
  /** Quick Commerce component of `codCharge` (collected by local rider; never sent to Shiprocket). */
  qcCodCharge?: number;
  /** E-Commerce (courier) component of `codCharge` (collected by Shiprocket). */
  ecomCodCharge?: number;
  /** Set when the customer abandoned online payment and switched this same order to COD. */
  paymentSwitchedToCodAt?: Date;
  /** Total order discount = couponDiscount + promotionDiscount (one field, as existing consumers expect). */
  discount: number;
  couponCode?: string;
  couponUsageCommitted?: boolean;
  /** Coupon-code part of `discount` (set on orders created after Buy X Get Y support). */
  couponDiscount?: number;
  /** Automatic Buy X Get Y part of `discount`. */
  promotionDiscount?: number;
  /** Part of promotionDiscount absorbed by sellers (seller-created offers). */
  sellerFundedPromotionDiscount?: number;
  /** Immutable snapshot of each Buy X Get Y offer applied at checkout (config + result). */
  appliedPromotions?: IAppliedPromotion[];
  /** Usage of appliedPromotions was reserved (atomic $inc) at order creation. */
  promotionUsageReserved?: boolean;
  /** Reserved usage was given back (payment failed / order cancelled); prevents double release. */
  promotionUsageReleased?: boolean;
  total: number;
  grandTotal?: number; // Alias or computed total used in some controllers

  // Payment
  paymentMethod: string;
  paymentStatus: "Pending" | "Paid" | "Failed" | "Refunded";
  paymentId?: string;
  /** When admin received COD for this order (settled); null = pending pay to admin */
  codPaidToAdminAt?: Date;

  // Payment Allocation Breakdown
  walletAmountUsed?: number;
  /** Amount actually CAPTURED by the gateway. 0 until capture (R-09). */
  onlineAmountPaid?: number;
  /** Amount to be collected online at checkout (set at order creation; not proof of payment). */
  onlineAmountDue?: number;
  codAmountPending?: number;
  /** B-1: tip credited (once) to the delivering rider. */
  tipCreditedAt?: Date;
  tipCreditedTo?: mongoose.Types.ObjectId;

  // Doorstep UPI QR payment for COD quick-commerce orders (paid directly to Admin)
  doorstepQrCodeId?: string;
  doorstepQrAmount?: number;
  /** Set when customer initiates "Pay now" on a COD order (distinguishes from stale Online->COD checkout orders). */
  codPayNowRazorpayOrderId?: string;
  qcDoorstepOnlinePaid?: boolean;
  qcDoorstepOnlinePaidAt?: Date;
  qcDoorstepOnlinePaymentId?: string;
  qcDoorstepOnlineAmountPaid?: number;

  // Order Status
  status:
  | "Received"
  | "Accepted"
  | "Pending"
  | "Processed"
  | "Shipped"
  | "Picked up"
  | "On the way"
  | "Out for Delivery"
  | "Delivered"
  | "Cancelled"
  | "Rejected"
  | "Returned";

  // Delivery Assignment
  deliveryBoy?: mongoose.Types.ObjectId;
  deliveryBoyStatus?:
  | "Assigned"
  | "Picked Up"
  | "In Transit"
  | "Delivered"
  | "Failed";
  assignedAt?: Date;

  // Tracking
  trackingNumber?: string;
  estimatedDeliveryDate?: Date;
  deliveredAt?: Date;

  // Delivery OTP
  deliveryOtp?: string;
  deliveryOtpExpiresAt?: Date;
  deliveryOtpAttempts?: number;
  deliveryOtpVerified?: boolean;
  invoiceEnabled?: boolean;
  isPosOrder?: boolean;
  posBusinessSnapshot?: {
    businessName: string;
    businessAddress?: string;
    companyState: string;
    stateCode: string;
    gstin?: string;
  };
  posTaxSummary?: {
    taxModel: "INTRA_STATE" | "INTER_STATE" | "NONE";
    businessState: string;
    businessStateCode: string;
    customerState: string;
    customerStateCode: string;
    taxableAmount: number;
    cgst: number;
    sgst: number;
    igst: number;
    totalTax: number;
  };
  deliveryDistanceKm?: number;

  // Seller Pickups (for multi-seller orders)
  sellerPickups?: Array<{
    seller: mongoose.Types.ObjectId;
    pickedUpAt?: Date;
    pickedUpBy?: mongoose.Types.ObjectId;
    latitude?: number;
    longitude?: number;
  }>;

  // Per-seller acceptance tracking for multi-seller orders
  sellerResponses?: Array<{
    seller: mongoose.Types.ObjectId;
    status: "Pending" | "Accepted" | "Rejected";
    respondedAt?: Date;
  }>;
  sellerConfirmationStatus?:
    | "Pending"
    | "Partial"
    | "Resolved"
    | "Rejected";
  deliveryAssignmentStatus?:
    | "NotStarted"
    | "Queued"
    | "Searching"
    | "Assigned"
    | "Failed"
    | "Cancelled";
  deliveryAssignmentTriggeredAt?: Date;
  deliveryAssignmentResolvedAt?: Date;
  acceptedSellerIds?: mongoose.Types.ObjectId[];
  rejectedSellerIds?: mongoose.Types.ObjectId[];
  fulfillableItems?: mongoose.Types.ObjectId[];

  // Notes
  adminNotes?: string;
  customerNotes?: string;
  deliveryInstructions?: string;
  specialRequests?: string;

  // Cancellation/Return
  cancellationReason?: string;
  cancelledAt?: Date;
  cancelledBy?: mongoose.Types.ObjectId;

  deliveryOption: "Instant" | "Standard" | "Courier";
  deliveryPreference?: "Self" | "Admin";
  tipAmount: number;
  /** @deprecated Gift packaging was removed (2026-11). Read-only on historical orders; never set. */
  giftPackaging?: boolean;
  /** @deprecated Historical only. Never written by current code. */
  giftPackagingFee?: number;

  // Commerce Channel & Multi-Fulfillment Extensions (Ecommerce & Quick Commerce)
  orderType: 'QUICK_COMMERCE' | 'ECOMMERCE' | 'MIXED';
  fulfillmentGroups?: IFulfillmentGroup[];

  createdAt: Date;
  updatedAt: Date;
}

export interface IFulfillmentGroup {
  groupId: string;
  fulfillmentType: 'LOCAL_DELIVERY' | 'COURIER_SHIPPING' | 'THIRD_PARTY_API';
  status:
    | 'Pending'
    | 'Processing'
    | 'ReadyForPickup'
    | 'Shipped'
    | 'OutForDelivery'
    | 'Delivered'
    | 'Cancelled'
    | 'ActionRequired';
  items: mongoose.Types.ObjectId[];
  seller?: mongoose.Types.ObjectId;
  deliveryBoy?: mongoose.Types.ObjectId; // For LOCAL_DELIVERY
  deliveryOtp?: string; // For LOCAL_DELIVERY
  shippingDetails?: {
    carrier?: string;
    awbNumber?: string;
    trackingNumber?: string;
    trackingUrl?: string;
    shippedAt?: Date;
    estimatedDelivery?: Date;
  };
  thirdPartyOrderDetails?: {
    providerId?: string;
    externalOrderId?: string;
    shipmentId?: string;
    status?: string;
    retryCount?: number;
    lastError?: string;
    idempotencyKey?: string;
    codAmount?: number;
    /** What the carrier actually charges the platform for this shipment (read back after booking). */
    providerCharges?: {
      /** Total shipment charge (freight incl. COD fee) as reported by the carrier. */
      totalCharge?: number;
      /** Freight part = totalCharge − codCharge. */
      freightCharge?: number;
      /** Carrier COD fee (0 for prepaid). */
      codCharge?: number;
      zone?: string;
      appliedWeightKg?: number;
      courierName?: string;
      fetchedAt?: Date;
    };
    /** Set when the app asked the carrier to cancel this booking and the carrier refused / failed. */
    cancelRequestFailedAt?: Date;
    cancelRequestError?: string;
  };
  subtotal: number;
  shippingFee: number;
  deliveryOption?: string;
}

const OrderSchema = new Schema<IOrder>(
  {
    // Order Info
    orderNumber: {
      type: String,
      required: [true, "Order number is required"],
      unique: true,
      trim: true,
    },
    invoiceNumber: {
      type: String,
      trim: true,
    },
    orderDate: {
      type: Date,
      default: Date.now,
    },
    timeSlot: {
      type: String,
      trim: true,
    },

    // Customer Info
    customer: {
      type: Schema.Types.ObjectId,
      ref: "Customer",
      required: [true, "Customer is required"],
    },
    customerName: {
      type: String,
      required: [true, "Customer name is required"],
      trim: true,
    },
    customerEmail: {
      type: String,
      required: false,
      trim: true,
    },
    customerPhone: {
      type: String,
      required: [true, "Customer phone is required"],
      trim: true,
    },

    // Delivery Info
    deliveryAddress: {
      address: {
        type: String,
        required: [true, "Delivery address is required"],
        trim: true,
      },
      city: {
        type: String,
        required: [true, "City is required"],
        trim: true,
      },
      state: {
        type: String,
        trim: true,
      },
      pincode: {
        type: String,
        required: [true, "Pincode is required"],
        trim: true,
      },
      landmark: {
        type: String,
        trim: true,
      },
      latitude: {
        type: Number,
      },
      longitude: {
        type: Number,
      },
    },

    // Order Items
    items: [
      {
        type: Schema.Types.ObjectId,
        ref: "OrderItem",
      },
    ],

    // Pricing
    subtotal: {
      type: Number,
      required: [true, "Subtotal is required"],
      min: [0, "Subtotal cannot be negative"],
    },
    tax: {
      type: Number,
      default: 0,
      min: [0, "Tax cannot be negative"],
    },
    shipping: {
      type: Number,
      default: 0,
      min: [0, "Shipping cannot be negative"],
    },
    // First Order Free Shipping snapshot fields
    firstOrderFreeShippingApplied: {
      type: Boolean,
      default: false,
    },
    normalShippingAmount: {
      type: Number,
      default: 0,
      min: [0, "Normal shipping amount cannot be negative"],
    },
    shippingDiscount: {
      type: Number,
      default: 0,
      min: [0, "Shipping discount cannot be negative"],
    },
    platformFee: {
      type: Number,
      default: 0,
      min: [0, "Platform fee cannot be negative"],
    },
    smallCartFee: {
      type: Number,
      default: 0,
      min: [0, "Small cart fee cannot be negative"],
    },
    codCharge: {
      type: Number,
      default: 0,
      min: [0, "COD charge cannot be negative"],
    },
    qcCodCharge: {
      type: Number,
      min: [0, "Quick Commerce COD charge cannot be negative"],
    },
    ecomCodCharge: {
      type: Number,
      min: [0, "E-Commerce COD charge cannot be negative"],
    },
    paymentSwitchedToCodAt: {
      type: Date,
    },
    discount: {
      type: Number,
      default: 0,
      min: [0, "Discount cannot be negative"],
    },
    couponCode: {
      type: String,
      trim: true,
    },
    couponUsageCommitted: {
      type: Boolean,
      default: false,
    },
    couponDiscount: { type: Number, min: 0 },
    promotionDiscount: { type: Number, min: 0 },
    sellerFundedPromotionDiscount: { type: Number, min: 0 },
    appliedPromotions: {
      type: [
        new Schema(
          {
            promotionId: { type: Schema.Types.ObjectId, ref: "Coupon", required: true },
            code: String,
            title: String,
            label: { type: String, required: true },
            ownerType: { type: String, enum: ["Admin", "Seller"], required: true },
            seller: { type: Schema.Types.ObjectId, ref: "Seller" },
            fundedBy: { type: String, enum: ["PLATFORM", "SELLER"], required: true },
            priority: Number,
            promotionCreatedAt: Date,
            minimumPurchase: Number,
            maximumDiscount: Number,
            buyQuantity: { type: Number, required: true },
            getQuantity: { type: Number, required: true },
            freeWeightGrams: Number,
            freeDiscountPercent: { type: Number, required: true },
            buyProductIds: [String],
            buyCategoryIds: [String],
            getProductIds: [String],
            getCategoryIds: [String],
            sameProductOnly: { type: Boolean, default: false },
            cycles: { type: Number, default: 0 },
            freeUnits: { type: Number, default: 0 },
            totalFreeWeightGrams: { type: Number, default: 0 },
            discount: { type: Number, default: 0 },
          },
          { _id: false },
        ),
      ],
      default: undefined,
    },
    promotionUsageReserved: { type: Boolean, default: false },
    promotionUsageReleased: { type: Boolean, default: false },
    total: {
      type: Number,
      required: [true, "Total is required"],
      min: [0, "Total cannot be negative"],
    },
    grandTotal: {
      type: Number,
    },

    // Payment
    paymentMethod: {
      type: String,
      required: [true, "Payment method is required"],
      trim: true,
    },
    paymentStatus: {
      type: String,
      enum: ["Pending", "Paid", "Failed", "Refunded"],
      default: "Pending",
    },
    paymentId: {
      type: String,
      trim: true,
    },
    codPaidToAdminAt: {
      type: Date,
      default: null,
    },
    // Payment Allocation Breakdown
    walletAmountUsed: {
      type: Number,
      default: 0,
      min: 0,
    },
    onlineAmountPaid: {
      type: Number,
      default: 0,
      min: 0,
    },
    onlineAmountDue: {
      type: Number,
      default: 0,
      min: 0,
    },
    tipCreditedAt: { type: Date },
    tipCreditedTo: { type: Schema.Types.ObjectId, ref: "Delivery" },
    codAmountPending: {
      type: Number,
      default: 0,
      min: 0,
    },
    doorstepQrCodeId: {
      type: String,
      trim: true,
    },
    doorstepQrAmount: {
      type: Number,
      min: 0,
    },
    codPayNowRazorpayOrderId: {
      type: String,
      trim: true,
    },
    qcDoorstepOnlinePaid: {
      type: Boolean,
      default: false,
    },
    qcDoorstepOnlinePaidAt: {
      type: Date,
    },
    qcDoorstepOnlinePaymentId: {
      type: String,
      trim: true,
    },
    qcDoorstepOnlineAmountPaid: {
      type: Number,
      min: 0,
    },

    // Order Status
    status: {
      type: String,
      enum: [
        "Received",
        "Accepted",
        "Pending",
        "Processed",
        "Shipped",
        "Picked up",
        "On the way",
        "Out for Delivery",
        "Delivered",
        "Cancelled",
        "Rejected",
        "Returned",
      ],
      default: "Received",
    },

    // Delivery Assignment
    deliveryBoy: {
      type: Schema.Types.ObjectId,
      ref: "Delivery",
    },
    deliveryBoyStatus: {
      type: String,
      enum: ["Assigned", "Picked Up", "In Transit", "Delivered", "Failed"],
    },
    assignedAt: {
      type: Date,
    },

    // Tracking
    trackingNumber: {
      type: String,
      trim: true,
    },
    estimatedDeliveryDate: {
      type: Date,
    },
    deliveredAt: {
      type: Date,
    },

    // Delivery OTP
    deliveryOtp: {
      type: String,
      trim: true,
    },
    deliveryOtpExpiresAt: {
      type: Date,
    },
    deliveryOtpAttempts: {
      type: Number,
      default: 0,
    },
    deliveryOtpVerified: {
      type: Boolean,
      default: false,
    },
    invoiceEnabled: {
      type: Boolean,
      default: false,
    },
    isPosOrder: {
      type: Boolean,
      default: false,
    },
    posBusinessSnapshot: {
      businessName: { type: String, trim: true },
      businessAddress: { type: String, trim: true },
      companyState: { type: String, trim: true },
      stateCode: { type: String, trim: true },
      gstin: { type: String, trim: true },
    },
    posTaxSummary: {
      taxModel: { type: String, enum: ["INTRA_STATE", "INTER_STATE", "NONE"] },
      businessState: { type: String, trim: true },
      businessStateCode: { type: String, trim: true },
      customerState: { type: String, trim: true },
      customerStateCode: { type: String, trim: true },
      taxableAmount: { type: Number, min: 0 },
      cgst: { type: Number, min: 0 },
      sgst: { type: Number, min: 0 },
      igst: { type: Number, min: 0 },
      totalTax: { type: Number, min: 0 },
    },
    deliveryDistanceKm: {
      type: Number,
    },

    // Seller Pickups (for multi-seller orders)
    sellerPickups: [
      {
        seller: {
          type: Schema.Types.ObjectId,
          ref: "Seller",
          required: true,
        },
        pickedUpAt: {
          type: Date,
        },
        pickedUpBy: {
          type: Schema.Types.ObjectId,
          ref: "Delivery",
        },
        latitude: {
          type: Number,
        },
        longitude: {
          type: Number,
        },
      },
    ],

    // Per-seller acceptance tracking for multi-seller orders
    sellerResponses: [
      {
        seller: {
          type: Schema.Types.ObjectId,
          ref: "Seller",
          required: true,
        },
        status: {
          type: String,
          enum: ["Pending", "Accepted", "Rejected"],
          default: "Pending",
        },
        respondedAt: {
          type: Date,
        },
      },
    ],
    sellerConfirmationStatus: {
      type: String,
      enum: ["Pending", "Partial", "Resolved", "Rejected"],
      default: "Pending",
    },
    deliveryAssignmentStatus: {
      type: String,
      enum: ["NotStarted", "Queued", "Searching", "Assigned", "Failed", "Cancelled"],
      default: "NotStarted",
    },
    deliveryAssignmentTriggeredAt: {
      type: Date,
    },
    deliveryAssignmentResolvedAt: {
      type: Date,
    },
    acceptedSellerIds: [
      {
        type: Schema.Types.ObjectId,
        ref: "Seller",
      },
    ],
    rejectedSellerIds: [
      {
        type: Schema.Types.ObjectId,
        ref: "Seller",
      },
    ],
    fulfillableItems: [
      {
        type: Schema.Types.ObjectId,
        ref: "OrderItem",
      },
    ],

    // Notes
    adminNotes: {
      type: String,
      trim: true,
    },
    customerNotes: {
      type: String,
      trim: true,
    },
    deliveryInstructions: {
      type: String,
      trim: true,
    },
    specialRequests: {
      type: String,
      trim: true,
    },

    // Cancellation/Return
    cancellationReason: {
      type: String,
      trim: true,
    },
    cancelledAt: {
      type: Date,
    },
    cancelledBy: {
      type: Schema.Types.ObjectId,
      ref: "Admin",
    },
    deliveryOption: {
      type: String,
      enum: ["Instant", "Standard", "Courier"],
      default: "Standard",
    },
    deliveryPreference: {
      type: String,
      enum: ["Self", "Admin"],
    },
    tipAmount: {
      type: Number,
      default: 0,
    },
    giftPackaging: {
      type: Boolean,
      default: false,
    },
    giftPackagingFee: {
      type: Number,
      default: 0,
      min: 0,
    },
    // Commerce Channel & Multi-Fulfillment Extensions (Ecommerce & Quick Commerce)
    orderType: {
      type: String,
      enum: ["QUICK_COMMERCE", "ECOMMERCE", "MIXED"],
      default: "QUICK_COMMERCE",
    },
    fulfillmentGroups: [
      {
        groupId: { type: String, required: true },
        fulfillmentType: {
          type: String,
          enum: ["LOCAL_DELIVERY", "COURIER_SHIPPING", "THIRD_PARTY_API"],
          required: true,
        },
        status: {
          type: String,
          enum: [
            "Pending",
            "Processing",
            "ReadyForPickup",
            "Shipped",
            "OutForDelivery",
            "Delivered",
            "Cancelled",
            "ActionRequired",
          ],
          default: "Pending",
        },
        items: [{ type: Schema.Types.ObjectId, ref: "OrderItem" }],
        seller: { type: Schema.Types.ObjectId, ref: "Seller" },
        deliveryBoy: { type: Schema.Types.ObjectId, ref: "Delivery" },
        deliveryOtp: { type: String },
        shippingDetails: {
          carrier: { type: String, trim: true },
          awbNumber: { type: String, trim: true },
          trackingNumber: { type: String, trim: true },
          trackingUrl: { type: String, trim: true },
          shippedAt: { type: Date },
          estimatedDelivery: { type: Date },
        },
        thirdPartyOrderDetails: {
          providerId: { type: String, trim: true },
          externalOrderId: { type: String, trim: true },
          shipmentId: { type: String, trim: true },
          status: { type: String, trim: true },
          retryCount: { type: Number, default: 0 },
          lastError: { type: String, trim: true },
          idempotencyKey: { type: String, trim: true },
          // COD cash the carrier was told to collect for this shipment (fixed at booking).
          codAmount: { type: Number },
          providerCharges: {
            totalCharge: { type: Number },
            freightCharge: { type: Number },
            codCharge: { type: Number },
            zone: { type: String, trim: true },
            appliedWeightKg: { type: Number },
            courierName: { type: String, trim: true },
            fetchedAt: { type: Date },
          },
          // The app asked the carrier to cancel this booking and it failed: the pickup may still be live.
          cancelRequestFailedAt: { type: Date },
          cancelRequestError: { type: String, trim: true },
        },
        subtotal: { type: Number, default: 0 },
        shippingFee: { type: Number, default: 0 },
        deliveryOption: { type: String, trim: true },
      },
    ],
  },
  {
    timestamps: true,
  },
);

// Generate order number before validation
OrderSchema.pre("validate", async function (this: IOrder, next) {
  // Only for brand-new orders. An existing order loaded with .select() that omits orderNumber
  // and then saved would otherwise get a NEW order number (seen when a rider re-accepted an order).
  if (this.isNew && !this.orderNumber) {
    const timestamp = Date.now().toString();
    const random = Math.floor(Math.random() * 1000)
      .toString()
      .padStart(3, "0");
    this.orderNumber = `ORD${timestamp}${random}`;
  }
  next();
});

// Indexes for faster queries
OrderSchema.index({ customer: 1, orderDate: -1 });
OrderSchema.index({ status: 1 });
OrderSchema.index({ orderDate: -1 });
OrderSchema.index({ sellerConfirmationStatus: 1, deliveryAssignmentStatus: 1 });
OrderSchema.index({ deliveryBoy: 1 });
OrderSchema.index({ orderType: 1 });
// Per-customer Buy X Get Y usage limit lookups
OrderSchema.index({ "appliedPromotions.promotionId": 1, customer: 1 });

const Order =
  (mongoose.models.Order as mongoose.Model<IOrder>) ||
  mongoose.model<IOrder>("Order", OrderSchema);

export default Order;
