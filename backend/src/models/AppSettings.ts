import mongoose, { Document, Schema } from "mongoose";

export interface IAppSettings extends Document {
  // App Info
  appName: string;
  appLogo?: string;
  appFavicon?: string;
  estimatedDeliveryTime?: string;

  // Contact Info
  contactEmail?: string;
  contactPhone?: string;
  supportEmail?: string;
  supportPhone?: string;

  // Address
  companyAddress?: string;
  companyCity?: string;
  companyState?: string;
  companyPincode?: string;
  companyCountry?: string;

  // Canonical server-authoritative origin for Platform-owned Quick Commerce.
  // Ecommerce intentionally does not use this radius.
  platformQuickCommerceFulfillment?: {
    warehouseName: string;
    warehouseAddress: string;
    city: string;
    state: string;
    pincode: string;
    latitude: number;
    longitude: number;
    serviceRadiusKm: number;
  };

  // Payment Settings
  paymentMethods: {
    cod: boolean;
    online: boolean;
    wallet: boolean;
    upi: boolean;
  };
  /** Channel-specific COD availability toggles (falls back to paymentMethods.cod when unset). */
  codAvailability?: {
    quickCommerce: boolean;
    ecommerce: boolean;
  };
  paymentGateways?: {
    razorpay?: {
      enabled: boolean;
      keyId?: string;
      keySecret?: string;
    };
    stripe?: {
      enabled: boolean;
      publishableKey?: string;
      secretKey?: string;
    };
  };

  // SMS Gateway Settings
  smsGateway?: {
    provider: string; // e.g., 'Twilio', 'MSG91', 'TextLocal'
    apiKey?: string;
    apiSecret?: string;
    senderId?: string;
    enabled: boolean;
  };

  // Commission Settings
  globalCommissionRate?: number;


  // Delivery Settings
  platformFee?: number;
  deliveryCharges: number;
  freeDeliveryThreshold?: number;
  /** Cart subtotal must be at least this amount to place an order. 0 = no minimum. */
  minimumOrderValue?: number;
  /**
   * Small cart fee mode. When ON, a Quick Commerce cart below `minimumOrderValue` is NOT blocked;
   * it pays `smallCartFee` instead. When OFF, `minimumOrderValue` blocks the order (old behaviour).
   */
  smallCartFeeEnabled?: boolean;
  smallCartFee?: number;
  ecommerceShippingFee?: number;
  ecommerceFreeShippingThreshold?: number;
  /** Courier shipping charge to the customer. OFF → courier shipping is always free for the customer. */
  ecommerceShippingEnabled?: boolean;
  /** Extra charge to the customer on COD orders that contain courier (Shiprocket) items. */
  codChargeConfig?: {
    enabled: boolean;
    type: "FIXED" | "PERCENTAGE";
    /** Rupees (FIXED) or percent of the courier items' value (PERCENTAGE). */
    value: number;
    /** Bounds on the computed charge (0 = no bound). */
    minCharge: number;
    maxCharge: number;
  };
  /** Extra charge to the customer on Quick Commerce COD orders. */
  quickCommerceCodChargeConfig?: {
    enabled: boolean;
    type: "FIXED" | "PERCENTAGE";
    /** Rupees (FIXED) or percent of the Quick Commerce items' value (PERCENTAGE). */
    value: number;
    /** Bounds on the computed charge (0 = no bound). */
    minCharge: number;
    maxCharge: number;
  };
  /** Admin promotional setting: give new customers free shipping on their first eligible order */
  firstOrderFreeShippingEnabled?: boolean;
  deliveryConfig?: {
    isDistanceBased: boolean;
    googleMapsKey?: string;
    baseCharge: number;
    baseDistance: number;
    kmRate: number;
    /** Partner pay: fixed amount for the first `deliveryBoyBaseDistance` km. */
    deliveryBoyBaseCharge?: number;
    deliveryBoyBaseDistance?: number;
    /** Partner pay per km AFTER `deliveryBoyBaseDistance` (per km for the whole ride when base is 0). */
    deliveryBoyKmRate?: number;
  };

  // Tax & Business Billing Settings
  gstEnabled: boolean;
  gstRate?: number;
  gstin?: string;
  businessName?: string;
  stateCode?: string;

  // Policies
  privacyPolicy?: string;
  termsOfService?: string;
  returnPolicy?: string;
  refundPolicy?: string;
  customerAppPolicy?: string;
  deliveryAppPolicy?: string;

  returnConfig?: {
    returnsEnabled: boolean;
    defaultReturnWindowDays: number;
    autoApproveReturns?: boolean;
  };

