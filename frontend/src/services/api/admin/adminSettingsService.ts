import api from "../config";


import { ApiResponse } from "./types";

export interface PaymentMethod {
  _id: string;
  name: string;
  type: "COD" | "Online" | "Wallet" | "UPI" | "Card" | "Net Banking";
  isActive: boolean;
  icon?: string;
  description?: string;
  order: number;
  createdAt?: string;
  updatedAt?: string;
}

export interface SMSGatewaySettings {
  provider: string;
  apiKey?: string;
  apiSecret?: string;
  senderId?: string;
  enabled: boolean;
}

export interface PaymentMethods {
  cod: boolean;
  online: boolean;
  wallet: boolean;
  upi: boolean;
}

export interface PaymentGateways {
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
}

export interface HomeSection {
  title: string;
  category?: string;
  subcategory?: string;
  city?: string;
  deliverableArea?: string;
  status: string;
  productSortBy?: string;
  productLimit?: number;
  order: number;
}

export interface AppSettings {
  _id: string;
  appName: string;
  appLogo?: string;
  appFavicon?: string;
  estimatedDeliveryTime?: string;
  contactEmail: string;
  contactPhone: string;
  supportEmail?: string;
  supportPhone?: string;
  companyAddress?: string;
  companyCity?: string;
  companyState?: string;
  companyPincode?: string;
  companyCountry?: string;
  platformQuickCommerceFulfillment?: {
    warehouseName: string;
    warehouseAddress: string;
    city: string;
    state: string;
    pincode: string;
    latitude: number | string;
    longitude: number | string;
    serviceRadiusKm: number | string;
  };
  paymentMethods: PaymentMethods;
  codAvailability?: {
    quickCommerce: boolean;
    ecommerce: boolean;
  };
  paymentGateways?: PaymentGateways;
  smsGateway?: SMSGatewaySettings;
  defaultCommission: number;
  globalCommissionRate?: number;
  deliveryCharges: number;
  platformFee?: number;
  freeDeliveryThreshold?: number;
  minimumOrderValue?: number;
  smallCartFeeEnabled?: boolean;
  smallCartFee?: number;
  ecommerceShippingFee?: number;
  ecommerceFreeShippingThreshold?: number;
  ecommerceShippingEnabled?: boolean;
  codChargeConfig?: {
    enabled: boolean;
    type: 'FIXED' | 'PERCENTAGE';
    value: number;
    minCharge: number;
    maxCharge: number;
  };
  quickCommerceCodChargeConfig?: {
    enabled: boolean;
    type: 'FIXED' | 'PERCENTAGE';
    value: number;
    minCharge: number;
    maxCharge: number;
  };
  firstOrderFreeShippingEnabled?: boolean;
  commerceChannels?: {
    quickCommerceEnabled?: boolean;
    ecommerceEnabled?: boolean;
  };
  deliveryConfig?: {
    isDistanceBased: boolean;
    googleMapsKey?: string;
    baseCharge: number;
    baseDistance: number;
    kmRate: number;
    /** Partner pay for the first `deliveryBoyBaseDistance` km */
    deliveryBoyBaseCharge?: number;
    deliveryBoyBaseDistance?: number;
    /** Partner pay per km after `deliveryBoyBaseDistance` */
    deliveryBoyKmRate?: number;
  };
  gstEnabled: boolean;
  gstRate?: number;
  gstin?: string;
  businessName?: string;
  stateCode?: string;
  privacyPolicy?: string;
  termsOfService?: string;
  returnPolicy?: string;
  refundPolicy?: string;
  customerAppPolicy?: string;
  deliveryAppPolicy?: string;
  faq?: Array<{
    question: string;
    answer: string;
  }>;
  homeSections?: HomeSection[];
  features: {
    sellerRegistration: boolean;
    productApproval: boolean;
    orderTracking: boolean;
    wallet: boolean;
    coupons: boolean;
    showSellerDetails: boolean;
  };
  maintenanceMode: boolean;
  maintenanceMessage?: string;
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
  wholesaleSettings?: {
    wholesaleEnabled: boolean;
    defaultWholesaleMinimumQuantity: number;
    wholesaleDisplayEnabled?: boolean;
  };
  inventorySettings?: {
    lowStockThreshold: number;
    lowStockDisplayQuantity: number;
  };
  updatedBy?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface UpdateAppSettingsData extends Partial<AppSettings> { }

export interface UpdatePaymentMethodsData {
  paymentMethods: PaymentMethod[];
}

export interface UpdateSMSGatewaySettingsData {
  smsGateway: SMSGatewaySettings;
}

/**
 * Get app settings
 */
export const getAppSettings = async (): Promise<ApiResponse<AppSettings>> => {
  const response = await api.get<ApiResponse<AppSettings>>("/admin/settings");
  return response.data;
};

/**
 * Update app settings
 */
export const updateAppSettings = async (
  data: UpdateAppSettingsData
): Promise<ApiResponse<AppSettings>> => {
  const response = await api.put<ApiResponse<AppSettings>>(
    "/admin/settings",
    data
  );
  return response.data;
};


