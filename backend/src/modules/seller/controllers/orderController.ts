import { Request, Response } from "express";
import mongoose from "mongoose";
import Order from "../../../models/Order";
import OrderItem from "../../../models/OrderItem";
import Product from "../../../models/Product";
import { applySellerItemChannelFilter } from "../../../utils/sellerChannelItemFilter";
import Seller from "../../../models/Seller";
import { asyncHandler } from "../../../utils/asyncHandler";
import { resolveAuthorizedSellerChannel } from "../../../utils/sellerChannelHelper";
import { recomputeOrderFulfillment } from "../../../services/orderFulfillmentOrchestrator";
import { cancelCourierShipmentsForOrder, isCourierGroupPastPickup } from "../../../services/shipping/shippingService";
import { settleCancelledOrderItems } from "../../../services/orderPartCancellationService";
import { Server as SocketIOServer } from "socket.io";
import { buildSellerOrderEarning } from "../../../services/sellerSettlementService";
import { getSellerPendingOrderAlerts } from "../../../services/orderAlertService";
import { buildSellerInvoiceScope, isSellerInvoiceChannel } from "../../../utils/sellerInvoiceScoping";
import { getChannelFulfillmentStatus } from "../../../utils/fulfillmentStatus";
import { validateOrderStatusTransition } from "../../../services/orderStatusTransitionService";
import {
  getAvailableDeliveryPartnersForOrder,
  assignDeliveryPartnerToOrder,
} from "../../../services/orderDeliveryAssignmentService";

/**
 * Get pending order alerts that require seller action (survives page refresh).
 */
export const getPendingOrderAlerts = asyncHandler(
  async (req: Request, res: Response) => {
    const sellerId = (req as any).user.userId;
    const alerts = await getSellerPendingOrderAlerts(sellerId);

    return res.status(200).json({
      success: true,
      data: alerts,
    });
  },
);

/**
 * Get seller's orders with filters, sorting, and pagination
 */
export const getOrders = asyncHandler(async (req: Request, res: Response) => {
  const sellerId = (req as any).user.userId;
  const {
    dateFrom,
    dateTo,
    status,
    paymentStatus,
    paymentMethod,
    search,
    channel,
    page = "1",
    limit = "10",
    sortBy = "orderDate",
    sortOrder = "desc",
  } = req.query;

  // Authoritatively validate requested channel against seller.vendorType
  const resolution = await resolveAuthorizedSellerChannel(sellerId, channel as string);
  if (resolution.error) {
    return res.status(resolution.statusCode || 400).json({
      success: false,
      message: resolution.error,
    });
  }

  const { activeChannel } = resolution.data!;

  // Channel by the item's checkout snapshot, so orders for deleted/changed products stay visible
  const itemFilter: any = await applySellerItemChannelFilter({ seller: sellerId }, sellerId, activeChannel);

  // Find all order IDs that contain items from this seller matching the active channel
  const orderItems = await OrderItem.find(itemFilter).distinct(
    "order",
  );

  // Build query - filter by orders containing this seller's items
  const query: any = { _id: { $in: orderItems }, status: { $ne: "Pending" } };

  // Date range filter (also handle end-of-day when time component is omitted)
  if (dateFrom || dateTo) {
    const orderDateFilter: Record<string, Date> = {};
    if (dateFrom) {
      const from = new Date(dateFrom as string);
      if (!isNaN(from.getTime())) {
        orderDateFilter.$gte = from;
      }
    }
    if (dateTo) {
      const to = new Date(dateTo as string);
      if (!isNaN(to.getTime())) {
        if (!/T\d{2}:/.test(String(dateTo))) {
          to.setHours(23, 59, 59, 999);
        }
        orderDateFilter.$lte = to;
      }
    }
    if (Object.keys(orderDateFilter).length > 0) {
      query.orderDate = orderDateFilter;
    }
  }

  if (paymentStatus && paymentStatus !== "All") {
    query.paymentStatus = paymentStatus;
  }
  if (paymentMethod && paymentMethod !== "All") {
    query.paymentMethod = paymentMethod;
  }

  // Status filter
  if (status && status !== "All Status" && status !== "All") {
    if (status === "Tracking") {
      if (activeChannel === "ECOMMERCE") {
        // Ecommerce courier shipment tracking (orders in transit/shipped/processed/accepted)
        query.status = {
          $in: ["Accepted", "Processed", "Processing", "Shipped", "On the way", "Out for Delivery"],
        };
      } else {
        // Quick Commerce local delivery partner tracking
        query.$or = [
          { deliveryBoy: { $exists: true, $ne: null } },
          { "fulfillmentGroups.deliveryBoy": { $exists: true, $ne: null } },
        ];
        query.status = {
          $nin: ["Delivered", "Cancelled", "Rejected", "Returned"],
        };
      }
    } else {
      const statusMapping: Record<string, string> = {
        Pending: "Pending",
        Received: "Received",
        Accepted: "Accepted",
        Processed: "Processed",
        Shipped: "Shipped",
        "On the way": "On the way",
        "Out for Delivery": "Out for Delivery",
        Delivered: "Delivered",
        Cancelled: "Cancelled",
        Rejected: "Rejected",
        Returned: "Returned",
      };
      query.status = statusMapping[status as string] || status;
    }
  }

  // Search filter
  if (search) {
    const escaped = String(search).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    query.$and = query.$and || [];
    query.$and.push({
      $or: [
        { orderNumber: { $regex: escaped, $options: "i" } },
        { invoiceNumber: { $regex: escaped, $options: "i" } },
        { trackingNumber: { $regex: escaped, $options: "i" } },
        { "fulfillmentGroups.shippingDetails.awbNumber": { $regex: escaped, $options: "i" } },
        { "fulfillmentGroups.shippingDetails.trackingNumber": { $regex: escaped, $options: "i" } },
        { "fulfillmentGroups.thirdPartyOrderDetails.externalOrderId": { $regex: escaped, $options: "i" } },
        { "deliveryAddress.name": { $regex: escaped, $options: "i" } },
        { "deliveryAddress.phone": { $regex: escaped, $options: "i" } },
      ],
    });
  }

  // Pagination (clamp safely against NaN or non-positive values)
  const pageNum = Math.max(1, parseInt(String(page || "1"), 10) || 1);
  const limitNum = Math.min(10000, Math.max(1, parseInt(String(limit || "10"), 10) || 10));
  const skip = (pageNum - 1) * limitNum;

  // Sort (map UI keys to actual Order schema fields)
  const sortFieldMap: Record<string, string> = {
    orderId: "orderNumber",
    deliveryDate: "estimatedDeliveryDate",
    orderDate: "orderDate",
    status: "status",
    amount: "total",
    customerName: "customerName",
    deliveryBoyName: "deliveryBoy",
  };
  const resolvedSortField = sortFieldMap[String(sortBy || "orderDate")] || String(sortBy || "orderDate");
  const sort: any = {
    [resolvedSortField]: sortOrder === "asc" ? 1 : -1,
  };

  // Get orders with populated customer and delivery info
  const orders = await Order.find(query)
    .populate("customer", "name email phone")
    .populate("deliveryBoy", "name mobile")
    .sort(sort)
    .skip(skip)
    .limit(limitNum);

  // Get total count for pagination
  const total = await Order.countDocuments(query);

  // Format response for frontend - scoped strictly to this authenticated seller's items & groups
  const orderIds = orders.map((o) => o._id);
  const allSellerItems = await OrderItem.find({
    order: { $in: orderIds },
    seller: sellerId,
  }).populate("product", "productType");

  const itemsByOrderId = new Map<string, any[]>();
  for (const it of allSellerItems) {
    const oId = it.order.toString();
    if (!itemsByOrderId.has(oId)) itemsByOrderId.set(oId, []);
    itemsByOrderId.get(oId)!.push(it);
  }

  const formattedOrders = orders.map((order) => {
    const sellerItemsForOrder = itemsByOrderId.get(order._id.toString()) || [];
    const sellerItemIds = new Set(sellerItemsForOrder.map((it: any) => it._id.toString()));

    const sellerScopedGroups = (order.fulfillmentGroups || []).filter((g: any) => {
      const isOwnSeller = g.seller && g.seller.toString() === sellerId.toString();
      const hasOwnItems = Array.isArray(g.items) && g.items.some((itId: any) => sellerItemIds.has(itId.toString()));
      return isOwnSeller || hasOwnItems;
    });

    let sellerHasQc = false;
    let sellerHasEcom = false;
    for (const it of sellerItemsForOrder) {
      const prod = it.product as any;
      const group = (order.fulfillmentGroups || []).find((g: any) =>
        Array.isArray(g.items) && g.items.some((itId: any) => itId.toString() === it._id.toString())
      );
      const isEcom = group
        ? group.fulfillmentType === 'COURIER_SHIPPING' || group.fulfillmentType === 'THIRD_PARTY_API'
        : (prod?.productType === 'ECOMMERCE' || (order.orderType === 'ECOMMERCE'));
      if (isEcom) {
        sellerHasEcom = true;
      } else {
        sellerHasQc = true;
      }
    }

    const isMixedOrder = sellerHasQc && sellerHasEcom;
    const isPureQc = sellerHasQc && !sellerHasEcom;
    const isPureEcommerce = sellerHasEcom && !sellerHasQc;

    const qcGroup = sellerScopedGroups.find((g: any) => g.fulfillmentType === 'LOCAL_DELIVERY');
    const ecomGroup = sellerScopedGroups.find((g: any) => g.fulfillmentType === 'COURIER_SHIPPING' || g.fulfillmentType === 'THIRD_PARTY_API');

    const qcItemCount = qcGroup?.items?.filter((id: any) => sellerItemIds.has(id.toString())).length || (isPureQc ? sellerItemsForOrder.length : 0);
    const ecomItemCount = ecomGroup?.items?.filter((id: any) => sellerItemIds.has(id.toString())).length || (isPureEcommerce ? sellerItemsForOrder.length : 0);

    const fulfillmentSummary = {
      type: isMixedOrder ? 'MIXED' : isPureQc ? 'QUICK_COMMERCE' : 'ECOMMERCE',
      hasQuickCommerce: sellerHasQc,
      hasEcommerce: sellerHasEcom,
      isMixed: isMixedOrder,
      isPureQc,
      isPureEcommerce,
      quickCommerceItemCount: qcItemCount,
      ecommerceItemCount: ecomItemCount,
      qcStatus: qcGroup?.status,
      ecomStatus: ecomGroup?.status,
    };

    const sellerGrossTotal = sellerItemsForOrder.reduce((sum: number, it: any) => sum + (it.total || 0), 0);
    const sellerFundedPromo = sellerItemsForOrder.reduce(
      (sum: number, it: any) => sum + Math.max(0, Number(it?.promotion?.sellerFundedDiscount) || 0),
      0
    );
    const sellerTotal = Math.max(0, Math.round((sellerGrossTotal - sellerFundedPromo) * 100) / 100);

    return {
      id: order._id,
      orderId: order.orderNumber,
      // Indian date format in India time. The server clock is UTC, so "en-US" without a time
      // zone showed e.g. 11/23/2026 08:34 PM for an order placed at 24/11/2026 02:04 am IST.
      deliveryDate: (order.estimatedDeliveryDate || order.orderDate).toLocaleDateString("en-IN", {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        timeZone: "Asia/Kolkata",
      }),
      orderDate: order.orderDate.toLocaleString("en-IN", {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        timeZone: "Asia/Kolkata",
      }),
      status: order.status === "On the way" ? "On the way" : order.status,
      amount: sellerItemsForOrder.length > 0 ? sellerTotal : order.total,
      orderTotal: order.total,
      customerName: (order.customer as any)?.name || order.customerName || "",
      customerPhone: (order.customer as any)?.phone || order.customerPhone || "",
      deliveryBoyName: sellerHasQc ? ((order.deliveryBoy as any)?.name || (order.deliveryPreference === 'Self' ? 'Self Assign' : "")) : "",
      deliveryBoyPhone: sellerHasQc ? ((order.deliveryBoy as any)?.mobile || "") : "",
      deliveryPreference: sellerHasQc ? order.deliveryPreference : undefined,
      paymentMethod: order.paymentMethod,
      paymentStatus: order.paymentStatus,
      cancellationReason: order.cancellationReason,
      cancelledAt: order.cancelledAt,
      orderType: isMixedOrder ? 'MIXED' : isPureQc ? 'QUICK_COMMERCE' : 'ECOMMERCE',
      parentOrderType: order.orderType,
      trackingNumber: order.trackingNumber || "",
      fulfillmentGroups: sellerScopedGroups,
      fulfillmentSummary,
      hasQcItems: sellerHasQc,
      hasEcomItems: sellerHasEcom,
      requiresLocalDelivery: sellerHasQc,
    };
  });

  // Seller-scoped KPI stats matching channel & base order set
  const baseStatsMatch: any = { _id: { $in: orderItems }, status: { $ne: "Pending" } };
  if (query.orderDate) baseStatsMatch.orderDate = query.orderDate;
  const [statusBuckets, sellerRevenueAgg] = await Promise.all([
    Order.aggregate([
      { $match: baseStatsMatch },
      { $group: { _id: "$status", count: { $sum: 1 } } },
    ]),
    OrderItem.aggregate([
      {
        $match: {
          ...itemFilter,
          seller: new mongoose.Types.ObjectId(String(sellerId)),
          status: { $nin: ["Cancelled", "Returned"] },
          sellerStatus: { $ne: "Rejected" },
        },
      },
      {
        $lookup: {
          from: "orders",
          localField: "order",
          foreignField: "_id",
          as: "ord",
        },
      },
      { $unwind: "$ord" },
      {
        $match: {
          "ord.status": "Delivered",
          ...(query.orderDate ? { "ord.orderDate": query.orderDate } : {}),
        },
      },
      {
        $group: {
          _id: null,
          totalRevenue: {
            $sum: {
              $max: [0, { $subtract: ["$total", { $ifNull: ["$promotion.sellerFundedDiscount", 0] }] }],
            },
          },
        },
      },
    ]),
  ]);

  const bucketMap = new Map<string, number>(statusBuckets.map((b: any) => [String(b._id), Number(b.count || 0)]));
  const totalCount = statusBuckets.reduce((s: number, b: any) => s + Number(b.count || 0), 0);
  const pendingCount = (bucketMap.get("Received") || 0);
  const activeCount =
    (bucketMap.get("Accepted") || 0) +
    (bucketMap.get("Processed") || 0) +
    (bucketMap.get("Shipped") || 0) +
    (bucketMap.get("On the way") || 0) +
    (bucketMap.get("Out for Delivery") || 0);
  const deliveredCount = bucketMap.get("Delivered") || 0;
  const totalRevenue = Math.round((Number(sellerRevenueAgg?.[0]?.totalRevenue || 0)) * 100) / 100;

  return res.status(200).json({
    success: true,
    message: "Orders fetched successfully",
    data: formattedOrders,
    stats: {
      totalCount,
      pendingCount,
      activeCount,
      deliveredCount,
      totalRevenue,
    },
    pagination: {
      page: pageNum,
      limit: limitNum,
      total,
      pages: Math.ceil(total / limitNum),
    },
  });
});

