import api from './config';

export interface ApiResponse<T> {
  success: boolean;
  message: string;
  data: T;
}

export interface Order {
  id: string;
  orderId: string;
  deliveryDate: string;
  orderDate: string;
  status: string;
  amount: number;
  customerName?: string;
  customerPhone?: string;
  deliveryBoyName?: string;
  deliveryBoyPhone?: string;
  paymentMethod?: string;
  paymentStatus?: string;
  cancellationReason?: string;
  cancelledAt?: string;
  orderType?: string;
  trackingNumber?: string;
  fulfillmentGroups?: any[];
  fulfillmentSummary?: {
    type: 'MIXED' | 'QUICK_COMMERCE' | 'ECOMMERCE' | string;
    hasQuickCommerce: boolean;
    hasEcommerce: boolean;
    isMixed: boolean;
    quickCommerceItemCount: number;
    ecommerceItemCount: number;
    qcStatus?: string;
    ecomStatus?: string;
  };
}

export interface OrderItem {
  id?: string;
  srNo: string;
  product: string;
  soldBy: string;
  unit: string;
  price: number;
  tax: number;
  taxPercent: number;
  qty: number;
  subtotal: number;
  productType?: 'QUICK_COMMERCE' | 'ECOMMERCE' | string;
  fulfillmentType?: 'LOCAL_DELIVERY' | 'COURIER_SHIPPING' | string;
  isWholesale?: boolean;
  wholesalePrice?: number;
  wholesaleMinimumQuantity?: number;
  ownerType?: 'PLATFORM' | 'VENDOR';
  billingEntityName?: string;
  billingEntityGstin?: string;
  promotion?: {
    freeQuantity?: number;
    promoDiscount?: number;
    sellerFundedDiscount?: number;
    platformFundedDiscount?: number;
  } | null;
}

export interface DeliveryAddress {
  name: string;
  phone: string;
  address: string;
  city: string;
  state: string;
  pincode: string;
  latitude?: number;
  longitude?: number;
}

export interface OrderDetail {
  id: string;
  orderNumber?: string;
  invoiceNumber: string;
  orderDate: string;
  deliveryDate: string;
  timeSlot: string;
  status: string;
  parentStatus?: string;
  fulfillmentStatus?: string;
  customerName: string;
  customerEmail: string;
  customerPhone: string;
  deliveryBoyName: string;
  deliveryBoyPhone: string;
  items: OrderItem[];
  subtotal: number;
  tax: number;
  grandTotal: number;
  shipping?: number;
  firstOrderFreeShippingApplied?: boolean;
  normalShippingAmount?: number;
  shippingDiscount?: number;
  platformFee?: number;
  smallCartFee?: number;
  /** COD charge (courier COD orders), part of total. */
  codCharge?: number;
  tipAmount?: number;
  giftPackagingFee?: number;
  discount?: number;
  promotionDiscount?: number;
  couponDiscount?: number;
  sellerFundedPromotionDiscount?: number;
  appliedPromotions?: { label?: string; title?: string; discount?: number }[];
  couponCode?: string;
  orderTotal?: number;
  orderGrandTotal?: number;
  orderSubtotal?: number;
  paymentMethod: string;
  paymentStatus: string;
  codPaidToAdminAt?: string | null;
  cancellationReason?: string;
  cancelledAt?: string;
  courierCodStatus?: {
    status: 'PENDING_REMITTANCE' | 'REMITTED' | 'CANCELLED' | string;
    remittedAt?: string;
    codAmount?: number;
  } | null;
  deliveryAddress: DeliveryAddress;
  /** "Sold by" seller details printed on the invoice. */
  sellerDetails?: {
    storeName: string;
    address: string;
    phone: string;
    email: string;
    gstin: string;
    fssaiLicNo: string;
  };
  deliveryOption?: 'Instant' | 'Standard' | 'Courier';
  deliverySelections?: Record<string, string>;
  deliveryPreference?: 'Self' | 'Admin' | string;
  orderType?: 'QUICK_COMMERCE' | 'ECOMMERCE' | 'MIXED';
  fulfillmentGroups?: any[];
  trackingNumber?: string;
  hasQcItems?: boolean;
  hasEcomItems?: boolean;
  requiresLocalDelivery?: boolean;
  invoiceChannel?: 'QUICK_COMMERCE' | 'ECOMMERCE';
  taxIncluded?: number;
}

