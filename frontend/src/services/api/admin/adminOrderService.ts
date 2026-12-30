import api from "../config";
import type { ShippingLabelResponse } from "../orderService";

import { ApiResponse } from "./types";
import type { AvailableDeliveryPartner, AvailableDeliveryPartnersResponse } from "../orderService";
export type { AvailableDeliveryPartner };

export interface OrderItem {
  _id: string;
  order: string;
  product: string | { productName: string; mainImage?: string };
  seller: string | { sellerName: string; storeName: string };
  productName: string;
  productImage?: string;
  sku?: string;
  unitPrice: number;
  quantity: number;
  total: number;
  variation?: string;
  status: "Pending" | "Shipped" | "Delivered" | "Cancelled" | "Returned";
}

export interface DeliveryAddress {
  address: string;
  city: string;
  state?: string;
  pincode: string;
  landmark?: string;
  latitude?: number;
  longitude?: number;
}

export interface Order {
  _id: string;
  orderNumber: string;
  orderDate: string;
  customer: string | { name: string; email: string; phone: string };
  customerName: string;
  customerEmail: string;
  customerPhone: string;
  deliveryAddress: DeliveryAddress;
  items: string[] | OrderItem[];
  subtotal: number;
  tax: number;
  shipping: number;
  discount: number;
  couponCode?: string;
  total: number;
  paymentMethod: string;
  paymentStatus: "Pending" | "Paid" | "Failed" | "Refunded";
  paymentId?: string;
  codPaidToAdminAt?: string | null;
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
  deliveryOption?: "Instant" | "Standard";
  deliveryPreference?: "Self" | "Admin";
  deliveryBoy?:
  | string
  | { _id: string; name: string; mobile: string; email?: string };
  deliveryBoyStatus?:
  | "Assigned"
  | "Picked Up"
  | "In Transit"
  | "Delivered"
  | "Failed";
  assignedAt?: string;
  trackingNumber?: string;
  estimatedDeliveryDate?: string;
  deliveredAt?: string;
  adminNotes?: string;
  customerNotes?: string;
  cancellationReason?: string;
  cancelledAt?: string;
  cancelledBy?: string | { firstName: string; lastName: string };
  createdAt?: string;
  updatedAt?: string;
  fulfillmentGroups?: OrderFulfillmentGroup[];
}

export interface CourierSellerInfo {
  _id: string;
  storeName?: string;
  sellerName?: string;
  isPlatform?: boolean;
  pickupCity?: string;
  pickupPincode?: string;
  pickupLocationName?: string;
  shippingConfig?: {
    pickupCity?: string;
    pickupPincode?: string;
    shiprocketPickupLocationName?: string;
  };
}

export interface OrderFulfillmentGroup {
  groupId: string;
  fulfillmentType: "LOCAL_DELIVERY" | "COURIER_SHIPPING" | "THIRD_PARTY_API";
  status: string;
  seller?: string | CourierSellerInfo;
  items?: string[];
  shippingDetails?: {
    carrier?: string;
    awbNumber?: string;
    trackingNumber?: string;
    trackingUrl?: string;
    shippedAt?: string;
    estimatedDelivery?: string;
  };
  thirdPartyOrderDetails?: {
    providerId?: string;
    externalOrderId?: string;
    shipmentId?: string;
    status?: string;
    lastError?: string;
    idempotencyKey?: string;
    codAmount?: number;
    cancelRequestFailedAt?: string;
    cancelRequestError?: string;
  };
  subtotal?: number;
  shippingFee?: number;
}

export type CourierShipmentStage =
  | "awaiting_pickup"
  | "in_transit"
  | "not_booked"
  | "delivered"
  | "rto"
  | "cancelled"
  | "test";

export type CourierNotBookedReason =
  | "awaiting_payment"
  | "awaiting_seller"
  | "booking_failed"
  | "accepted_not_booked";