  // FAQ
  faq?: Array<{
    question: string;
    answer: string;
  }>;

  // Home Sections Configuration
  homeSections?: Array<{
    title: string;
    category?: mongoose.Types.ObjectId;
    subcategory?: mongoose.Types.ObjectId;
    city?: string;
    deliverableArea?: string;
    status: string;
    productSortBy?: string;
    productLimit?: number;
    order: number;
  }>;

  // Feature Flags
  features: {
    sellerRegistration: boolean;
    productApproval: boolean;
    orderTracking: boolean;
    wallet: boolean;
    coupons: boolean;
    showSellerDetails: boolean;
  };

  // Maintenance Mode
  maintenanceMode: boolean;
  maintenanceMessage?: string;

  // About Us Content
  aboutUs?: {
    missionText?: string;
    whatWeDoText?: string;
    stats?: Array<{
      label: string;
      value: string;
    }>;
    whyChooseUs?: Array<{
      title: string;
      description: string;
    }>;
  };

  // Updated By
  updatedBy?: mongoose.Types.ObjectId;

  // Withdrawal Settings
  minimumWithdrawalAmount?: number;

  // Wholesale Global Settings
  wholesaleSettings?: {
    /** Master on/off switch for the entire wholesale capability. */
    wholesaleEnabled: boolean;
    /** Pre-fill default MOQ for NEW wholesale products. Does NOT retroactively change existing products. */
    defaultWholesaleMinimumQuantity: number;
    /** Whether wholesale sections and badges are displayed in customer UI. */
    wholesaleDisplayEnabled?: boolean;
  };

  // Inventory / Low-Stock Settings
  inventorySettings?: {
    /** Stock threshold below which "low stock" warning is shown. Admin-configurable. Default 10. */
    lowStockThreshold: number;
    /** Display quantity shown in "Only X items left" message. Purely presentational. Default 2. */
    lowStockDisplayQuantity: number;
  };

  // Global Commerce Channels Availability
  commerceChannels?: {
    quickCommerceEnabled: boolean;
    ecommerceEnabled: boolean;
  };

  createdAt: Date;
  updatedAt: Date;
}

// Define the Model type with static methods
interface IAppSettingsModel extends mongoose.Model<IAppSettings> {
  getSettings(): Promise<IAppSettings>;
}