export interface AvailableDeliveryPartner {
  _id: string;
  name: string;
  mobile: string;
  email?: string;
  vehicleNumber?: string;
  vehicleType?: string;
  profileImage?: string;
  isOnline: boolean;
  available: string;
  status: string;
  distanceKm?: number | null;
  isBusy?: boolean;
  activeOrdersCount?: number;
}

/** Why online riders were left out of the available list (sent beside data). */
export interface RiderAvailabilityMeta {
  originLabel: string | null;
  radiusKm: number | null;
  onlineCount: number;
  hiddenNoLocationCount: number;
  hiddenOutOfRangeCount: number;
}

export type AvailableDeliveryPartnersResponse = ApiResponse<AvailableDeliveryPartner[]> & {
  meta?: RiderAvailabilityMeta;
};

export interface UpdateOrderStatusData {
  status: 'Accepted' | 'Processed' | 'Shipped' | 'On the way' | 'Out for Delivery' | 'Delivered' | 'Cancelled' | 'Rejected';
  deliveryPreference?: 'Self' | 'Admin';
  deliveryBoyId?: string;
}

export interface GetOrdersParams {
  dateFrom?: string;
  dateTo?: string;
  status?: string;
  paymentStatus?: string;
  paymentMethod?: string;
  search?: string;
  channel?: 'QUICK_COMMERCE' | 'ECOMMERCE';
  page?: number;
  limit?: number;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
}

export interface SellerOrdersStats {
  totalCount: number;
  pendingCount: number;
  activeCount: number;
  deliveredCount: number;
  totalRevenue: number;
}

export interface GetOrdersApiResponse extends ApiResponse<Order[]> {
  stats?: SellerOrdersStats;
  pagination?: {
    page: number;
    limit: number;
    total: number;
    pages: number;
  };
}

export interface PaginatedResponse<T> {
  data: T[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    pages: number;
  };
}

/**
 * Get orders with filters
 */
export const getOrders = async (params?: GetOrdersParams): Promise<GetOrdersApiResponse> => {
  const response = await api.get<GetOrdersApiResponse>('/orders', { params });
  return response.data;
};

/**
 * Get pending order alerts that require seller action (persists across refresh).
 */
export const getPendingOrderAlerts = async (): Promise<ApiResponse<any[]>> => {
  const response = await api.get('/orders/pending-alerts');
  return response.data;
};

/**
 * Get order by ID
 */
export const getOrderById = async (
  id: string,
  channel?: 'QUICK_COMMERCE' | 'ECOMMERCE',
): Promise<ApiResponse<OrderDetail>> => {
  const response = await api.get<ApiResponse<OrderDetail>>(`/orders/${id}`, {
    params: channel ? { channel } : undefined,
  });
  return response.data;
};

/**
 * Update order status
 */
export const updateOrderStatus = async (id: string, data: UpdateOrderStatusData): Promise<ApiResponse<{ id: string; status: string }>> => {
  const response = await api.patch<ApiResponse<{ id: string; status: string }>>(`/orders/${id}/status`, data);
  return response.data;
};

/**
 * Get available delivery partners for an order (Seller Assignment)
 */
export const getAvailableDeliveryPartners = async (orderId: string): Promise<AvailableDeliveryPartnersResponse> => {
  const response = await api.get<AvailableDeliveryPartnersResponse>(`/orders/${orderId}/available-delivery-partners`);
  return response.data;
};

/**
 * Assign delivery partner to order by Seller (Manual Assignment)
 */
export const assignDeliveryBoySeller = async (orderId: string, deliveryBoyId: string): Promise<ApiResponse<any>> => {
  const response = await api.patch<ApiResponse<any>>(`/orders/${orderId}/assign-delivery`, { deliveryBoyId });
  return response.data;
};

/**
 * COD breakdown for seller (admin share to pay, your earning, Self Assign note)
 */