export interface CourierShipmentRow {
  orderId: string;
  orderNumber: string;
  orderStatus: string;
  orderType?: string;
  paymentMethod?: string;
  paymentStatus?: string;
  total?: number;
  customerName?: string;
  customerPhone?: string;
  createdAt: string;
  groupId: string;
  groupStatus: string;
  groupTotal?: number;
  carrier?: string;
  awbNumber?: string;
  trackingUrl?: string;
  shippedAt?: string;
  estimatedDelivery?: string;
  externalOrderId?: string;
  shipmentId?: string;
  carrierStatus?: string;
  lastError?: string;
  codAmount?: number;
  booked: boolean;
  isTest: boolean;
  providerId?: string;
  notBookedReason: CourierNotBookedReason | null;
  stage: CourierShipmentStage;
  orderClosedButShipmentLive: boolean;
  courierCancelFailed: boolean;
  needsCourierCancel: boolean;
  cancelRequestFailedAt?: string;
  cancelRequestError?: string;
  seller: CourierSellerInfo | null;
}

export interface CourierShipmentsResponse {
  rows: CourierShipmentRow[];
  counts: Record<CourierShipmentStage, number>;
  warnings: number;
  pagination: { page: number; limit: number; total: number; pages: number };
}

/**
 * Courier (Shiprocket) bookings — one row per courier shipment, filtered by stage.
 */
export const getCourierShipments = async (params: {
  stage?: CourierShipmentStage | "all";
  page?: number;
  limit?: number;
  search?: string;
}): Promise<ApiResponse<CourierShipmentsResponse>> => {
  const response = await api.get<ApiResponse<CourierShipmentsResponse>>("/admin/courier-shipments", { params });
  return response.data;
};

/**
 * Cancel a closed order's stuck Shiprocket booking (or sync if already cancelled at Shiprocket).
 */
export const cancelOrSyncCourierShipment = async (
  orderId: string,
  groupId: string
): Promise<ApiResponse<void>> => {
  const response = await api.post<ApiResponse<void>>(
    `/admin/courier-shipments/${orderId}/${encodeURIComponent(groupId)}/cancel-sync`
  );
  return response.data;
};

export interface GetOrdersParams {
  page?: number;
  limit?: number;
  status?: string;
  paymentStatus?: string;
  seller?: string;
  dateFrom?: string;
  dateTo?: string;
  search?: string;
  /** "online" = app/web orders, "offline" = POS / in-store sales */
  channel?: "online" | "offline";
}

export interface OrderListStats {
  totalCount: number;
  totalRevenue: number;
  deliveredCount: number;
  inProgressCount: number;
}

export interface UpdateOrderStatusData {
  status: string;
  adminNotes?: string;
  fulfillmentScope?: "PLATFORM_QC";
}

export interface AssignDeliveryBoyData {
  deliveryBoyId: string;
}

export interface ReturnRequest {
  _id: string;
  order: string | Order;
  orderItem: string | OrderItem;
  customer: string | { name: string; email: string; phone: string };
  reason: string;
  description?: string;
  status: "Pending" | "Approved" | "Rejected" | "Processing" | "Completed";
  quantity: number;
  images?: string[];
  processedBy?: string;
  processedAt?: string;
  rejectionReason?: string;
  pickupScheduled?: string;
  pickupCompleted?: string;
  refundAmount?: number;
  refundId?: string;
}

export interface ProcessReturnRequestData {
  status: "Approved" | "Rejected" | "Processing" | "Completed";
  rejectionReason?: string;
  refundAmount?: number;
}

export interface ExportOrdersParams {
  status?: string;
  dateFrom?: string;
  dateTo?: string;
}

/**
 * Get all orders
 */
export const getAllOrders = async (
  params?: GetOrdersParams,
): Promise<ApiResponse<Order[]> & { stats?: OrderListStats }> => {
  const response = await api.get<ApiResponse<Order[]> & { stats?: OrderListStats }>("/admin/orders", {
    params,
  });
  return response.data;
};