/**
 * Settlement page: list seller's delivered orders with COD breakdown.
 * settlementStatus=pending (default): only orders where COD not yet paid to admin (so list "hat jata hai" after pay).
 * settlementStatus=settled: only COD orders already paid to admin. all: no filter.
 */
export const getSettlementOrders = asyncHandler(
  async (req: Request, res: Response) => {
    const sellerId = (req as any).user.userId;
    const { page = 1, limit = 20, settlementStatus = "pending" } = req.query;
    const orderIds = await OrderItem.find({ seller: sellerId }).distinct("order");
    const query: any = { _id: { $in: orderIds }, status: "Delivered", paymentMethod: "COD" };
    if (settlementStatus === "pending") {
      query.codPaidToAdminAt = null;
    } else if (settlementStatus === "settled") {
      query.codPaidToAdminAt = { $ne: null };
    }
    const skip = (parseInt(page as string) - 1) * parseInt(limit as string);
    const orders = await Order.find(query)
      .select("orderNumber orderDate paymentMethod total shipping deliveryPreference status codPaidToAdminAt")
      .sort({ orderDate: -1 })
      .skip(skip)
      .limit(parseInt(limit as string))
      .lean();
    const total = await Order.countDocuments(query);

    const ordersWithBreakdown = await Promise.all(
      orders.map(async (order: any) => {
        let codBreakdown = null;
        if (order.paymentMethod === "COD") {
          try {
            codBreakdown = await buildSellerOrderEarning(order._id.toString(), sellerId);
          } catch {
            // ignore
          }
        }
        return { order, codBreakdown };
      }),
    );

    return res.status(200).json({
      success: true,
      data: {
        orders: ordersWithBreakdown,
        total,
        page: parseInt(page as string),
        limit: parseInt(limit as string),
        pages: Math.ceil(total / parseInt(limit as string)),
      },
    });
  },
);

/**
 * Helper to resolve Order by either MongoDB _id or orderNumber
 */
const findOrderByIdOrNumber = async (id: string, selectFields?: string) => {
  const isObjectId = mongoose.Types.ObjectId.isValid(id);
  const query = isObjectId ? { $or: [{ _id: id }, { orderNumber: id }] } : { orderNumber: id };
  const q = Order.findOne(query);
  if (selectFields) {
    q.select(selectFields);
  }
  return q;
};

/**
 * Get COD order breakdown for seller (admin commission visible; Self Assign = delivery boy gets nothing)
 */
export const getOrderCODBreakdown = asyncHandler(
  async (req: Request, res: Response) => {
    const sellerId = (req as any).user.userId;
    const { id } = req.params;
    const order = await findOrderByIdOrNumber(id, "paymentMethod deliveryPreference");
    if (!order) {
      return res.status(404).json({ success: false, message: "Order not found" });
    }
    const hasItems = await OrderItem.findOne({ order: order._id, seller: sellerId });
    if (!hasItems) {
      return res.status(404).json({ success: false, message: "Order not found" });
    }
    if (order.paymentMethod !== "COD") {
      return res.status(400).json({
        success: false,
        message: "COD breakdown is only available for COD orders",
      });
    }
    const data = await buildSellerOrderEarning(order._id.toString(), sellerId);
    return res.status(200).json({ success: true, data });
  },
);

/**
 * Get earning breakdown for this order (COD or Online): your earning, admin commission, delivery (Self = you get delivery charge)
 */
export const getOrderEarningBreakdownSeller = asyncHandler(
  async (req: Request, res: Response) => {
    const sellerId = (req as any).user.userId;
    const { id } = req.params;
    const order = await findOrderByIdOrNumber(id);
    if (!order) {
      return res.status(404).json({ success: false, message: "Order not found" });
    }
    const hasItems = await OrderItem.findOne({ order: order._id, seller: sellerId });
    if (!hasItems) {
      return res.status(404).json({ success: false, message: "Order not found" });
    }
    const payload = await buildSellerOrderEarning(order._id.toString(), sellerId);
    return res.status(200).json({ success: true, data: payload });
  },
);

/**
 * Seller marks COD as paid to admin (order will leave pending settlement list)
 */
export const markOrderCODPaidSeller = asyncHandler(
  async (req: Request, res: Response) => {
    const sellerId = (req as any).user.userId;
    const { id } = req.params;
    const order = await findOrderByIdOrNumber(id, "paymentMethod status codPaidToAdminAt");
    if (!order) {
      return res.status(404).json({ success: false, message: "Order not found" });
    }
    const hasItems = await OrderItem.findOne({ order: order._id, seller: sellerId });
    if (!hasItems) {
      return res.status(404).json({ success: false, message: "Order not found" });
    }
    if (order.paymentMethod !== "COD") {
      return res.status(400).json({ success: false, message: "Only COD orders can be marked as paid" });
    }
    if (order.status !== "Delivered") {
      return res.status(400).json({
        success: false,
        message: "Only delivered orders appear in settlement. Mark the order as Delivered first, then you can mark as paid to admin.",
      });
    }
    if (order.codPaidToAdminAt) {
      return res.status(400).json({ success: false, message: "COD for this order is already marked as paid" });
    }
    const fullOrder = await Order.findById(order._id).select("deliveryBoy fulfillmentGroups").lean();
    const hasRider = !!fullOrder?.deliveryBoy ||
      (fullOrder?.fulfillmentGroups || []).some((g: any) => g.fulfillmentType === "LOCAL_DELIVERY" && g.deliveryBoy);
    if (hasRider) {
      return res.status(400).json({
        success: false,
        message: "This order was delivered by an Olovely rider. Rider cash is settled via Cash Collection.",
      });
    }
    order.codPaidToAdminAt = new Date();
    await order.save();
    const { settleUnassignedCod } = await import("../../../services/commissionService");
    const settlement = await settleUnassignedCod(order._id.toString());
    return res.status(200).json({
      success: true,
      message: "Marked as paid to admin. This order will no longer appear in your pending settlement list.",
      data: { orderId: order._id, codPaidToAdminAt: order.codPaidToAdminAt, settlement },
    });
  },
);

/**
 * Get order by ID with populated order items, customer, and delivery info
 */