export interface SellerCODBreakdown {
  orderId: string;
  orderNumber: string;
  paymentMethod?: string;
  /** R-12: everything below is scoped to the requesting seller's own items only */
  yourItemsTotal: number;
  gstIncluded: number;
  taxableValue: number;
  yourCommission: number;
  yourEarning: number;
  settlement?: { pending: number; onHold: number; paid: number; cancelled: number; holdUntil?: string };
  /** @deprecated same as yourCommission (kept for older screens) */
  adminProductCommission: number;
  /** @deprecated same as yourCommission (kept for older screens) */
  totalAdminEarning: number;
  note?: string;
}

export const getOrderCODBreakdown = async (id: string): Promise<ApiResponse<SellerCODBreakdown>> => {
  const response = await api.get<ApiResponse<SellerCODBreakdown>>(`/orders/${id}/cod-breakdown`);
  return response.data;
};

/** Earning breakdown for any order (COD or Online): your earning, admin commission, delivery (Self = you get delivery) */
export interface SellerEarningBreakdown {
  orderId: string;
  orderNumber: string;
  paymentMethod?: string;
  /** R-12: everything below is scoped to the requesting seller's own items only */
  yourItemsTotal: number;
  gstIncluded: number;
  taxableValue: number;
  yourCommission: number;
  yourEarning: number;
  settlement?: { pending: number; onHold: number; paid: number; cancelled: number; holdUntil?: string };
  /** @deprecated same as yourCommission (kept for older screens) */
  adminProductCommission: number;
  /** @deprecated same as yourCommission (kept for older screens) */
  totalAdminEarning: number;
  note?: string;
}

export const getOrderEarningBreakdown = async (id: string): Promise<ApiResponse<SellerEarningBreakdown>> => {
  const response = await api.get<ApiResponse<SellerEarningBreakdown>>(`/orders/${id}/earning-breakdown`);
  return response.data;
};

/** Settlement page: list of seller's orders with breakdown */
export interface SettlementOrderItem {
  order: {
    _id: string;
    orderNumber: string;
    orderDate: string;
    paymentMethod: string;
    total: number;
    shipping?: number;
    deliveryPreference?: string;
    status: string;
  };
  codBreakdown: SellerCODBreakdown | null;
}

export const getSettlementOrders = async (params?: {
  page?: number;
  limit?: number;
  paymentMethod?: string;
  settlementStatus?: 'pending' | 'settled' | 'all';
}): Promise<
  ApiResponse<{
    orders: SettlementOrderItem[];
    total: number;
    page: number;
    limit: number;
    pages: number;
  }>
> => {
  const response = await api.get("/orders/settlement", { params });
  return response.data;
};

/** Seller marks COD as paid to admin (order leaves pending settlement list) */
export const markOrderCODPaid = async (orderId: string): Promise<ApiResponse<{ orderId: string; codPaidToAdminAt: string }>> => {
  const response = await api.patch<ApiResponse<{ orderId: string; codPaidToAdminAt: string }>>(`/orders/${orderId}/mark-cod-paid`);
  return response.data;
};

export interface ShippingLabelItem {
  productName: string;
  quantity: number;
  variant?: string;
  unitPrice?: number;
}

export interface ShippingLabelData {
  groupId: string;
  channel: 'QUICK_COMMERCE' | 'ECOMMERCE';
  type: 'INTERNAL_THERMAL' | 'OFFICIAL_COURIER';
  status: string;
  orderNumber: string;
  packageIndex: number;
  totalPackages: number;
  customerName: string;
  customerPhone?: string;
  deliveryAddress: any;
  isPlatformPickup?: boolean;
  pickupStoreName?: string;
  pickupAddress?: string;
  deliveryOption?: string;
  deliveryBoy?: { name?: string; mobile?: string } | null;
  deliveryOtp?: string | null;
  paymentMethod?: string;
  paymentStatus?: string;
  isCod?: boolean;
  codAmount?: number;
  barcodeValue?: string;
  items: ShippingLabelItem[];
  itemCount?: number;
  orderDate?: string;
  available?: boolean;
  awbNumber?: string;
  shipmentId?: string;
  carrier?: string;
  trackingUrl?: string;
  labelUrl?: string;
  reason?: string;
}