/**
 * Get orders by status
 */
export const getOrdersByStatus = async (
  status: string,
  params?: { page?: number; limit?: number; search?: string; dateFrom?: string; dateTo?: string; seller?: string },
): Promise<ApiResponse<Order[]>> => {
  const response = await api.get<ApiResponse<Order[]>>(
    `/admin/orders/status/${status}`,
    { params },
  );
  return response.data;
};

/**
 * Get order by ID
 */
export const getOrderById = async (id: string): Promise<ApiResponse<Order>> => {
  const response = await api.get<ApiResponse<Order>>(`/admin/orders/${id}`);
  return response.data;
};

/**
 * COD order breakdown (admin earning, seller earnings, delivery boy / Self Assign)
 */
export interface CODBreakdown {
  orderId: string;
  orderNumber: string;
  productCost: number;
  adminProductCommission: number;
  sellerEarningsList: { sellerId: string; amount: number }[];
  platformFee: number;
  totalDeliveryCharge: number;
  deliveryBoyCommission: number;
  adminDeliveryCommission: number;
  totalAdminEarning: number;
  totalOrderAmount: number;
  amountDeliveryBoyOwesAdmin: number;
  isSelfAssign?: boolean;
  note?: string;
}

export const getOrderCODBreakdown = async (
  id: string,
): Promise<ApiResponse<CODBreakdown>> => {
  const response = await api.get<ApiResponse<CODBreakdown>>(
    `/admin/orders/${id}/cod-breakdown`,
  );
  return response.data;
};

/** Earning breakdown for any order (COD or Online): admin, sellers, delivery split */
export interface EarningBreakdown {
  orderId: string;
  orderNumber: string;
  productCost: number;
  adminProductCommission: number;
  sellerEarningsList: { sellerId: string; amount: number; sellerName?: string; isPlatform?: boolean }[];
  platformFee: number;
  smallCartFee?: number;
  codCharge?: number;
  totalDeliveryCharge: number;
  deliveryBoyCommission: number;
  adminDeliveryCommission: number;
  totalAdminEarning: number;
  totalOrderAmount: number;
  amountDeliveryBoyOwesAdmin: number;
  isSelfAssign?: boolean;
  deliveryBoyId?: string;
  deliveryDistanceKm?: number;
  note?: string;
}

export const getOrderEarningBreakdown = async (
  id: string,
): Promise<ApiResponse<EarningBreakdown>> => {
  const response = await api.get<ApiResponse<EarningBreakdown>>(
    `/admin/orders/${id}/earning-breakdown`,
  );
  return response.data;
};

/** Shipping cost recovery: customer shipping + COD charge vs Shiprocket freight + COD fee. */
export interface ShippingRecoveryShipment {
  groupId: string;
  status?: string;
  awbNumber?: string;
  courierName?: string;
  booked: boolean;
  shippingCollected: number;
  carrierChargesAvailable: boolean;
  carrierFreight: number;
  carrierCodFee: number;
  carrierTotal: number;
  zone?: string;
  appliedWeightKg?: number;
  fetchedAt?: string;
}

export interface ShippingRecovery {
  paymentMethod: string;
  productSubtotal: number;
  courierShippingCollected: number;
  codChargeCollected: number;
  totalCollected: number;
  carrierFreight: number;
  carrierCodFee: number;
  totalShippingCost: number;
  /** Collected − cost (negative = loss). Null until all booked shipments have carrier charges. */
  difference: number | null;
  recoveryPercent: number | null;
  chargesPending: boolean;
  shipments: ShippingRecoveryShipment[];
}

export const getOrderShippingRecovery = async (id: string): Promise<ApiResponse<ShippingRecovery>> => {
  const response = await api.get<ApiResponse<ShippingRecovery>>(`/admin/orders/${id}/shipping-recovery`);
  return response.data;
};