export const getOrderById = asyncHandler(
  async (req: Request, res: Response) => {
    const sellerId = (req as any).user.userId;
    const { id } = req.params;
    const requestedChannel = req.query.channel;
    if (requestedChannel !== undefined && !isSellerInvoiceChannel(requestedChannel)) {
      return res.status(400).json({
        success: false,
        message: "Invoice channel must be QUICK_COMMERCE or ECOMMERCE",
      });
    }

    // Resolve order document whether id is MongoDB ObjectId or orderNumber (e.g. ORD1789980388371771)
    const isObjectId = mongoose.Types.ObjectId.isValid(id);
    const order = await Order.findOne(
      isObjectId ? { $or: [{ _id: id }, { orderNumber: id }] } : { orderNumber: id }
    )
      .populate("customer", "name email phone")
      .populate("deliveryBoy", "name mobile email")
      .populate("fulfillmentGroups.deliveryBoy", "name mobile email vehicleNumber vehicleType");

    if (!order) {
      return res.status(404).json({
        success: false,
        message: "Order not found",
      });
    }

    // Check if this seller has items in this order using resolved order._id
    const sellerItems = await OrderItem.find({ order: order._id, seller: sellerId })
      .populate("seller", "storeName sellerName taxName taxNumber address city state pincode isPlatform")
      .populate("product");

    if (!sellerItems || sellerItems.length === 0) {
      return res.status(404).json({
        success: false,
        message: "Order not found",
      });
    }

    // Get only this seller's order items
    const invoiceScope = requestedChannel
      ? buildSellerInvoiceScope(sellerItems, order.fulfillmentGroups || [], requestedChannel)
      : null;
    if (requestedChannel && invoiceScope?.items.length === 0) {
      return res.status(404).json({
        success: false,
        message: `No ${requestedChannel === "QUICK_COMMERCE" ? "Quick Commerce" : "Ecommerce"} items found for this seller`,
      });
    }

    const orderItems = invoiceScope?.items || sellerItems;
    const sellerItemIds = new Set(orderItems.map((it) => it._id.toString()));

    // Filter fulfillment groups to ONLY groups containing this seller's items
    const sellerScopedGroups = (invoiceScope?.groups || order.fulfillmentGroups || []).filter((g: any) => {
      const isOwnSeller = g.seller && g.seller.toString() === sellerId.toString();
      const hasOwnItems = Array.isArray(g.items) && g.items.some((itId: any) => sellerItemIds.has(itId.toString()));
      return isOwnSeller || hasOwnItems;
    });

    let sellerHasQc = false;
    let sellerHasEcom = false;

    // Format order items for frontend
    const formattedItems = orderItems.map((item) => {
      let unit = item.variation || "N/A";
      let variationMatched = false;

      // Try to resolve variation value from product if it exists
      const product = item.product as any;
      if (product && product.variations && Array.isArray(product.variations)) {
        // 1. Try to match by ID or Value if validation is present
        if (item.variation) {
          const variationById = product.variations.find(
            (v: any) => v._id.toString() === item.variation,
          );
          if (variationById) {
            unit = variationById.value;
            variationMatched = true;
          } else {
            const variationByValue = product.variations.find(
              (v: any) => v.value === item.variation,
            );
            if (variationByValue) {
              unit = variationByValue.value;
              variationMatched = true;
            }
          }
        }

        // 2. Fallback: If not matched yet (even if we have a value like '250'), try to recover
        if (!variationMatched) {
          const variationByPrice = product.variations.find(
            (v: any) =>
              v.price === item.unitPrice || v.discPrice === item.unitPrice,
          );
          if (variationByPrice) {
            unit = variationByPrice.value;
            variationMatched = true;
          } else if (product.variations.length === 1) {
            unit = product.variations[0].value;
          }
        }
      }

      // Determine item fulfillment channel safely
      const group = (order.fulfillmentGroups || []).find((g: any) =>
        Array.isArray(g.items) && g.items.some((itId: any) => itId.toString() === item._id.toString())
      );
      const isEcom = group
        ? group.fulfillmentType === 'COURIER_SHIPPING' || group.fulfillmentType === 'THIRD_PARTY_API'
        : ((product as any)?.productType === 'ECOMMERCE' || (order.orderType === 'ECOMMERCE'));

      if (isEcom) {
        sellerHasEcom = true;
      } else {
        sellerHasQc = true;
      }

      return {
        id: item._id,
        srNo: item._id.toString().slice(-4), // Use last 4 chars of ID as srNo
        product: item.productName || "Unknown Product",
        soldBy: (item.seller as any)?.storeName || "N/A",
        unit: unit,
        price: item.unitPrice || 0,
        tax: item.taxAmount || 0,
        taxPercent: item.taxRate || 0,
        qty: item.quantity || 0,
        subtotal: item.total || 0,
        productType: isEcom ? 'ECOMMERCE' : 'QUICK_COMMERCE',
        fulfillmentType: isEcom ? 'COURIER_SHIPPING' : 'LOCAL_DELIVERY',
        ownerType: item.ownerType,
        billingEntityName: item.billingEntityName,
        billingEntityGstin: item.billingEntityGstin,
        isWholesale: Boolean(item.isWholesale),
        wholesalePrice: item.wholesalePrice,
        wholesaleMinimumQuantity: item.wholesaleMinimumQuantity,
        // Buy X Get Y on this line (null when no offer applied)
        promotion: (item as any).promotion && ((item as any).promotion.freeQuantity > 0 || (item as any).promotion.promoDiscount > 0)
          ? {
              freeQuantity: (item as any).promotion.freeQuantity,
              promoDiscount: (item as any).promotion.promoDiscount,
              sellerFundedDiscount: (item as any).promotion.sellerFundedDiscount,
              platformFundedDiscount: (item as any).promotion.platformFundedDiscount,
            }
          : null,
      };
    });

    const isMixedOrder = sellerHasQc && sellerHasEcom;
    const sellerOrderType = isMixedOrder ? 'MIXED' : sellerHasQc ? 'QUICK_COMMERCE' : 'ECOMMERCE';
    const totalOrderItemsCount = await OrderItem.countDocuments({ order: order._id });
    const isMultiSellerOrder = totalOrderItemsCount > sellerItems.length;
    const itemsSubtotalSum = formattedItems.reduce((sum, it) => sum + it.subtotal, 0);
    const itemsTaxSum = formattedItems.reduce((sum, it) => sum + (it.tax || 0), 0);
    const scopedShippingSum = sellerScopedGroups.reduce((sum: number, g: any) => sum + Number(g.shippingFee || 0), 0);
    const scopedPromoDiscount = Math.round(
      formattedItems.reduce((sum, it) => sum + Math.max(0, Number(it.promotion?.promoDiscount) || 0), 0) * 100
    ) / 100;
    const scopedSellerFundedPromo = Math.round(
      formattedItems.reduce((sum, it) => sum + Math.max(0, Number(it.promotion?.sellerFundedDiscount) || 0), 0) * 100
    ) / 100;
    const orderTotalDiscount = Math.max(0, Number(order.discount) || 0);
    const orderPromoDiscount = Math.min(orderTotalDiscount, Math.max(0, Number((order as any).promotionDiscount) || 0));
    const orderCouponDiscount = (order as any).couponDiscount != null
      ? Math.min(orderTotalDiscount, Math.max(0, Number((order as any).couponDiscount) || 0))
      : Math.max(0, Math.round((orderTotalDiscount - orderPromoDiscount) * 100) / 100);
    const scopedGrandTotal = Math.max(0, Math.round((itemsSubtotalSum + scopedShippingSum - scopedPromoDiscount) * 100) / 100);

    // Format order data for frontend - strictly scoped to this seller
    const scopedFulfillmentStatus = requestedChannel
      ? getChannelFulfillmentStatus(sellerScopedGroups, requestedChannel, order.status)
      : order.status;
    const orderDetail = {
      id: order._id,
      orderNumber: order.orderNumber,
      orderType: sellerOrderType,
      parentOrderType: order.orderType || "QUICK_COMMERCE",
      fulfillmentGroups: sellerScopedGroups,
      trackingNumber: order.trackingNumber || "",
      invoiceNumber: `${order.invoiceNumber || order.orderNumber || "N/A"}${requestedChannel ? (requestedChannel === "QUICK_COMMERCE" ? "-QC" : "-ECOM") : ""}`,
      invoiceChannel: requestedChannel,
      orderDate: order.orderDate
        ? order.orderDate.toISOString()
        : new Date().toISOString(),
      deliveryDate: order.estimatedDeliveryDate
        ? order.estimatedDeliveryDate.toISOString().split("T")[0]
        : new Date().toISOString().split("T")[0],
      timeSlot: order.timeSlot || "N/A",
      status: scopedFulfillmentStatus === "On the way" ? "Out For Delivery" : scopedFulfillmentStatus,
      parentStatus: order.status === "On the way" ? "Out For Delivery" : order.status,
      fulfillmentStatus: scopedFulfillmentStatus,
      customerName: (order.customer as any)?.name || order.customerName || "",
      customerEmail:
        (order.customer as any)?.email || order.customerEmail || "",
      customerPhone:
        (order.customer as any)?.phone ||
        order.customerPhone ||
        (order.deliveryAddress as any)?.phone ||
        "",
      deliveryBoyName: sellerHasQc
        ? ((order.deliveryBoy as any)?.name || 
           (sellerScopedGroups.find((g: any) => g.fulfillmentType === 'LOCAL_DELIVERY')?.deliveryBoy as any)?.name || 
           (order.deliveryPreference === 'Self' ? 'Self Assign' : ''))
        : '',
      deliveryBoyPhone: sellerHasQc
        ? ((order.deliveryBoy as any)?.mobile || 
           (sellerScopedGroups.find((g: any) => g.fulfillmentType === 'LOCAL_DELIVERY')?.deliveryBoy as any)?.mobile || '')
        : '',
      deliveryPreference: sellerHasQc ? order.deliveryPreference : undefined,
      deliveryOption: order.deliveryOption,
      items: formattedItems,
      subtotal: invoiceScope?.subtotal ?? itemsSubtotalSum,
      orderSubtotal: order.subtotal || 0,
      tax: invoiceScope?.taxIncluded ?? (isMultiSellerOrder ? itemsTaxSum : (order.tax || 0)),
      taxIncluded: invoiceScope?.taxIncluded ?? (isMultiSellerOrder ? itemsTaxSum : (order.tax || 0)),
      shipping: invoiceScope?.shipping ?? (isMultiSellerOrder ? scopedShippingSum : (order.shipping || 0)),
      firstOrderFreeShippingApplied: Boolean(order.firstOrderFreeShippingApplied),
      normalShippingAmount: order.normalShippingAmount || 0,
      shippingDiscount: order.shippingDiscount || 0,
      platformFee: requestedChannel || isMultiSellerOrder ? 0 : (order.platformFee || 0),
      discount: requestedChannel || isMultiSellerOrder ? scopedPromoDiscount : orderTotalDiscount,
      promotionDiscount: requestedChannel || isMultiSellerOrder ? scopedPromoDiscount : orderPromoDiscount,
      couponDiscount: requestedChannel || isMultiSellerOrder ? 0 : orderCouponDiscount,
      sellerFundedPromotionDiscount: requestedChannel || isMultiSellerOrder
        ? scopedSellerFundedPromo
        : Math.max(0, Number((order as any).sellerFundedPromotionDiscount) || scopedSellerFundedPromo),
      appliedPromotions: requestedChannel || isMultiSellerOrder ? [] : ((order as any).appliedPromotions || []),
      // Order-level components of order.total, shown so the invoice adds up
      tipAmount: requestedChannel || isMultiSellerOrder ? 0 : Math.max(0, Number((order as any).tipAmount) || 0),
      smallCartFee: requestedChannel || isMultiSellerOrder ? 0 : Math.max(0, Number((order as any).smallCartFee) || 0),
      codCharge: requestedChannel || isMultiSellerOrder ? 0 : Math.max(0, Number((order as any).codCharge) || 0),
      giftPackagingFee: requestedChannel || isMultiSellerOrder ? 0 : (
        Number((order as any).giftPackagingFee) > 0
          ? Number((order as any).giftPackagingFee)
          : (order as any).giftPackaging
            ? Math.max(0, Math.round(((order.total || 0) - ((order.subtotal || 0) - (order.discount || 0) + (order.platformFee || 0) + (order.shipping || 0) + (Number((order as any).tipAmount) || 0) + (Number((order as any).smallCartFee) || 0) + (Number((order as any).codCharge) || 0))) * 100) / 100)
            : 0
      ),
      couponCode: requestedChannel || isMultiSellerOrder ? "" : (order.couponCode || ""),
      grandTotal: invoiceScope?.total ?? (isMultiSellerOrder ? scopedGrandTotal : itemsSubtotalSum),
      orderGrandTotal: order.total || 0,
      orderTotal: order.total || 0,
      paymentMethod: order.paymentMethod || "N/A",
      paymentStatus: order.paymentStatus || "Pending",
      codPaidToAdminAt: order.codPaidToAdminAt || null,
      cancellationReason: order.cancellationReason || undefined,
      cancelledAt: order.cancelledAt ? order.cancelledAt.toISOString() : undefined,
      deliveryAddress: order.deliveryAddress || {},
      hasQcItems: sellerHasQc,
      hasEcomItems: sellerHasEcom,
      requiresLocalDelivery: sellerHasQc,
    };

    if (sellerHasEcom && String(order.paymentMethod || "").toUpperCase() === "COD") {
      const CourierCodSettlement = (await import("../../../models/CourierCodSettlement")).default;
      const settlementDoc: any = await CourierCodSettlement.findOne({ order: order._id })
        .select("status remittedAt codAmount")
        .lean();
      (orderDetail as any).courierCodStatus = settlementDoc
        ? {
            status: settlementDoc.status,
            remittedAt: settlementDoc.remittedAt,
            codAmount: settlementDoc.codAmount,
          }
        : null;
    }

    // Seller ("Sold by") details printed on the invoice: store, address, contact, GSTIN, FSSAI.
    const sellerDoc: any = await Seller
      .findById(sellerId)
      .select("storeName sellerName mobile email address city taxNumber fssaiLicNo isPlatform category shippingConfig.pickupState shippingConfig.pickupPincode")
      .lean();
    // Platform (admin) stock: the built-in "Olovely Admin Store" account only has placeholder
    // contact data (mobile 9999999999). Use the real business details from Admin settings.
    if (sellerDoc) {
      const { resolveInventoryOwner } = await import("../../../utils/inventoryHelper");
      if (resolveInventoryOwner(sellerDoc).isPlatform) {
        const AppSettings = (await import("../../../models/AppSettings")).default;
        const s: any = await AppSettings.findOne()
          .select("appName businessName contactPhone supportPhone contactEmail companyAddress gstin platformQuickCommerceFulfillment")
          .lean();
        const wh = s?.platformQuickCommerceFulfillment || {};
        const isPlaceholderPhone = /^9{10}$/.test(String(sellerDoc.mobile || ""));
        sellerDoc.storeName = s?.businessName || wh.warehouseName || sellerDoc.storeName;
        sellerDoc.mobile = s?.contactPhone || s?.supportPhone || (isPlaceholderPhone ? "" : sellerDoc.mobile);
        sellerDoc.email = s?.contactEmail || sellerDoc.email;
        sellerDoc.address = wh.warehouseAddress || s?.companyAddress || sellerDoc.address;
        sellerDoc.taxNumber = s?.gstin || sellerDoc.taxNumber;
      }
    }
    (orderDetail as any).sellerDetails = sellerDoc
      ? {
          storeName: sellerDoc.storeName || sellerDoc.sellerName || "",
          // Add city/state/pincode only when the saved address doesn't already contain them.
          address: [sellerDoc.address, sellerDoc.city, sellerDoc.shippingConfig?.pickupState, sellerDoc.shippingConfig?.pickupPincode]
            .map((part: any) => String(part || "").trim())
            .filter(Boolean)
            .reduce((acc: string, part: string) =>
              !acc ? part : acc.toLowerCase().includes(part.toLowerCase()) ? acc : `${acc}, ${part}`, ""),
          phone: sellerDoc.mobile || "",
          // Auto-generated placeholder emails (…@olovely.temp) are not real contact details.
          email: /@olovely\.temp$/i.test(String(sellerDoc.email || "")) ? "" : (sellerDoc.email || ""),
          gstin: formattedItems[0]?.billingEntityGstin || sellerDoc.taxNumber || "",
          fssaiLicNo: sellerDoc.fssaiLicNo || "",
        }
      : undefined;

    return res.status(200).json({
      success: true,
      message: "Order details fetched successfully",
      data: orderDetail,
    });
  },
);