export interface ShippingLabelResponse {
  orderId: string;
  orderNumber: string;
  isMixedOrder: boolean;
  labels: ShippingLabelData[];
}

/** Get shipping labels for an order (4x6 QC thermal or official Ecommerce courier) */
export const getOrderShippingLabel = async (
  orderId: string,
  params?: { groupId?: string; channel?: string }
): Promise<ApiResponse<ShippingLabelResponse>> => {
  const response = await api.get<ApiResponse<ShippingLabelResponse>>(`/orders/${orderId}/shipping-label`, { params });
  return response.data;
};

export interface SellerOrderTrackingResponse {
  orderId: string;
  orderNumber: string;
  status: string;
  deliveryAddress: {
    address?: string;
    city?: string;
    latitude?: number;
    longitude?: number;
  };
  store: { lat: number; lng: number } | null;
  deliveryBoy: {
    _id: string;
    name: string;
    mobile?: string;
    location?: { type?: string; coordinates?: [number, number] };
    updatedAt?: string;
  } | null;
}

/** Get live rider GPS tracking for a seller's Quick Commerce order */
export const getSellerOrderTracking = async (
  orderId: string
): Promise<ApiResponse<SellerOrderTrackingResponse>> => {
  const response = await api.get<ApiResponse<SellerOrderTrackingResponse>>(`/orders/${orderId}/tracking`);
  return response.data;
};

export type SellerCourierStage =
  | 'awaiting_pickup'
  | 'in_transit'
  | 'not_booked'
  | 'delivered'
  | 'rto'
  | 'cancelled'
  | 'test';

export type SellerNotBookedReason =
  | 'awaiting_payment'
  | 'awaiting_seller'
  | 'booking_failed'
  | 'accepted_not_booked';

export interface SellerCourierShipmentRow {
  orderId: string;
  orderNumber: string;
  orderStatus: string;
  paymentMethod: string;
  paymentStatus: string;
  total: number;
  customerName?: string;
  customerPhone?: string;
  createdAt: string;
  groupId: string;
  groupStatus: string;
  carrier?: string;
  awbNumber?: string;
  trackingUrl?: string;
  externalOrderId?: string;
  shipmentId?: string;
  carrierStatus?: string;
  lastError?: string;
  codAmount?: number;
  stage: SellerCourierStage;
  notBookedReason?: SellerNotBookedReason | null;
  orderClosedButShipmentLive?: boolean;
  courierCancelFailed?: boolean;
  cancelRequestFailedAt?: string;
  cancelRequestError?: string;
}

export interface SellerCourierShipmentsResponse {
  rows: SellerCourierShipmentRow[];
  counts: Record<SellerCourierStage, number>;
  warnings: number;
  pagination: { page: number; limit: number; total: number; pages: number };
}

/** Seller-scoped Courier (Shiprocket) shipments list, matching Admin's Courier Shipments stages */
export const getSellerCourierShipments = async (params: {
  stage?: SellerCourierStage | 'all';
  page?: number;
  limit?: number;
  search?: string;
}): Promise<ApiResponse<SellerCourierShipmentsResponse>> => {
  const response = await api.get<ApiResponse<SellerCourierShipmentsResponse>>('/orders/courier-shipments', { params });
  return response.data;
};

/** Retry Shiprocket booking for an unbooked / failed seller courier group */
export const retrySellerCourierShipment = async (
  orderId: string,
  groupId?: string
): Promise<ApiResponse<{ groupId: string; awbNumber?: string; externalOrderId?: string }>> => {
  const response = await api.post<ApiResponse<{ groupId: string; awbNumber?: string; externalOrderId?: string }>>(
    `/orders/${orderId}/retry-shipment`,
    groupId ? { groupId } : {}
  );
  return response.data;
};

/** Sync or cancel a closed order's Shiprocket shipment for a seller */
export const syncSellerCourierShipment = async (
  orderId: string,
  groupId?: string
): Promise<ApiResponse<void>> => {
  const response = await api.post<ApiResponse<void>>(
    `/orders/${orderId}/sync-shipment`,
    groupId ? { groupId } : {}
  );
  return response.data;
};