const AppSettingsSchema = new Schema<IAppSettings>(
  {
    // ... (rest of schema is fine, just adding new field)

    // Withdrawal Settings
    minimumWithdrawalAmount: {
      type: Number,
      default: 100
    },

    // App Info
    appName: {
      type: String,
      default: "Olovely Total Suvidha",
      trim: true,
    },
    appLogo: {
      type: String,
      default: "/assets/olovelylogo_transparent.png",
      trim: true,
    },
    appFavicon: {
      type: String,
      trim: true,
    },
    estimatedDeliveryTime: {
      type: String,
      default: "12-15 mins",
      trim: true,
    },

    // Contact Info
    // Optional: getSettings() auto-creates the settings record on a fresh database without
    // hard-coded contact values, so these must not be required (admin fills them in App Settings).
    contactEmail: {
      type: String,
      default: "",
      trim: true,
    },
    contactPhone: {
      type: String,
      default: "",
      trim: true,
    },
    supportEmail: {
      type: String,
      trim: true,
    },
    supportPhone: {
      type: String,
      trim: true,
    },

    // Address
    companyAddress: {
      type: String,
      trim: true,
    },
    companyCity: {
      type: String,
      trim: true,
    },
    companyState: {
      type: String,
      trim: true,
    },
    companyPincode: {
      type: String,
      trim: true,
      validate: {
        validator: (value?: string) => !value || /^\d{6}$/.test(value),
        message: "Company pincode must be 6 digits",
      },
    },
    companyCountry: {
      type: String,
      default: "India",
      trim: true,
    },
    platformQuickCommerceFulfillment: {
      warehouseName: { type: String, trim: true },
      warehouseAddress: { type: String, trim: true },
      city: { type: String, trim: true },
      state: { type: String, trim: true },
      pincode: {
        type: String,
        trim: true,
        validate: {
          validator: (value?: string) => !value || /^[1-9][0-9]{5}$/.test(value),
          message: "Platform warehouse pincode must be a valid 6-digit Indian pincode",
        },
      },
      latitude: { type: Number, min: -90, max: 90 },
      longitude: { type: Number, min: -180, max: 180 },
      serviceRadiusKm: { type: Number, min: 0.1, max: 300 },
    },

    // Payment Settings
    paymentMethods: {
      cod: {
        type: Boolean,
        default: true,
      },
      online: {
        type: Boolean,
        default: true,
      },
      wallet: {
        type: Boolean,
        default: true,
      },
      upi: {
        type: Boolean,
        default: true,
      },
    },
    codAvailability: {
      quickCommerce: { type: Boolean, default: true },
      ecommerce: { type: Boolean, default: true },
    },
    paymentGateways: {
      razorpay: {
        enabled: Boolean,
        keyId: String,
        keySecret: String,
      },
      stripe: {
        enabled: Boolean,
        publishableKey: String,
        secretKey: String,
      },
    },

    // SMS Gateway Settings
    smsGateway: {
      provider: {
        type: String,
        trim: true,
      },
      apiKey: {
        type: String,
        trim: true,
      },
      apiSecret: {
        type: String,
        trim: true,
      },
      senderId: {
        type: String,
        trim: true,
      },
      enabled: {
        type: Boolean,
        default: false,
      },
    },

    // Commission Settings
    globalCommissionRate: {
      type: Number,
      default: 10,
      min: [0, "Commission rate cannot be negative"],
      max: [100, "Commission rate cannot exceed 100%"],
    },


    // Delivery Settings
    platformFee: {
      type: Number,
      default: 2,
      min: [0, "Platform fee cannot be negative"],
    },
    deliveryCharges: {
      type: Number,
      default: 0,
      min: [0, "Delivery charges cannot be negative"],
    },
    freeDeliveryThreshold: {
      type: Number,
      min: [0, "Free delivery threshold cannot be negative"],
    },
    minimumOrderValue: {
      type: Number,
      default: 0,
      min: [0, "Minimum order value cannot be negative"],
    },
    smallCartFeeEnabled: {
      type: Boolean,
      default: false,
    },
    smallCartFee: {
      type: Number,
      default: 0,
      min: [0, "Small cart fee cannot be negative"],
    },
    ecommerceShippingFee: {
      type: Number,
      default: 40,
      min: [0, "Ecommerce shipping fee cannot be negative"],
    },
    ecommerceFreeShippingThreshold: {
      type: Number,
      default: 499,
      min: [0, "Ecommerce free shipping threshold cannot be negative"],
    },
    ecommerceShippingEnabled: {
      type: Boolean,
      default: true,
    },
    codChargeConfig: {
      enabled: { type: Boolean, default: false },
      type: { type: String, enum: ["FIXED", "PERCENTAGE"], default: "FIXED" },
      value: { type: Number, default: 0, min: [0, "COD charge cannot be negative"] },
      minCharge: { type: Number, default: 0, min: [0, "Minimum COD charge cannot be negative"] },
      maxCharge: { type: Number, default: 0, min: [0, "Maximum COD charge cannot be negative"] },
    },
    quickCommerceCodChargeConfig: {
      enabled: { type: Boolean, default: false },
      type: { type: String, enum: ["FIXED", "PERCENTAGE"], default: "FIXED" },
      value: { type: Number, default: 0, min: [0, "Quick Commerce COD charge cannot be negative"] },
      minCharge: { type: Number, default: 0, min: [0, "Minimum Quick Commerce COD charge cannot be negative"] },
      maxCharge: { type: Number, default: 0, min: [0, "Maximum Quick Commerce COD charge cannot be negative"] },
    },
    firstOrderFreeShippingEnabled: {
      type: Boolean,
      default: false,
    },
    deliveryConfig: {
      isDistanceBased: { type: Boolean, default: false },
      googleMapsKey: { type: String, trim: true },
      baseCharge: { type: Number, default: 0 },
      baseDistance: { type: Number, default: 0 },
      kmRate: { type: Number, default: 0 },
      deliveryBoyBaseCharge: { type: Number, default: 0, min: 0 },
      deliveryBoyBaseDistance: { type: Number, default: 0, min: 0 },
      deliveryBoyKmRate: { type: Number, default: 0 },
    },
    // Tax & Business Billing Settings
    gstEnabled: {
      type: Boolean,
      default: false,
    },
    gstRate: {
      type: Number,
      min: [0, "GST rate cannot be negative"],
      max: [100, "GST rate cannot exceed 100%"],
    },
    gstin: {
      type: String,
      trim: true,
      uppercase: true,
      validate: {
        validator: (value?: string) => !value || /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(value),
        message: "GSTIN must be a valid 15-character Indian GSTIN",
      },
    },
    businessName: {
      type: String,
      trim: true,
    },
    stateCode: {
      type: String,
      trim: true,
      validate: {
        validator: (value?: string) => !value || /^\d{2}$/.test(value),
        message: "State code must be a 2-digit Indian GST state code",
      },
    },

    // Policies
    privacyPolicy: {
      type: String,
      trim: true,
    },
    termsOfService: {
      type: String,
      trim: true,
    },
    returnPolicy: {
      type: String,
      trim: true,
    },
    refundPolicy: {
      type: String,
      trim: true,
    },
    customerAppPolicy: {
      type: String,
      trim: true,
    },
    deliveryAppPolicy: {
      type: String,
      trim: true,
    },
    returnConfig: {
      returnsEnabled: { type: Boolean, default: true },
      defaultReturnWindowDays: { type: Number, default: 7, min: 0 },
      autoApproveReturns: { type: Boolean, default: false },
    },

    // FAQ
    faq: [
      {
        question: {
          type: String,
          required: true,
          trim: true,
        },
        answer: {
          type: String,
          required: true,
          trim: true,
        },
      },
    ],

    // Home Sections Configuration
    homeSections: [
      {
        title: String,
        category: {
          type: Schema.Types.ObjectId,
          ref: "Category",
        },
        subcategory: {
          type: Schema.Types.ObjectId,
          ref: "SubCategory",
        },
        city: String,
        deliverableArea: String,
        status: String,
        productSortBy: String,
        productLimit: Number,
        order: {
          type: Number,
          default: 0,
        },
      },
    ],

    // Feature Flags
    features: {
      sellerRegistration: {
        type: Boolean,
        default: true,
      },
      productApproval: {
        type: Boolean,
        default: true,
      },
      orderTracking: {
        type: Boolean,
        default: true,
      },
      wallet: {
        type: Boolean,
        default: true,
      },
      coupons: {
        type: Boolean,
        default: true,
      },
      showSellerDetails: {
        type: Boolean,
        default: true,
      },
    },

    // Maintenance Mode
    maintenanceMode: {
      type: Boolean,
      default: false,
    },
    maintenanceMessage: {
      type: String,
      trim: true,
    },

    // About Us Content
    aboutUs: {
      missionText: { type: String, trim: true },
      whatWeDoText: { type: String, trim: true },
      stats: [
        {
          label: { type: String, trim: true },
          value: { type: String, trim: true },
        },
      ],
      whyChooseUs: [
        {
          title: { type: String, trim: true },
          description: { type: String, trim: true },
        },
      ],
    },

    // Updated By
    updatedBy: {
      type: Schema.Types.ObjectId,
      ref: "Admin",
    },

    // Wholesale Global Settings
    wholesaleSettings: {
      wholesaleEnabled: {
        type: Boolean,
        default: false,
      },
      defaultWholesaleMinimumQuantity: {
        type: Number,
        default: 10,
        min: [1, 'Default wholesale minimum quantity must be at least 1'],
      },
      wholesaleDisplayEnabled: {
        type: Boolean,
        default: true,
      },
    },

    // Inventory / Low-Stock Settings
    inventorySettings: {
      lowStockThreshold: {
        type: Number,
        default: 10,
        min: [0, 'Low stock threshold cannot be negative'],
      },
      lowStockDisplayQuantity: {
        type: Number,
        default: 2,
        min: [1, 'Low stock display quantity must be at least 1'],
      },
    },

    // Global Commerce Channels Availability
    commerceChannels: {
      quickCommerceEnabled: {
        type: Boolean,
        default: true,
      },
      ecommerceEnabled: {
        type: Boolean,
        default: true,
      },
    },
  },
  {
    timestamps: true,
  },
);

// Schema-level validation: At least one commerce channel must ALWAYS remain enabled
AppSettingsSchema.pre("save", function (next) {
  if (this.commerceChannels) {
    if (this.commerceChannels.quickCommerceEnabled === false && this.commerceChannels.ecommerceEnabled === false) {
      return next(new Error("At least one commerce channel must remain enabled."));
    }
  }
  next();
});

// Ensure only one settings document exists
AppSettingsSchema.statics.getSettings = async function () {
  let settings = await this.findOne();
  if (!settings) {
    settings = await this.create({
      appName: "Olovely Total Suvidha",
      appLogo: "/assets/olovelylogo_transparent.png",
      estimatedDeliveryTime: "12-15 mins",
    });
  }
  return settings;
};

// Indexes
AppSettingsSchema.index({ appName: 1 });

if (mongoose.models.AppSettings) {
  delete mongoose.models.AppSettings;
}

const AppSettings = mongoose.model<IAppSettings, IAppSettingsModel>(
  "AppSettings",
  AppSettingsSchema,
);

export default AppSettings;