/**
 * Update order status (seller can update: Accepted, On the way, Delivered, Cancelled)
 * Supports multi-seller orders: delivery boys notified only after ALL sellers respond.
 */
export const updateOrderStatus = asyncHandler(
  async (req: Request, res: Response) => {
    const sellerId = (req as any).user.userId;
    const { id } = req.params;
    const { status, deliveryPreference } = req.body;

    // Validate allowed status updates for seller
    const allowedStatuses = [
      "Accepted",
      "Processed",
      "Shipped",
      "On the way",
      "Out for Delivery",
      "Delivered",
      "Cancelled",
      "Rejected",
    ];
    if (!allowedStatuses.includes(status)) {
      return res.status(400).json({
        success: false,
        message: `Invalid status. Seller can only update to: ${allowedStatuses.join(", ")}`,
      });
    }

    const order = await findOrderByIdOrNumber(id);
    if (!order) {
      return res.status(404).json({
        success: false,
        message: "Order not found",
      });
    }

    // Check if this seller has items in this order
    const sellerItemsForOrder = await OrderItem.find({
      order: order._id,
      seller: sellerId,
    })
      .populate("product", "productType")
      .lean();

    if (!sellerItemsForOrder || sellerItemsForOrder.length === 0) {
      return res.status(404).json({
        success: false,
        message: "Order not found or you are not authorized to manage this order",
      });
    }

    const otherSellerItemsCount = await OrderItem.countDocuments({
      order: order._id,
      seller: { $ne: sellerId },
    });
    const isMultiSellerOrder = otherSellerItemsCount > 0;
    const sellerIdStr = sellerId.toString();
    const sellerScopeIds = new Set(sellerItemsForOrder.map((i: any) => i._id.toString()));
    const sellerOwnGroups = (order.fulfillmentGroups || []).filter((fg: any) => {
      const isOwnGroup =
        (fg.seller && fg.seller.toString() === sellerIdStr) ||
        (Array.isArray(fg.items) && fg.items.some((itId: any) => sellerScopeIds.has(itId.toString())));
      return isOwnGroup;
    });

    // Authoritative state machine transition validation
    const transitionValidation = validateOrderStatusTransition(
      order.status,
      status,
      order.orderType as any
    );
    if (!transitionValidation.valid) {
      return res.status(400).json({
        success: false,
        code: transitionValidation.code,
        message: transitionValidation.message,
      });
    }

    const previousStatus = order.status;

    // B-7: Olovely has no seller self-delivery. A quick-commerce order is delivered by an Olovely
    // rider (who confirms delivery), so a seller cannot mark QC items Delivered while no rider is assigned.
    if (status === "Delivered") {
      const sellerHasQcItems = sellerItemsForOrder.some((it: any) => {
        const fg = (order.fulfillmentGroups || []).find((g: any) =>
          Array.isArray(g.items) && g.items.some((itId: any) => itId.toString() === it._id.toString())
        );
        if (fg) return fg.fulfillmentType === "LOCAL_DELIVERY";
        return ((it.product as any)?.productType || order.orderType) !== "ECOMMERCE";
      });
      const qcGroupRider = sellerOwnGroups.find(
        (g: any) => g.fulfillmentType === "LOCAL_DELIVERY" && g.deliveryBoy,
      ) || (order.fulfillmentGroups || []).find(
        (g: any) => g.fulfillmentType === "LOCAL_DELIVERY" && g.deliveryBoy,
      );
      if (sellerHasQcItems && !order.deliveryBoy && !qcGroupRider) {
        return res.status(400).json({
          success: false,
          message: "Assign an Olovely delivery partner first. Sellers cannot self-deliver quick-commerce orders.",
        });
      }
    }

    // Allow same status only when updating deliveryPreference or in multi-seller acceptance phase
    if (order.status === status && !deliveryPreference && status !== "Accepted" && status !== "Rejected") {
      return res.status(400).json({
        success: false,
        message: `Order is already ${status}`,
      });
    }

    // Cancel booked courier shipment(s) BEFORE closing locally; on multi-seller orders, scope to THIS seller only.
    if (status === "Cancelled") {
      const targetCourierGroups = isMultiSellerOrder
        ? sellerOwnGroups.filter(
            (g: any) => (g.fulfillmentType === "COURIER_SHIPPING" || g.fulfillmentType === "THIRD_PARTY_API") && g.status !== "Cancelled"
          )
        : (order.fulfillmentGroups || []).filter(
            (g: any) => (g.fulfillmentType === "COURIER_SHIPPING" || g.fulfillmentType === "THIRD_PARTY_API") && g.status !== "Cancelled"
          );
      const pickedUpGroup: any = targetCourierGroups.find((g: any) => isCourierGroupPastPickup(g));
      if (pickedUpGroup) {
        return res.status(400).json({
          success: false,
          message: `Order cannot be cancelled: the courier has already picked up the shipment (Carrier Status: ${pickedUpGroup.thirdPartyOrderDetails?.status || pickedUpGroup.status})`,
        });
      }
      if (targetCourierGroups.length > 0) {
        const courierResults = await cancelCourierShipmentsForOrder(order._id.toString(), {
          ...(isMultiSellerOrder ? { sellerId: sellerIdStr } : {}),
          reason: "Order cancelled by seller",
        });
        const failedCourier = courierResults.find((r) => !r.success);
        if (failedCourier) {
          return res.status(400).json({
            success: false,
            message: `Order cannot be cancelled because the courier shipment could not be cancelled: ${failedCourier.message}`,
          });
        }
        for (const fg of targetCourierGroups as any[]) {
          fg.status = "Cancelled";
          if (fg.thirdPartyOrderDetails) {
            fg.thirdPartyOrderDetails.status = "Cancelled";
            delete fg.thirdPartyOrderDetails.cancelRequestFailedAt;
            delete fg.thirdPartyOrderDetails.cancelRequestError;
          }
        }
      }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // MULTI-SELLER ACCEPTANCE / REJECTION LOGIC
    // ─────────────────────────────────────────────────────────────────────────
    if (status === "Accepted" || status === "Rejected") {
      const sellerIdStr = sellerId.toString();

      // If rejecting, cancel this seller's booked courier shipment(s) BEFORE closing locally;
      // if the parcel was already picked up or Shiprocket refuses, abort so nothing gets out of sync.
      if (status === "Rejected") {
        const sellerItemsForScope = await OrderItem.find({ order: order._id, seller: sellerId }).select("_id").lean();
        const sellerScopeIds = new Set(sellerItemsForScope.map((i: any) => i._id.toString()));
        const ownCourierGroups = (order.fulfillmentGroups || []).filter((fg: any) => {
          const isOwnGroup =
            (fg.seller && fg.seller.toString() === sellerIdStr) ||
            (Array.isArray(fg.items) && fg.items.some((itId: any) => sellerScopeIds.has(itId.toString())));
          return isOwnGroup && (fg.fulfillmentType === "COURIER_SHIPPING" || fg.fulfillmentType === "THIRD_PARTY_API") && fg.status !== "Cancelled";
        });
        const pickedUpOwnGroup = ownCourierGroups.find((g: any) => isCourierGroupPastPickup(g));
        if (pickedUpOwnGroup) {
          return res.status(400).json({
            success: false,
            message: `Order cannot be rejected: the courier has already picked up the shipment (Carrier Status: ${pickedUpOwnGroup.thirdPartyOrderDetails?.status || pickedUpOwnGroup.status})`,
          });
        }
        if (ownCourierGroups.length > 0) {
          const courierResults = await cancelCourierShipmentsForOrder(order._id.toString(), {
            sellerId: sellerIdStr,
            reason: "Seller rejected the order",
          });
          const failedCourier = courierResults.find((r) => !r.success);
          if (failedCourier) {
            return res.status(400).json({
              success: false,
              message: `Order cannot be rejected because the courier shipment could not be cancelled at the carrier: ${failedCourier.message}`,
            });
          }
          // Keep the in-memory order object in sync before order.save() below writes fulfillmentGroups.
          for (const fg of ownCourierGroups as any[]) {
            fg.status = "Cancelled";
            if (fg.thirdPartyOrderDetails) {
              fg.thirdPartyOrderDetails.status = "Cancelled";
              delete fg.thirdPartyOrderDetails.cancelRequestFailedAt;
              delete fg.thirdPartyOrderDetails.cancelRequestError;
            }
          }
        }
      }

      // Step 1: Mark all items of this seller with the new sellerStatus
      await OrderItem.updateMany(
        { order: order._id, seller: sellerId },
        { $set: { sellerStatus: status } }
      );
      // If rejecting: also mark items as Cancelled
      if (status === "Rejected") {
        await OrderItem.updateMany(
          { order: order._id, seller: sellerId },
          { $set: { status: "Cancelled" } }
        );
        console.log(`\n[SELLER REJECT]\nOrder ID: ${order._id}\nSeller ID: ${sellerIdStr}\nPayment Method: ${order.paymentMethod}\nPayment Status: ${order.paymentStatus}\nRazorpay Payment ID: ${order.paymentId || 'N/A'}`);
        console.log(`🚫 [MULTI-SELLER] Seller ${sellerIdStr} rejected order ${order.orderNumber}. Their items cancelled.`);
      }

      // Step 3: Record this seller's response on the Order document
      if (!order.sellerResponses) order.sellerResponses = [];
      const mongoose = await import("mongoose");
      const sellerObjId = new mongoose.Types.ObjectId(sellerIdStr);
      const existingIdx = (order.sellerResponses as any[]).findIndex(
        (r: any) => r.seller.toString() === sellerIdStr
      );
      if (existingIdx >= 0) {
        (order.sellerResponses as any[])[existingIdx].status = status;
        (order.sellerResponses as any[])[existingIdx].respondedAt = new Date();
      } else {
        (order.sellerResponses as any[]).push({ seller: sellerObjId, status, respondedAt: new Date() });
      }

      // Check if this seller has QC items requiring local delivery assignment
      const qcGroup = (order.fulfillmentGroups || []).find((g: any) => g.fulfillmentType === "LOCAL_DELIVERY");
      const sellerHasQcItem = qcGroup ? await OrderItem.exists({
        order: order._id,
        seller: sellerId,
        _id: { $in: qcGroup.items },
      }) : (order.orderType === "QUICK_COMMERCE");

      // Apply delivery preference ONLY if this seller actually owns QC items!
      if (deliveryPreference && status === "Accepted" && sellerHasQcItem) {
        if (order.deliveryOption === "Instant" && deliveryPreference === "Admin") {
          order.deliveryPreference = undefined;
        } else {
          order.deliveryPreference = deliveryPreference as "Self" | "Admin";
        }
        if (deliveryPreference === "Self") {
          order.deliveryBoy = undefined;
        }
      }

      // For Ecommerce fulfillment groups belonging to this seller: advance Pending to Processing on Accept
      if (status === "Accepted" && order.fulfillmentGroups && order.fulfillmentGroups.length > 0) {
        const sellerItemsList = await OrderItem.find({ order: order._id, seller: sellerId }).select('_id');
        const sellerItemIds = new Set(sellerItemsList.map((i: any) => i._id.toString()));

        for (const fg of order.fulfillmentGroups) {
          const isOwnGroup = (fg.seller && fg.seller.toString() === sellerIdStr) ||
            (Array.isArray(fg.items) && fg.items.some((itId: any) => sellerItemIds.has(itId.toString())));
          if (isOwnGroup && (fg.fulfillmentType === 'COURIER_SHIPPING' || fg.fulfillmentType === 'THIRD_PARTY_API')) {
            if (fg.status === 'Pending') {
              fg.status = 'Processing';
            }
            if (order.paymentStatus === 'Paid' || order.paymentMethod === 'COD') {
              try {
                const { createEcommerceShipment } = await import("../../../services/shipping/shippingService");
                await createEcommerceShipment(order._id.toString(), fg.groupId);
              } catch (shipErr) {
                console.warn(`Shipment creation on seller accept (${fg.groupId}):`, (shipErr as any)?.message);
                // Keep the reason on the group so admin's Courier Shipments page shows why it is not booked.
                fg.thirdPartyOrderDetails = {
                  ...((fg.thirdPartyOrderDetails as any)?.toObject?.() || fg.thirdPartyOrderDetails || {}),
                  lastError: `Courier booking failed: ${String((shipErr as any)?.message || shipErr).slice(0, 400)}`,
                };
              }
            }
          }
        }
      }
      await order.save();

      const io: SocketIOServer = req.app?.get ? (req.app.get("io") as SocketIOServer) : (null as any);
      const fulfillment = await recomputeOrderFulfillment(order._id.toString(), io);

      // Settle this seller's rejected items: stock back, their commission cancelled, and the
      // customer refunded (prepaid) or charged less (COD) for them. Idempotent; when this was
      // the last seller, the orchestrator above already settled the whole order.
      if (status === "Rejected") {
        const rejectedItems = await OrderItem.find({ order: order._id, seller: sellerId }).select("_id");
        const settlement = await settleCancelledOrderItems(
          order._id.toString(),
          rejectedItems.map((item: any) => String(item._id)),
          { reason: "Seller rejected their items" },
        );
        if (!settlement.success) {
          console.error(`[SELLER REJECT] Settlement failed for order ${order.orderNumber}: ${settlement.message}`);
        }
      }

      if (fulfillment.outcome === "all_rejected") {
        console.log(`❌ [MULTI-SELLER] All sellers rejected order ${order.orderNumber}. Fully cancelled.`);
        if (order.firstOrderFreeShippingApplied) {
          try {
            const { releaseFirstOrderFreeShippingClaim } = await import("../../../services/shipping/shippingPromotionService");
            const custId = (order.customer as any)?._id || order.customer;
            await releaseFirstOrderFreeShippingClaim(custId);
          } catch (relErr) {
            console.error("Error releasing first order free shipping claim on seller all_rejected:", relErr);
          }
        }
        const { releasePromotionUsageSafely } = await import("../../../services/promotionService");
        await releasePromotionUsageSafely(order, "seller all_rejected");
      } else if (fulfillment.outcome === "ready_for_delivery") {
        console.log(`✅ [MULTI-SELLER] Seller resolution complete for ${order.orderNumber}. Delivery assignment flow started.`);
      } else if (fulfillment.outcome === "self_delivery") {
        console.log(`🚚 [MULTI-SELLER] Seller resolution complete for ${order.orderNumber}. Order remains self-delivery.`);
      } else {
        console.log(`⏳ [MULTI-SELLER] Waiting for remaining seller responses on ${order.orderNumber}.`);
      }

    } else {
      // ──────────────────────────────────────────────────────────────────────
      // NON-ACCEPT/REJECT STATUS UPDATES (Processed, Shipped, On the way, Out for Delivery, Delivered, Cancelled)
      // ──────────────────────────────────────────────────────────────────────
      const nextGroupStatus =
        status === "Processed"
          ? "Processing"
          : status === "Shipped"
            ? "Shipped"
            : status === "Out for Delivery" || status === "On the way"
              ? status
              : status === "Delivered"
                ? "Delivered"
                : status === "Cancelled"
                  ? "Cancelled"
                  : null;

      if (nextGroupStatus) {
        for (const fg of sellerOwnGroups as any[]) {
          if (fg.status !== "Cancelled" && fg.status !== "Delivered") {
            fg.status = nextGroupStatus;
          }
        }
      }

      if (status === "Cancelled" && isMultiSellerOrder) {
        // Multi-seller safety: cancel ONLY this seller's items, settle partial refund & stock,
        // and let recomputeOrderFulfillment close the whole order only if no active sellers remain.
        await OrderItem.updateMany(
          { order: order._id, seller: sellerId },
          { $set: { sellerStatus: "Rejected", status: "Cancelled" } }
        );
        if (!order.sellerResponses) order.sellerResponses = [];
        const sellerObjId = new mongoose.Types.ObjectId(sellerIdStr);
        const existingIdx = (order.sellerResponses as any[]).findIndex(
          (r: any) => r.seller.toString() === sellerIdStr
        );
        if (existingIdx >= 0) {
          (order.sellerResponses as any[])[existingIdx].status = "Rejected";
          (order.sellerResponses as any[])[existingIdx].respondedAt = new Date();
        } else {
          (order.sellerResponses as any[]).push({ seller: sellerObjId, status: "Rejected", respondedAt: new Date() });
        }
        await order.save();
        const io: SocketIOServer = req.app?.get ? (req.app.get("io") as SocketIOServer) : (null as any);
        await recomputeOrderFulfillment(order._id.toString(), io);
        await settleCancelledOrderItems(
          order._id.toString(),
          Array.from(sellerScopeIds),
          { reason: "Order cancelled by seller" }
        );
      } else {
        const nextItemStatus =
          status === "Delivered"
            ? "Delivered"
            : status === "Cancelled"
              ? "Cancelled"
              : ["Shipped", "On the way", "Out for Delivery"].includes(status)
                ? "Shipped"
                : null;
        if (nextItemStatus) {
          await OrderItem.updateMany(
            { order: order._id, seller: sellerId, status: { $ne: "Cancelled" } },
            { $set: { status: nextItemStatus } }
          );
        }

        // On multi-seller orders, promote parent order.status to Delivered only once all non-cancelled items are Delivered
        if (isMultiSellerOrder && status === "Delivered") {
          const remainingUndelivered = await OrderItem.countDocuments({
            order: order._id,
            status: { $nin: ["Delivered", "Cancelled", "Returned"] },
          });
          if (remainingUndelivered === 0) {
            order.status = "Delivered";
          }
        } else if (!isMultiSellerOrder || status !== "Cancelled") {
          if (order.status !== status) {
            order.status = status;
          }
        }

        if (status === "Cancelled" && !isMultiSellerOrder) {
          order.cancellationReason = order.cancellationReason || "Order cancelled by seller";
          order.cancelledAt = order.cancelledAt || new Date();
        }

        if (deliveryPreference && (status === "Accepted" || order.status === "Accepted")) {
          if (order.deliveryOption === "Instant" && deliveryPreference === "Admin") {
            order.deliveryPreference = undefined;
          } else {
            order.deliveryPreference = deliveryPreference as "Self" | "Admin";
          }
          if (deliveryPreference === "Self") {
            order.deliveryBoy = undefined;
          }
        }

        await order.save();

        // Single-seller full cancellation refund & commission cleanup
        if (status === "Cancelled" && !isMultiSellerOrder) {
          if (order.firstOrderFreeShippingApplied) {
            try {
              const { releaseFirstOrderFreeShippingClaim } = await import(
                "../../../services/shipping/shippingPromotionService"
              );
              const custId = (order.customer as any)?._id || order.customer;
              await releaseFirstOrderFreeShippingClaim(custId);
            } catch (relErr) {
              console.error("Error releasing first order free shipping claim on seller cancellation:", relErr);
            }
          }
          {
            const { releasePromotionUsageSafely } = await import("../../../services/promotionService");
            await releasePromotionUsageSafely(order, "seller cancellation");
          }

          const customerActuallyPaid =
            (order.walletAmountUsed && order.walletAmountUsed > 0) ||
            (order.onlineAmountPaid && order.onlineAmountPaid > 0);

          if (customerActuallyPaid && order.paymentStatus !== "Refunded") {
            try {
              const { handleOnlineOrderCancellation } = await import(
                "../../../services/refundSettlementService"
              );
              await handleOnlineOrderCancellation(
                order._id.toString(),
                "Order cancelled by seller"
              );
              console.log(`[Seller Cancel] Refund issued for order ${order.orderNumber} (wallet: ₹${order.walletAmountUsed || 0}, online: ₹${order.onlineAmountPaid || 0})`);
            } catch (refundErr) {
              console.error("Error issuing refund on seller cancellation:", refundErr);
            }
          }

          try {
            const Commission = (await import("../../../models/Commission")).default;
            await Commission.updateMany(
              { order: order._id, status: { $in: ["Pending", "OnHold"] } },
              { $set: { status: "Cancelled" } }
            );
          } catch (commErr) {
            console.error("Error cancelling commissions on seller cancellation:", commErr);
          }
        }
      }
    }

    // Distribute commissions when parent order reaches Delivered
    if (order.status === "Delivered" && previousStatus !== "Delivered") {
      try {
        const { recordDeliveryFinancials } = await import(
          "../../../services/commissionService"
        );
        await recordDeliveryFinancials(order._id.toString());
      } catch (commissionError) {
        console.error("Error distributing commissions on seller delivery:", commissionError);
      }
    }

    // Send status update notification to customer
    if (order.customer && previousStatus !== order.status && order.status !== "Accepted") {
      try {
        const { sendOrderStatusNotification } = await import(
          "../../../services/notificationService"
        );
        const io: SocketIOServer = req.app?.get ? (req.app.get("io") as SocketIOServer) : (null as any);
        const customerId = (order.customer as any)._id?.toString() || order.customer.toString();
        if (io) {
          sendOrderStatusNotification(order._id.toString(), customerId, order.status, io).catch((e) =>
            console.error("Error sending customer order status notification:", e)
          );
        }
      } catch (notifErr) {
        console.error("Error importing notificationService:", notifErr);
      }
    }

    return res.status(200).json({
      success: true,
      message: "Order status updated successfully",
      data: {
        id: order._id,
        status: order.status,
      },
    });
  },
);

/**
 * Get available delivery partners for seller manual assignment
 */
export const getAvailableDeliveryPartners = asyncHandler(
  async (req: Request, res: Response) => {
    const sellerId = (req as any).user?.userId;
    const { id } = req.params;
    const result = await getAvailableDeliveryPartnersForOrder(id, {
      role: "Seller",
      userId: sellerId,
    });
    return res.status(result.statusCode || 200).json(result);
  },
);

/**
 * Assign delivery boy by seller (Manual Seller Assignment)
 */
export const assignDeliveryBoySeller = asyncHandler(
  async (req: Request, res: Response) => {
    const sellerId = (req as any).user?.userId;
    const { id } = req.params;
    const { deliveryBoyId } = req.body;
    const io: SocketIOServer = req.app?.get ? (req.app.get("io") as SocketIOServer) : (null as any);
    const result = await assignDeliveryPartnerToOrder(
      id,
      deliveryBoyId,
      { role: "Seller", userId: sellerId },
      io
    );
    return res.status(result.statusCode || 200).json(result);
  },
);

/**
 * Shared builder for shipping label data (Seller-scoped when sellerId is provided, full order for Admin).
 */
export async function buildShippingLabelsResponse(
  id: string,
  options: { sellerId?: string; groupId?: string; channel?: string } = {}
): Promise<{ statusCode: number; body: any }> {
  const { sellerId, groupId, channel } = options;

  const isObjectId = mongoose.Types.ObjectId.isValid(id);
  const order = await Order.findOne(
    isObjectId ? { $or: [{ _id: id }, { orderNumber: id }] } : { orderNumber: id }
  )
    .populate("customer", "name email phone")
    .populate("deliveryBoy", "name mobile email")
    .populate("fulfillmentGroups.deliveryBoy", "name mobile email vehicleNumber vehicleType");

  if (!order) {
    return {
      statusCode: 404,
      body: { success: false, message: "Order not found" },
    };
  }

  // Check seller ownership of items in this order when seller-scoped
  const itemQuery: any = sellerId ? { order: order._id, seller: sellerId } : { order: order._id };
  const scopedItems = await OrderItem.find(itemQuery)
    .populate("seller", "storeName sellerName address city state pincode phone isPlatform")
    .populate("product");

  if (!scopedItems || scopedItems.length === 0) {
    return {
      statusCode: 404,
      body: {
        success: false,
        message: sellerId ? "Order not found or no items belong to this seller" : "No order items found",
      },
    };
  }

  const scopedItemIds = new Set(scopedItems.map((it) => it._id.toString()));

  // Filter fulfillment groups to those containing scoped items (or all groups for Admin)
  const scopedGroups = sellerId
    ? (order.fulfillmentGroups || []).filter((g: any) => {
        const isOwnSeller = g.seller && g.seller.toString() === sellerId.toString();
        const hasOwnItems = Array.isArray(g.items) && g.items.some((itId: any) => scopedItemIds.has(itId.toString()));
        return isOwnSeller || hasOwnItems;
      })
    : (order.fulfillmentGroups || []);

  // If order has no fulfillment groups, synthesize one based on orderType
  const effectiveGroups: any[] = scopedGroups.length > 0
    ? (scopedGroups as any[])
    : [
        {
          groupId: `GRP-${order.orderNumber}-1`,
          fulfillmentType: (order.orderType === "ECOMMERCE" ? "COURIER_SHIPPING" : "LOCAL_DELIVERY") as any,
          status: order.status,
          items: scopedItems.map((it) => it._id),
          deliveryBoy: order.deliveryBoy,
          shippingDetails: {
            trackingNumber: order.trackingNumber,
            carrier: order.orderType === "ECOMMERCE" ? "Courier Shipping" : undefined,
          },
          subtotal: scopedItems.reduce((sum, it) => sum + (it.total || 0), 0),
          shippingFee: order.shipping || 0,
          deliveryOption: order.deliveryOption,
        },
      ];

  // Filter by groupId if requested
  let targetGroups: any[] = effectiveGroups;
  if (groupId) {
    targetGroups = effectiveGroups.filter((g: any) => g.groupId === groupId);
    if (targetGroups.length === 0) {
      return {
        statusCode: 404,
        body: {
          success: false,
          message: sellerId ? `Fulfillment group ${groupId} not found for this seller` : `Fulfillment group ${groupId} not found`,
        },
      };
    }
  } else if (channel) {
    const isQc = channel === "QUICK_COMMERCE";
    targetGroups = effectiveGroups.filter((g: any) =>
      isQc ? g.fulfillmentType === "LOCAL_DELIVERY" : g.fulfillmentType !== "LOCAL_DELIVERY"
    );
    if (targetGroups.length === 0) {
      return {
        statusCode: 404,
        body: {
          success: false,
          message: `No ${isQc ? "Quick Commerce" : "Ecommerce"} fulfillment groups found${sellerId ? " for this seller" : ""}`,
        },
      };
    }
  }

  // Process each target group into label data
  const labels = await Promise.all(
    targetGroups.map(async (group: any, idx: number) => {
      const isQc = group.fulfillmentType === "LOCAL_DELIVERY";
      const groupItems = scopedItems.filter((it) =>
        group.items ? group.items.some((gIt: any) => gIt.toString() === it._id.toString()) : true
      );
      const firstSeller = groupItems[0]?.seller as any;
      const isPlat = groupItems[0]?.ownerType === "PLATFORM" || firstSeller?.isPlatform;
      const storeName = firstSeller?.storeName || (groupItems[0] as any)?.billingEntityName || (isPlat ? "Olovely Total Suvidha (Platform)" : "Olovely Partner Store");
      const pickupAddr = firstSeller?.address
        ? `${firstSeller.address}, ${firstSeller.city || ""}, ${firstSeller.state || ""} ${firstSeller.pincode || ""}`.trim()
        : isPlat
        ? "Olovely Central Warehouse"
        : "Local Partner Store";

      if (isQc) {
        // Quick Commerce Local Delivery Label (4x6 Internal Thermal)
        const isDoorstepQrPaid = Boolean((order as any).qcDoorstepOnlinePaid);
        const isCod = order.paymentMethod === "COD" && !isDoorstepQrPaid;
        const isPaid = order.paymentStatus === "Paid" || isDoorstepQrPaid;
        // Same rule as the rider app (deliveryOrderScopingHelper): the cash still owed
        // (codAmountPending = total − wallet portion), scoped to this group when split.
        const fullCodPending = Number((order as any).codAmountPending ?? order.total ?? group.subtotal ?? 0);
        const firstQcGroup = effectiveGroups.find((g: any) => g.fulfillmentType === "LOCAL_DELIVERY" && g.status !== "Cancelled");
        const isFirstQcGroup = firstQcGroup && String(firstQcGroup.groupId) === String(group.groupId);
        const qcExtras = isFirstQcGroup
          ? Math.max(0, Number((order as any).tipAmount) || 0) +
            Math.max(0, Number((order as any).smallCartFee) || 0) +
            Math.max(0, Number((order as any).qcCodCharge) || 0)
          : 0;
        const codAmount = isCod && !isPaid
          ? (effectiveGroups.length > 1
              ? Number(Math.min(group.subtotal + (group.shippingFee || 0) + qcExtras, fullCodPending).toFixed(2))
              : Number(fullCodPending.toFixed(2)))
          : 0;

        return {
          groupId: group.groupId,
          channel: "QUICK_COMMERCE" as const,
          type: "INTERNAL_THERMAL" as const,
          status: group.status,
          orderNumber: order.orderNumber,
          packageIndex: idx + 1,
          totalPackages: targetGroups.length,
          customerName: (order.customer as any)?.name || order.customerName || "Customer",
          customerPhone: (order.customer as any)?.phone || order.customerPhone || "",
          deliveryAddress: order.deliveryAddress || {},
          isPlatformPickup: Boolean(isPlat),
          pickupStoreName: storeName,
          pickupAddress: pickupAddr,
          deliveryOption: group.deliveryOption || order.deliveryOption || "Standard",
          deliveryBoy: group.deliveryBoy
            ? { name: (group.deliveryBoy as any).name, mobile: (group.deliveryBoy as any).mobile }
            : order.deliveryBoy
            ? { name: (order.deliveryBoy as any).name, mobile: (order.deliveryBoy as any).mobile }
            : null,
          deliveryOtp: null,
          paymentMethod: isDoorstepQrPaid && order.orderType !== "MIXED" ? "Online" : order.paymentMethod,
          paymentStatus: isPaid ? "Paid" : order.paymentStatus,
          isCod,
          codAmount,
          barcodeValue: order.orderNumber,
          items: groupItems.map((it) => ({
            productName: it.productName,
            quantity: it.quantity,
            variant: it.variation || (it as any).variantTitle || "Default",
            unitPrice: it.unitPrice,
          })),
          itemCount: groupItems.reduce((sum, it) => sum + (it.quantity || 1), 0),
          orderDate: order.orderDate,
        };
      } else {
        // Ecommerce Courier Shipping Label (Shiprocket / Courier Official)
        const shippingDetails = group.shippingDetails || {};
        const awbNumber = shippingDetails.awbNumber || order.trackingNumber;
        const shipmentId = group.thirdPartyOrderDetails?.shipmentId;
        const carrier = shippingDetails.carrier || "Courier Express";

        let available = false;
        let labelUrl: string | undefined;
        let reason: string | undefined;

        if (awbNumber && awbNumber !== "N/A" && !awbNumber.startsWith("SR-PENDING-")) {
          available = true;
          try {
            const { getShippingProvider } = await import("../../../services/shipping/shippingService");
            const provider = getShippingProvider(group.thirdPartyOrderDetails?.providerId);
            if (provider.getLabel) {
              const labelRes = await provider.getLabel(shipmentId || awbNumber);
              labelUrl = labelRes.labelUrl;
            }
          } catch (err: any) {
            console.warn(`[getShippingLabel] Could not fetch remote label URL for ${awbNumber}:`, err.message);
          }
        } else {
          reason = "Courier shipment manifestation is pending. Shipping label will be available once the carrier assigns an AWB number.";
        }

        return {
          groupId: group.groupId,
          channel: "ECOMMERCE" as const,
          type: "OFFICIAL_COURIER" as const,
          available,
          status: group.status,
          orderNumber: order.orderNumber,
          awbNumber: awbNumber || undefined,
          shipmentId: shipmentId || undefined,
          carrier,
          trackingUrl: shippingDetails.trackingUrl || (awbNumber ? `https://shiprocket.co/tracking/${awbNumber}` : undefined),
          labelUrl,
          reason,
          customerName: (order.customer as any)?.name || order.customerName || "Customer",
          isPlatformPickup: Boolean(isPlat),
          deliveryAddress: order.deliveryAddress || {},
          packageIndex: idx + 1,
          totalPackages: targetGroups.length,
          items: groupItems.map((it) => ({
            productName: it.productName,
            quantity: it.quantity,
            variant: it.variation || "Default",
          })),
        };
      }
    })
  );

  return {
    statusCode: 200,
    body: {
      success: true,
      data: {
        orderId: order._id,
        orderNumber: order.orderNumber,
        isMixedOrder: scopedGroups.some((g: any) => g.fulfillmentType === "LOCAL_DELIVERY") &&
                      scopedGroups.some((g: any) => g.fulfillmentType !== "LOCAL_DELIVERY"),
        labels,
      },
    },
  };
}

/**
 * Get shipping label data for an order (4x6 Thermal QC label or official Ecommerce courier label)
 */
export const getShippingLabel = asyncHandler(
  async (req: Request, res: Response) => {
    const sellerId = (req as any).user?.userId;
    const { id } = req.params;
    const { groupId, channel } = req.query || {};
    const result = await buildShippingLabelsResponse(id, {
      sellerId,
      groupId: groupId ? String(groupId) : undefined,
      channel: channel ? String(channel) : undefined,
    });
    return res.status(result.statusCode).json(result.body);
  }
);

/**
 * Live Quick Commerce rider tracking for an order owned by the authenticated seller.
 */
export const getSellerOrderTracking = asyncHandler(
  async (req: Request, res: Response) => {
    const sellerId = (req as any).user?.userId;
    const { id } = req.params;

    const isObjectId = mongoose.Types.ObjectId.isValid(id);
    const order: any = await Order.findOne(
      isObjectId ? { $or: [{ _id: id }, { orderNumber: id }] } : { orderNumber: id }
    )
      .select("orderNumber status deliveryAddress deliveryBoy fulfillmentGroups")
      .lean();

    if (!order) {
      return res.status(404).json({ success: false, message: "Order not found" });
    }

    const sellerItems = await OrderItem.find({ order: order._id, seller: sellerId }).select("_id").lean();
    if (!sellerItems || sellerItems.length === 0) {
      return res.status(404).json({ success: false, message: "Order not found or not authorized" });
    }
    const sellerItemIds = new Set(sellerItems.map((it: any) => String(it._id)));

    const qcGroup = (order.fulfillmentGroups || []).find((g: any) => {
      if (g.fulfillmentType !== "LOCAL_DELIVERY") return false;
      const isOwn = g.seller && String(g.seller) === String(sellerId);
      const hasItems = Array.isArray(g.items) && g.items.some((itId: any) => sellerItemIds.has(String(itId)));
      return isOwn || hasItems;
    });

    const riderId = qcGroup?.deliveryBoy || order.deliveryBoy;
    let deliveryBoy: any = null;
    if (riderId) {
      const Delivery = (await import("../../../models/Delivery")).default;
      deliveryBoy = await Delivery.findById(riderId)
        .select("name mobile location updatedAt")
        .lean();
    }

    const sellerDoc: any = await Seller.findById(sellerId)
      .select("location latitude longitude isPlatform storeName sellerName")
      .lean();

    let storeLat: number | null = null;
    let storeLng: number | null = null;
    const sellerCoords = sellerDoc?.location?.coordinates;
    if (Array.isArray(sellerCoords) && sellerCoords.length === 2) {
      storeLng = Number(sellerCoords[0]);
      storeLat = Number(sellerCoords[1]);
    } else if (sellerDoc?.latitude != null && sellerDoc?.longitude != null) {
      storeLat = Number(sellerDoc.latitude);
      storeLng = Number(sellerDoc.longitude);
    }

    if (
      sellerDoc?.isPlatform ||
      !Number.isFinite(storeLat) ||
      !Number.isFinite(storeLng) ||
      (storeLat === 0 && storeLng === 0)
    ) {
      const AppSettings = (await import("../../../models/AppSettings")).default;
      const s: any = await AppSettings.findOne().select("platformQuickCommerceFulfillment").lean();
      const wh = s?.platformQuickCommerceFulfillment;
      if (wh && Number.isFinite(Number(wh.latitude)) && Number.isFinite(Number(wh.longitude))) {
        storeLat = Number(wh.latitude);
        storeLng = Number(wh.longitude);
      }
    }

    const store =
      Number.isFinite(storeLat) && Number.isFinite(storeLng) && (storeLat !== 0 || storeLng !== 0)
        ? { lat: storeLat as number, lng: storeLng as number }
        : null;

    return res.status(200).json({
      success: true,
      data: {
        orderId: order._id,
        orderNumber: order.orderNumber,
        status: order.status,
        deliveryAddress: order.deliveryAddress || {},
        store,
        deliveryBoy: deliveryBoy || null,
      },
    });
  }
);

/**
 * Seller-scoped Courier (Shiprocket) shipments view, matching Admin's Courier Shipments stages.
 */
export const getSellerCourierShipments = asyncHandler(
  async (req: Request, res: Response) => {
    const sellerId = (req as any).user?.userId;
    const sellerObjId = new mongoose.Types.ObjectId(String(sellerId));
    const stage = String(req.query.stage || "awaiting_pickup");
    const page = Math.max(1, parseInt(String(req.query.page || "1"), 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(String(req.query.limit || "20"), 10) || 20));
    const search = String(req.query.search || "").trim();

    const sellerItems = await OrderItem.find({ seller: sellerObjId }).select("_id order").lean();
    const sellerOrderIds = Array.from(new Set(sellerItems.map((it: any) => String(it.order)))).map(
      (id) => new mongoose.Types.ObjectId(id)
    );
    const sellerItemObjectIds = sellerItems.map((it: any) => it._id);

    const STAGES = ["awaiting_pickup", "in_transit", "not_booked", "delivered", "rto", "cancelled", "test"] as const;
    if (sellerOrderIds.length === 0) {
      return res.status(200).json({
        success: true,
        data: {
          rows: [],
          counts: Object.fromEntries(STAGES.map((s) => [s, 0])),
          warnings: 0,
          pagination: { page, limit, total: 0, pages: 1 },
        },
      });
    }

    const pipeline: any[] = [
      { $match: { _id: { $in: sellerOrderIds }, status: { $ne: "Pending" } } },
      { $unwind: "$fulfillmentGroups" },
      {
        $match: {
          "fulfillmentGroups.fulfillmentType": { $in: ["COURIER_SHIPPING", "THIRD_PARTY_API"] },
          $or: [
            { "fulfillmentGroups.seller": sellerObjId },
            { "fulfillmentGroups.items": { $in: sellerItemObjectIds } },
          ],
        },
      },
      {
        $project: {
          _id: 0,
          orderId: "$_id",
          orderNumber: 1,
          orderStatus: "$status",
          orderType: 1,
          paymentMethod: 1,
          paymentStatus: 1,
          total: "$fulfillmentGroups.subtotal",
          customerName: 1,
          customerPhone: 1,
          createdAt: 1,
          groupId: "$fulfillmentGroups.groupId",
          groupStatus: "$fulfillmentGroups.status",
          carrier: "$fulfillmentGroups.shippingDetails.carrier",
          awbNumber: "$fulfillmentGroups.shippingDetails.awbNumber",
          trackingUrl: "$fulfillmentGroups.shippingDetails.trackingUrl",
          shippedAt: "$fulfillmentGroups.shippingDetails.shippedAt",
          estimatedDelivery: "$fulfillmentGroups.shippingDetails.estimatedDelivery",
          externalOrderId: "$fulfillmentGroups.thirdPartyOrderDetails.externalOrderId",
          shipmentId: "$fulfillmentGroups.thirdPartyOrderDetails.shipmentId",
          carrierStatus: "$fulfillmentGroups.thirdPartyOrderDetails.status",
          lastError: "$fulfillmentGroups.thirdPartyOrderDetails.lastError",
          codAmount: "$fulfillmentGroups.thirdPartyOrderDetails.codAmount",
          providerId: "$fulfillmentGroups.thirdPartyOrderDetails.providerId",
          cancelRequestFailedAt: "$fulfillmentGroups.thirdPartyOrderDetails.cancelRequestFailedAt",
          cancelRequestError: "$fulfillmentGroups.thirdPartyOrderDetails.cancelRequestError",
        },
      },
      {
        $addFields: {
          booked: { $gt: [{ $strLenCP: { $ifNull: ["$externalOrderId", ""] } }, 0] },
          isTest: {
            $or: [
              { $eq: ["$providerId", "mock_provider"] },
              { $eq: [{ $indexOfCP: [{ $ifNull: ["$awbNumber", ""] }, "AWB-MOCK"] }, 0] },
              { $eq: [{ $indexOfCP: [{ $ifNull: ["$externalOrderId", ""] }, "MOCK_"] }, 0] },
            ],
          },
        },
      },
      {
        $addFields: {
          stage: {
            $switch: {
              branches: [
                { case: "$isTest", then: "test" },
                {
                  case: {
                    $or: [
                      { $eq: ["$groupStatus", "Cancelled"] },
                      { $eq: ["$carrierStatus", "Cancelled"] },
                      { $and: [{ $not: ["$booked"] }, { $in: ["$orderStatus", ["Cancelled", "Rejected"]] }] },
                    ],
                  },
                  then: "cancelled",
                },
                { case: { $eq: ["$carrierStatus", "Returned"] }, then: "rto" },
                {
                  case: { $or: [{ $eq: ["$groupStatus", "Delivered"] }, { $eq: ["$carrierStatus", "Delivered"] }] },
                  then: "delivered",
                },
                { case: { $not: ["$booked"] }, then: "not_booked" },
                {
                  case: { $in: ["$carrierStatus", ["Picked Up", "In Transit", "Out for Delivery", "Action Required"]] },
                  then: "in_transit",
                },
              ],
              default: "awaiting_pickup",
            },
          },
          orderClosedButShipmentLive: {
            $and: [
              "$booked",
              { $in: ["$orderStatus", ["Cancelled", "Rejected", "Returned"]] },
              { $ne: ["$groupStatus", "Cancelled"] },
              { $ne: ["$carrierStatus", "Cancelled"] },
              { $ne: ["$carrierStatus", "Delivered"] },
              { $ne: ["$carrierStatus", "Returned"] },
            ],
          },
          courierCancelFailed: {
            $and: [
              "$booked",
              { $ne: [{ $ifNull: ["$cancelRequestFailedAt", null] }, null] },
              { $ne: ["$groupStatus", "Cancelled"] },
              { $ne: ["$carrierStatus", "Cancelled"] },
              { $ne: ["$carrierStatus", "Delivered"] },
              { $ne: ["$carrierStatus", "Returned"] },
            ],
          },
        },
      },
      {
        $addFields: {
          orderClosedButShipmentLive: { $and: [{ $not: ["$isTest"] }, "$orderClosedButShipmentLive"] },
          courierCancelFailed: { $and: [{ $not: ["$isTest"] }, "$courierCancelFailed"] },
          notBookedReason: {
            $cond: [
              { $ne: ["$stage", "not_booked"] },
              null,
              {
                $switch: {
                  branches: [
                    { case: { $gt: [{ $strLenCP: { $ifNull: ["$lastError", ""] } }, 0] }, then: "booking_failed" },
                    {
                      case: {
                        $and: [
                          { $ne: [{ $toUpper: { $ifNull: ["$paymentMethod", ""] } }, "COD"] },
                          { $ne: ["$paymentStatus", "Paid"] },
                        ],
                      },
                      then: "awaiting_payment",
                    },
                    { case: { $in: ["$orderStatus", ["Pending", "Received"]] }, then: "awaiting_seller" },
                  ],
                  default: "accepted_not_booked",
                },
              },
            ],
          },
        },
      },
      {
        $addFields: {
          needsCourierCancel: { $or: ["$orderClosedButShipmentLive", "$courierCancelFailed"] },
        },
      },
    ];

    if (search) {
      const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const rx = new RegExp(escaped, "i");
      pipeline.push({
        $match: { $or: [{ orderNumber: rx }, { awbNumber: rx }, { externalOrderId: rx }, { customerName: rx }] },
      });
    }

    const listMatch = stage === "all" || !(STAGES as readonly string[]).includes(stage) ? {} : { stage };
    pipeline.push({
      $facet: {
        counts: [{ $group: { _id: "$stage", count: { $sum: 1 } } }],
        warnings: [{ $match: { needsCourierCancel: true } }, { $count: "count" }],
        total: [{ $match: listMatch }, { $count: "count" }],
        rows: [
          { $match: listMatch },
          { $sort: { createdAt: -1 } },
          { $skip: (page - 1) * limit },
          { $limit: limit },
        ],
      },
    });

    const [result] = await Order.aggregate(pipeline);
    const counts: Record<string, number> = Object.fromEntries(STAGES.map((s) => [s, 0]));
    for (const c of result?.counts || []) counts[c._id] = c.count;
    const total = result?.total?.[0]?.count || 0;

    return res.status(200).json({
      success: true,
      data: {
        rows: result?.rows || [],
        counts,
        warnings: result?.warnings?.[0]?.count || 0,
        pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) },
      },
    });
  }
);