export const refreshOrderShippingRecovery = async (id: string): Promise<ApiResponse<ShippingRecovery>> => {
  const response = await api.post<ApiResponse<ShippingRecovery>>(`/admin/orders/${id}/shipping-recovery/refresh`);
  return response.data;
};

/** Settlement page: list of orders with breakdown */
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
    deliveryBoy?: { name: string; mobile: string };
  };
  codBreakdown: CODBreakdown | null;
}

export const getSettlementOrders = async (params?: {
  page?: number;
  limit?: number;
  paymentMethod?: string;
}): Promise<
  ApiResponse<{
    orders: SettlementOrderItem[];
    total: number;
    page: number;
    limit: number;
    pages: number;
  }>
> => {
  const response = await api.get("/admin/settlement", { params });
  return response.data;
};

/**
 * Mark COD as received from seller/delivery (order will leave seller settlement pending list)
 */
export const markOrderCODPaid = async (
  id: string,
): Promise<ApiResponse<{ orderId: string; codPaidToAdminAt: string }>> => {
  const response = await api.patch(
    `/admin/orders/${id}/mark-cod-paid`,
  );
  return response.data;
};

/**
 * Update order status
 */
export const updateOrderStatus = async (
  id: string,
  data: UpdateOrderStatusData,
): Promise<ApiResponse<Order>> => {
  const response = await api.patch<ApiResponse<Order>>(
    `/admin/orders/${id}/status`,
    data,
  );
  return response.data;
};

/**
 * Assign delivery boy to order
 */
export const assignDeliveryBoy = async (
  id: string,
  data: AssignDeliveryBoyData,
): Promise<ApiResponse<Order>> => {
  const response = await api.patch<ApiResponse<Order>>(
    `/admin/orders/${id}/assign-delivery`,
    data,
  );
  return response.data;
};

/**
 * Process return request
 */
export const processReturnRequest = async (
  id: string,
  data: ProcessReturnRequestData,
): Promise<ApiResponse<ReturnRequest>> => {
  const response = await api.patch<ApiResponse<ReturnRequest>>(
    `/admin/returns/${id}/process`,
    data,
  );
  return response.data;
};

/**
 * Export orders to CSV
 */
export const exportOrders = async (
  params?: ExportOrdersParams,
): Promise<Blob> => {
  const response = await api.get("/admin/orders/export/csv", {
    params,
    responseType: "blob",
  });
  return response.data;
};

/**
 * Get pending order alerts for Admin (Platform QC orders requiring action)
 */
export const getPendingOrderAlerts = async (): Promise<ApiResponse<any[]>> => {
  const response = await api.get<ApiResponse<any[]>>("/admin/orders/pending-alerts");
  return response.data;
};

/**
 * Get available delivery partners for Admin (Platform QC orders)
 */
export const getAvailableDeliveryPartners = async (
  orderId: string,
): Promise<AvailableDeliveryPartnersResponse> => {
  const response = await api.get<AvailableDeliveryPartnersResponse>(
    `/admin/orders/${orderId}/available-delivery-partners`,
  );
  return response.data;
};

/**
 * Assign delivery boy to order (Admin manual assignment)
 */
export const assignDeliveryBoyAdmin = async (
  orderId: string,
  deliveryBoyId: string,
): Promise<ApiResponse<any>> => {
  const response = await api.patch<ApiResponse<any>>(
    `/admin/orders/${orderId}/assign-delivery`,
    { deliveryBoyId },
  );
  return response.data;
};

/**
 * Get 4x6 / official courier shipping labels for an order (Admin access)
 */
export const getAdminOrderShippingLabel = async (
  orderId: string,
): Promise<ApiResponse<ShippingLabelResponse>> => {
  const response = await api.get<ApiResponse<ShippingLabelResponse>>(
    `/admin/orders/${orderId}/shipping-label`,
  );
  return response.data;
};