/**
 * Retry Shiprocket shipment booking for a seller's unbooked / failed courier group.
 */
export const retrySellerCourierShipment = asyncHandler(
  async (req: Request, res: Response) => {
    const sellerId = (req as any).user?.userId;
    const { id } = req.params;
    const { groupId } = req.body || {};

    const isObjectId = mongoose.Types.ObjectId.isValid(id);
    const order: any = await Order.findOne(
      isObjectId ? { $or: [{ _id: id }, { orderNumber: id }] } : { orderNumber: id }
    );
    if (!order) {
      return res.status(404).json({ success: false, message: "Order not found" });
    }

    const sellerItems = await OrderItem.find({ order: order._id, seller: sellerId }).select("_id").lean();
    if (!sellerItems || sellerItems.length === 0) {
      return res.status(404).json({ success: false, message: "Order not found or not authorized" });
    }
    const sellerItemIds = new Set(sellerItems.map((it: any) => String(it._id)));

    if (["Cancelled", "Rejected", "Delivered", "Returned"].includes(String(order.status))) {
      return res.status(400).json({
        success: false,
        message: `Cannot book shipment because order is ${order.status}`,
      });
    }
    if (order.paymentMethod !== "COD" && order.paymentStatus !== "Paid") {
      return res.status(400).json({
        success: false,
        message: "Online payment must be Paid before booking a courier shipment.",
      });
    }

    const sellerCourierGroups = (order.fulfillmentGroups || []).filter((fg: any) => {
      const isCourier = fg.fulfillmentType === "COURIER_SHIPPING" || fg.fulfillmentType === "THIRD_PARTY_API";
      if (!isCourier) return false;
      const isOwn =
        (fg.seller && String(fg.seller) === String(sellerId)) ||
        (Array.isArray(fg.items) && fg.items.some((itId: any) => sellerItemIds.has(String(itId))));
      return isOwn && (!groupId || String(fg.groupId) === String(groupId));
    });

    const targetGroup = sellerCourierGroups.find(
      (g: any) => g.status !== "Cancelled" && !g.thirdPartyOrderDetails?.externalOrderId
    );
    if (!targetGroup) {
      return res.status(400).json({
        success: false,
        message: "No unbooked active courier shipment group found for this seller.",
      });
    }

    try {
      const { createEcommerceShipment } = await import("../../../services/shipping/shippingService");
      const booked = await createEcommerceShipment(order._id.toString(), targetGroup.groupId);
      return res.status(200).json({
        success: true,
        message: "Courier shipment booked successfully with Shiprocket.",
        data: {
          groupId: targetGroup.groupId,
          awbNumber: booked.shipmentResult?.awbNumber,
          externalOrderId: booked.shipmentResult?.externalOrderId,
        },
      });
    } catch (err: any) {
      const msg = String(err?.message || "Shiprocket booking failed").slice(0, 400);
      await Order.updateOne(
        { _id: order._id, "fulfillmentGroups.groupId": targetGroup.groupId },
        { $set: { "fulfillmentGroups.$.thirdPartyOrderDetails.lastError": `Courier booking failed: ${msg}` } }
      ).catch(() => undefined);
      return res.status(400).json({
        success: false,
        message: `Courier booking failed: ${msg}`,
      });
    }
  }
);

/**
 * Sync (or cancel if already closed in app) a seller's Shiprocket courier group.
 */
export const syncSellerCourierShipment = asyncHandler(
  async (req: Request, res: Response) => {
    const sellerId = (req as any).user?.userId;
    const { id } = req.params;
    const { groupId } = req.body || {};

    const isObjectId = mongoose.Types.ObjectId.isValid(id);
    const order: any = await Order.findOne(
      isObjectId ? { $or: [{ _id: id }, { orderNumber: id }] } : { orderNumber: id }
    );
    if (!order) {
      return res.status(404).json({ success: false, message: "Order not found" });
    }

    const sellerItems = await OrderItem.find({ order: order._id, seller: sellerId }).select("_id").lean();
    if (!sellerItems || sellerItems.length === 0) {
      return res.status(404).json({ success: false, message: "Order not found or not authorized" });
    }
    const sellerItemIds = new Set(sellerItems.map((it: any) => String(it._id)));

    const group: any = (order.fulfillmentGroups || []).find((fg: any) => {
      const isCourier = fg.fulfillmentType === "COURIER_SHIPPING" || fg.fulfillmentType === "THIRD_PARTY_API";
      if (!isCourier) return false;
      const isOwn =
        (fg.seller && String(fg.seller) === String(sellerId)) ||
        (Array.isArray(fg.items) && fg.items.some((itId: any) => sellerItemIds.has(String(itId))));
      return isOwn && (!groupId || String(fg.groupId) === String(groupId));
    });

    if (!group) {
      return res.status(404).json({ success: false, message: "Courier group not found for this seller" });
    }

    const isClosedOrder = ["Cancelled", "Rejected", "Returned"].includes(String(order.status));
    const hasFailedCancel = Boolean(group.thirdPartyOrderDetails?.cancelRequestFailedAt);
    if (!isClosedOrder && group.status !== "Cancelled" && !hasFailedCancel) {
      return res.status(400).json({
        success: false,
        message: "Order is still active. Only closed/cancelled shipments can be cancelled at Shiprocket.",
      });
    }

    const externalOrderId = String(group.thirdPartyOrderDetails?.externalOrderId || "").trim();
    const providerId = group.thirdPartyOrderDetails?.providerId;
    const markCancelled = async () => {
      await Order.updateOne(
        { _id: order._id, "fulfillmentGroups.groupId": group.groupId },
        {
          $set: {
            "fulfillmentGroups.$.status": "Cancelled",
            ...(group.thirdPartyOrderDetails ? { "fulfillmentGroups.$.thirdPartyOrderDetails.status": "Cancelled" } : {}),
          },
          ...(group.thirdPartyOrderDetails
            ? {
                $unset: {
                  "fulfillmentGroups.$.thirdPartyOrderDetails.cancelRequestFailedAt": 1,
                  "fulfillmentGroups.$.thirdPartyOrderDetails.cancelRequestError": 1,
                },
              }
            : {}),
        }
      );
    };

    if (!externalOrderId || providerId === "mock_provider") {
      await markCancelled();
      return res.status(200).json({ success: true, message: "Shipment marked as Cancelled." });
    }

    const { shiprocketHttpClient } = await import("../../../services/shipping/shiprocketHttpClient");
    const { getShippingProvider } = await import("../../../services/shipping/shippingService");
    if ((!providerId || providerId === "shiprocket") && shiprocketHttpClient.hasCredentials()) {
      try {
        const srRes: any = await shiprocketHttpClient.request({
          method: "GET",
          url: `/v1/external/orders/show/${externalOrderId}`,
        });
        const srOrder = srRes?.data || srRes;
        const srStatus = String(srOrder?.status || "").trim().toUpperCase();
        if (srStatus === "CANCELED" || srStatus === "CANCELLED") {
          await markCancelled();
          return res.status(200).json({
            success: true,
            message: `Synced: Shiprocket order #${externalOrderId} was already cancelled.`,
          });
        }
        if (srStatus === "DELIVERED" || srStatus === "RTO DELIVERED") {
          return res.status(400).json({
            success: false,
            message: `Cannot cancel: Shiprocket reports order #${externalOrderId} is ${srStatus}.`,
          });
        }
      } catch {
        // Proceed to cancel attempt below
      }
    }

    const provider = getShippingProvider(providerId);
    const cancelRes = await provider.cancelShipment(externalOrderId, `Order ${order.status} in app (Seller)`);
    if (cancelRes.success) {
      await markCancelled();
      return res.status(200).json({
        success: true,
        message: `Shiprocket order #${externalOrderId} cancelled and synced.`,
      });
    }

    return res.status(400).json({
      success: false,
      message: cancelRes.message || "Could not cancel shipment at Shiprocket.",
    });
  }
);
