import { Request, Response } from "express";
import mongoose from "mongoose";
import { asyncHandler } from "../../../utils/asyncHandler";
import Order from "../../../models/Order";
import OrderItem from "../../../models/OrderItem";
import Delivery from "../../../models/Delivery";
import DeliveryAssignment from "../../../models/DeliveryAssignment";
import Return from "../../../models/Return";
import { notifySellersOfOrderUpdate } from "../../../services/sellerNotificationService";
import { Server as SocketIOServer } from "socket.io";
import { notifyDeliveryBoyOfAssignment } from "../../../services/orderNotificationService";
import {
  calculateCODOrderBreakdown,
  getOrderEarningBreakdown as getOrderEarningBreakdownService,
} from "../../../services/commissionService";
import Seller from "../../../models/Seller";
import { computeShippingRecovery } from "../../../services/shipping/shippingRecoveryService";
import { syncShipmentProviderCharges } from "../../../services/shipping/shippingService";
import { createApprovedReturnLogistics, ReturnLogisticsError } from "../../../services/returnShippingService";
import { recordReturn } from "../../../services/inventoryService";
import {
  canonicalizeOrderStatus,
  validateOrderStatusTransition,
} from "../../../services/orderStatusTransitionService";
import {
  assignDeliveryPartnerToOrder,
  getAvailableDeliveryPartnersForOrder,
} from "../../../services/orderDeliveryAssignmentService";

/**
 * Get all orders with filters
 */
export const getAllOrders = asyncHandler(
  async (req: Request, res: Response) => {
    const {
      page = 1,
      limit = 10,
      status,
      paymentStatus,
      seller,
      dateFrom,
      dateTo,
      search,
      channel,
    } = req.query;

    const query: any = { status: { $ne: "Pending" } };
    const andConditions: any[] = [];

    if (status) {
      if (status === "Tracking") {
        query.deliveryBoy = { $exists: true, $ne: null };
        query.status = {
          $nin: ["Delivered", "Cancelled", "Rejected", "Returned"],
        };
      } else {
        query.status = status;
      }
    }
    if (paymentStatus) query.paymentStatus = paymentStatus;
    if (dateFrom || dateTo) {
      query.orderDate = {};
      if (dateFrom) query.orderDate.$gte = new Date(dateFrom as string);
      if (dateTo) {
        // Date-only values (YYYY-MM-DD) must include the whole end day
        const to = new Date(dateTo as string);
        if (/^\d{4}-\d{2}-\d{2}$/.test(String(dateTo))) {
          to.setHours(23, 59, 59, 999);
        }
        query.orderDate.$lte = to;
      }
    }
    if (search) {
      const escaped = String(search).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      andConditions.push({
        $or: [
          { orderNumber: { $regex: escaped, $options: "i" } },
          { customerName: { $regex: escaped, $options: "i" } },
          { customerEmail: { $regex: escaped, $options: "i" } },
          { customerPhone: { $regex: escaped, $options: "i" } },
          { "deliveryAddress.address": { $regex: escaped, $options: "i" } },
        ],
      });
    }

    // Channel filter: offline = POS / in-store counter sales, online = app/web orders
    if (channel === "offline") {
      andConditions.push({
        $or: [{ isPosOrder: true }, { orderNumber: { $regex: "^POS-" } }],
      });
    } else if (channel === "online") {
      andConditions.push({ isPosOrder: { $ne: true } });
      andConditions.push({ orderNumber: { $not: /^POS-/ } });
    }

    if (andConditions.length) query.$and = andConditions;

    // If seller filter, need to check order items
    if (seller && seller !== "all") {
      if (!mongoose.Types.ObjectId.isValid(seller as string)) {
        return res.status(400).json({ success: false, message: "Invalid seller id" });
      }
      const orderItems = await OrderItem.find({ seller }).distinct("order");
      query._id = { $in: orderItems };
    }

    const limitNum = Math.min(Math.max(parseInt(limit as string) || 10, 1), 10000);
    const pageNum = Math.max(parseInt(page as string) || 1, 1);
    const skip = (pageNum - 1) * limitNum;

    const ALLOWED_SORT_FIELDS: Record<string, string> = {
      orderDate: "orderDate",
      orderNumber: "orderNumber",
      customerName: "customerName",
      total: "total",
      amount: "total",
      status: "status",
      createdAt: "createdAt",
    };
    const sortField = ALLOWED_SORT_FIELDS[String(req.query.sortBy || "")] || "orderDate";
    const sortDir = String(req.query.sortOrder || "desc").toLowerCase() === "asc" ? 1 : -1;

    const [orders, total, statsAgg] = await Promise.all([
      Order.find(query)
        .populate("customer", "name email phone")
        .populate("deliveryBoy", "name mobile")
        .populate({
          path: "items",
          populate: {
            path: "seller",
            select: "sellerName storeName",
          },
        })
        .sort({ [sortField]: sortDir })
        .skip(skip)
        .limit(limitNum),
      Order.countDocuments(query),
      Order.aggregate([
        { $match: query },
        {
          $group: {
            _id: null,
            totalRevenue: { $sum: { $ifNull: ["$total", 0] } },
            deliveredCount: {
              $sum: { $cond: [{ $eq: ["$status", "Delivered"] }, 1, 0] },
            },
            inProgressCount: {
              $sum: {
                $cond: [
                  {
                    $in: [
                      "$status",
                      ["Received", "Processed", "Shipped", "Out for Delivery", "Pending"],
                    ],
                  },
                  1,
                  0,
                ],
              },
            },
          },
        },
      ]),
    ]);

    const s = statsAgg[0] || {};

    return res.status(200).json({
      success: true,
      message: "Orders fetched successfully",
      data: orders,
      stats: {
        totalCount: total,
        totalRevenue: s.totalRevenue || 0,
        deliveredCount: s.deliveredCount || 0,
        inProgressCount: s.inProgressCount || 0,
      },
      pagination: {
        page: pageNum,
        limit: limitNum,
        total,
        pages: Math.ceil(total / limitNum),
      },
    });
  },
);

/**
 * Settlement page: list delivered orders with COD breakdown (admin view).
 * Recent COD Self-assign delivery orders appear at top; then by orderDate desc.
 */
export const getSettlementOrders = asyncHandler(
  async (req: Request, res: Response) => {
    const { page = 1, limit = 20 } = req.query;
    const match: any = { status: "Delivered", paymentMethod: "COD" };
    const pageNum = Math.max(1, parseInt(page as string, 10) || 1);
    const limitNum = Math.max(1, parseInt(limit as string, 10) || 20);
    const skip = (pageNum - 1) * limitNum;

    const [orders, total] = await Promise.all([
      Order.aggregate([
        { $match: match },
        {
          $addFields: {
            sortCodSelf: {
              $cond: [
                { $and: [{ $eq: ["$paymentMethod", "COD"] }, { $eq: ["$deliveryPreference", "Self"] }] },
                1,
                0,
              ],
            },
          },
        },
        { $sort: { sortCodSelf: -1, orderDate: -1 } },
        { $skip: skip },
        { $limit: limitNum },
        { $lookup: { from: "deliveries", localField: "deliveryBoy", foreignField: "_id", as: "deliveryBoyDoc" } },
        { $unwind: { path: "$deliveryBoyDoc", preserveNullAndEmptyArrays: true } },
        {
          $project: {
            orderNumber: 1,
            orderDate: 1,
            paymentMethod: 1,
            total: 1,
            shipping: 1,
            deliveryPreference: 1,
            status: 1,
            deliveryBoy: { $ifNull: ["$deliveryBoyDoc", null] },
          },
        },
      ]),
      Order.countDocuments(match),
    ]);

    const ordersWithBreakdown = await Promise.all(
      orders.map(async (order: any) => {
        let codBreakdown = null;
        if (order.paymentMethod === "COD") {
          try {
            codBreakdown = await calculateCODOrderBreakdown(order._id.toString());
            codBreakdown = {
              ...codBreakdown,
              sellerEarningsList: Array.from(codBreakdown.sellerEarnings.entries()).map(
                ([sellerId, amount]) => ({ sellerId, amount }),
              ),
              note: codBreakdown.isSelfAssign
                ? "Legacy Self-Assign (historical): Delivery boy has no share; delivery fee belongs to platform."
                : undefined,
            };
          } catch {
            // ignore
          }
        }
        return { order, codBreakdown };
      }),
    );

    return res.status(200).json({
      success: true,
      data: { orders: ordersWithBreakdown, total, page: pageNum, limit: limitNum, pages: Math.ceil(total / limitNum) },
    });
  },
);

/**
 * Get COD order breakdown (admin view: seller earnings, admin commission, delivery boy / Self Assign note)
 */
export const getOrderCODBreakdown = asyncHandler(
  async (req: Request, res: Response) => {
    const { id } = req.params;
    const order = await Order.findById(id).select("paymentMethod deliveryPreference");
    if (!order) {
      return res.status(404).json({ success: false, message: "Order not found" });
    }
    if (order.paymentMethod !== "COD") {
      return res.status(400).json({
        success: false,
        message: "COD breakdown is only available for COD orders",
      });
    }
    const breakdown = await calculateCODOrderBreakdown(id);
    const sellerEarningsList = Array.from(breakdown.sellerEarnings.entries()).map(
      ([sellerId, amount]) => ({ sellerId, amount }),
    );
    return res.status(200).json({
      success: true,
      data: {
        ...breakdown,
        sellerEarningsList,
        note: breakdown.isSelfAssign
          ? "Legacy Self-Assign (historical): Delivery boy has no share; delivery fee belongs to platform."
          : undefined,
      },
    });
  },
);

/**
 * Shipping cost recovery: customer shipping + COD charge vs the carrier's freight + COD fee.
 * GET /admin/orders/:id/shipping-recovery
 */
export const getOrderShippingRecovery = asyncHandler(
  async (req: Request, res: Response) => {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: "Invalid order id" });
    }
    const order = await Order.findById(id)
      .select("paymentMethod subtotal codCharge ecomCodCharge fulfillmentGroups")
      .lean();
    if (!order) return res.status(404).json({ success: false, message: "Order not found" });
    return res.status(200).json({ success: true, data: computeShippingRecovery(order) });
  },
);

/**
 * Re-read the carrier's actual charges for the order's booked shipments (read-only towards the carrier).
 * POST /admin/orders/:id/shipping-recovery/refresh
 */
export const refreshOrderShippingRecovery = asyncHandler(
  async (req: Request, res: Response) => {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: "Invalid order id" });
    }
    const exists = await Order.exists({ _id: id });
    if (!exists) return res.status(404).json({ success: false, message: "Order not found" });
    let updated = 0;
    try {
      updated = await syncShipmentProviderCharges(id);
    } catch (e: any) {
      return res.status(502).json({ success: false, message: `Could not read carrier charges: ${e?.message || e}` });
    }
    const order = await Order.findById(id)
      .select("paymentMethod subtotal codCharge ecomCodCharge fulfillmentGroups")
      .lean();
    return res.status(200).json({
      success: true,
      message: updated > 0
        ? `Carrier charges updated for ${updated} shipment${updated === 1 ? "" : "s"}.`
        : "No carrier charges available yet (the shipment may not have an AWB yet).",
      data: computeShippingRecovery(order),
    });
  },
);

/**
 * Get earning breakdown for any order (COD or Online): admin commission, seller earnings, delivery split
 */
export const getOrderEarningBreakdown = asyncHandler(
  async (req: Request, res: Response) => {
    const { id } = req.params;
    const order = await Order.findById(id).select("paymentMethod deliveryPreference");
    if (!order) {
      return res.status(404).json({ success: false, message: "Order not found" });
    }
    const breakdown = await getOrderEarningBreakdownService(id);
    const sellerEarningsList = await Promise.all(
      Array.from(breakdown.sellerEarnings.entries()).map(
        async ([sellerId, amount]) => {
          const seller = await Seller.findById(sellerId).select("sellerName storeName isPlatform").lean();
          const name = seller?.storeName || seller?.sellerName || sellerId;
          // isPlatform: Olovely's own stock — this "seller share" is platform revenue, not a payout.
          return { sellerId, amount, sellerName: name, isPlatform: Boolean((seller as any)?.isPlatform) };
        },
      ),
    );
    const { sellerEarnings: _m, ...rest } = breakdown as any;
    const payload = {
      ...rest,
      sellerEarningsList,
      note: breakdown.isSelfAssign
        ? "Self Assign: Delivery charge goes to seller(s). Delivery boy has no share."
        : "Delivery partner gets delivery share; rest is admin.",
    };
    return res.status(200).json({ success: true, data: payload });
  },
);

/**
 * Get order by ID
 */
export const getOrderById = asyncHandler(
  async (req: Request, res: Response) => {
    const { id } = req.params;

    const isObjectId = mongoose.Types.ObjectId.isValid(id);
    const orderQuery = isObjectId ? { $or: [{ _id: id }, { orderNumber: id }] } : { orderNumber: id };

    const order = await Order.findOne(orderQuery)
      .populate("customer", "name email phone")
      .populate("deliveryBoy", "name mobile email")
      .populate({
        path: "items",
        populate: [
          {
            path: "product",
            select: "productName mainImage",
          },
          {
            path: "seller",
            select: "sellerName storeName",
          },
        ],
      })
      .populate("cancelledBy", "firstName lastName")
      .populate(
        "fulfillmentGroups.seller",
        "storeName sellerName isPlatform shippingConfig.pickupCity shippingConfig.pickupPincode shippingConfig.shiprocketPickupLocationName",
      );

    if (!order) {
      return res.status(404).json({
        success: false,
        message: "Order not found",
      });
    }

    return res.status(200).json({
      success: true,
      message: "Order fetched successfully",
      data: order,
    });
  },
);

/**
 * Mark COD order as paid to admin (seller/delivery boy paid; order will leave seller settlement pending list)
 */
export const markOrderCODPaid = asyncHandler(
  async (req: Request, res: Response) => {
    const { id } = req.params;
    const order = await Order.findById(id).select("paymentMethod status codPaidToAdminAt");
    if (!order) {
      return res.status(404).json({ success: false, message: "Order not found" });
    }
    if (order.paymentMethod !== "COD") {
      return res.status(400).json({ success: false, message: "Only COD orders can be marked as paid" });
    }
    if (order.codPaidToAdminAt) {
      return res.status(400).json({ success: false, message: "COD for this order is already marked as paid" });
    }
    // Rider cash is settled through Cash Collection, courier cash through a verified Shiprocket
    // remittance (B-4). This endpoint only confirms cash for legacy rider-less COD orders.
    const fullOrder = await Order.findById(id).select("deliveryBoy fulfillmentGroups");
    const hasRider = !!fullOrder?.deliveryBoy ||
      (fullOrder?.fulfillmentGroups || []).some((g: any) => g.fulfillmentType === "LOCAL_DELIVERY" && g.deliveryBoy);
    if (hasRider) {
      return res.status(400).json({
        success: false,
        message: "This order was delivered by an Olovely rider. Record the rider's cash in Cash Collection instead.",
      });
    }
    order.codPaidToAdminAt = new Date();
    await order.save();
    const { settleUnassignedCod } = await import("../../../services/commissionService");
    const settled = await settleUnassignedCod(id);
    return res.status(200).json({
      success: true,
      message: "COD marked as received. Seller earnings move to escrow until their return window ends.",
      data: { orderId: order._id, codPaidToAdminAt: order.codPaidToAdminAt, settlement: settled },
    });
  },
);

/**
 * Update order status with authoritative state transition validation
 */
export const updateOrderStatus = asyncHandler(
  async (req: Request, res: Response) => {
    const { id } = req.params;
    const { status, adminNotes, fulfillmentScope, deliveryPreference } = req.body;

    const canonicalStatus = canonicalizeOrderStatus(status);
    if (!canonicalStatus) {
      return res.status(400).json({
        success: false,
        code: "INVALID_STATUS",
        message: `Invalid status: "${status}"`,
      });
    }

    const existingOrder = await Order.findById(id).populate("items");
    if (!existingOrder) {
      return res.status(404).json({ success: false, message: "Order not found" });
    }

    const channel = existingOrder.orderType as any;

    // Check transition validity from existingOrder.status to canonicalStatus
    const transitionCheck = validateOrderStatusTransition(existingOrder.status, canonicalStatus, channel);
    if (!transitionCheck.valid) {
      return res.status(400).json({
        success: false,
        code: transitionCheck.code || "INVALID_STATUS_TRANSITION",
        message: transitionCheck.message,
      });
    }

    // Platform QC items acceptance/rejection
    const hasPlatformQcItems = (existingOrder.items as any[])?.some(
      (it: any) => it.ownerType === "PLATFORM" && it.productType === "QUICK_COMMERCE"
    );

    if (
      (fulfillmentScope === "PLATFORM_QC" || (hasPlatformQcItems && (existingOrder.status === "Received" || existingOrder.status === "Pending"))) &&
      (canonicalStatus === "Accepted" || canonicalStatus === "Rejected")
    ) {
      if (["Cancelled", "Rejected", "Delivered", "Returned"].includes(existingOrder.status)) {
        return res.status(409).json({
          success: false,
          code: "INVALID_STATUS_TRANSITION",
          message: `Order cannot be changed because it is already ${existingOrder.status}`,
        });
      }

      const platformQcFilter = {
        order: existingOrder._id,
        ownerType: "PLATFORM",
        productType: "QUICK_COMMERCE",
        sellerStatus: "Pending",
        status: { $ne: "Cancelled" },
      };

      if (canonicalStatus === "Accepted") {
        await OrderItem.updateMany(platformQcFilter, {
          $set: { sellerStatus: "Accepted" },
        });

        if (deliveryPreference === "Self") {
          return res.status(400).json({
            success: false,
            message: "Self-delivery is not supported. Please assign an Olovely delivery partner.",
          });
        }

        if (deliveryPreference) {
          existingOrder.deliveryPreference = "Admin";
          await existingOrder.save();
        }
      } else {
        const pendingPlatformItems = await OrderItem.find(platformQcFilter);

        for (const pendingItem of pendingPlatformItems) {
          const claimedItem = await OrderItem.findOneAndUpdate(
            { _id: pendingItem._id, sellerStatus: "Pending", status: { $ne: "Cancelled" } },
            { $set: { sellerStatus: "Rejected", status: "Cancelled" } },
            { new: false },
          );
          if (!claimedItem) continue;

          try {
            await recordReturn(
              claimedItem.product.toString(),
              claimedItem.variationId?.toString() || null,
              claimedItem.quantity,
              existingOrder._id.toString(),
              claimedItem._id.toString(),
              (req as any).user?.userId,
            );
          } catch (inventoryError) {
            await OrderItem.updateOne(
              { _id: claimedItem._id, sellerStatus: "Rejected", status: "Cancelled" },
              { $set: { sellerStatus: "Pending", status: "Pending" } },
            );
            throw inventoryError;
          }
        }
      }

      const io: SocketIOServer = req.app.get("io");
      const { recomputeOrderFulfillment } = await import("../../../services/orderFulfillmentOrchestrator");
      await recomputeOrderFulfillment(existingOrder._id.toString(), io);

      // Rejected platform items: refund (prepaid) or reduce COD for them. Idempotent; stock was
      // already restored above with the same key, and a full rejection was settled by the
      // orchestrator.
      if (canonicalStatus === "Rejected") {
        const { settleCancelledOrderItems } = await import("../../../services/orderPartCancellationService");
        const rejectedPlatformItems = await OrderItem.find({
          order: existingOrder._id, ownerType: "PLATFORM", productType: "QUICK_COMMERCE", sellerStatus: "Rejected",
        }).select("_id");
        const settlement = await settleCancelledOrderItems(
          existingOrder._id.toString(),
          rejectedPlatformItems.map((item: any) => String(item._id)),
          { reason: "Platform items rejected by admin" },
        );
        if (!settlement.success) console.error(`[ADMIN REJECT] Settlement failed for order ${existingOrder.orderNumber}: ${settlement.message}`);
      }

      const updatedOrder = await Order.findById(existingOrder._id)
        .populate("customer", "name email phone")
        .populate("deliveryBoy", "name mobile")
        .populate("items");

      return res.status(200).json({
        success: true,
        message: `Platform Quick Commerce items ${canonicalStatus.toLowerCase()} successfully`,
        data: updatedOrder,
      });
    }

    // Normal valid transitions (Processed, Shipped, Picked up, On the way, Out for Delivery, Delivered, Cancelled)
    const updateData: any = { status: canonicalStatus };
    if (adminNotes) updateData.adminNotes = adminNotes;

    if (canonicalStatus === "Delivered") {
      updateData.deliveredAt = new Date();
      updateData.deliveryBoyStatus = "Delivered";
    }

    // Admin "Rejected" closes the order exactly like "Cancelled": the courier booking must be
    // cancelled at the carrier (otherwise the pickup stays live and freight stays charged), items
    // cancelled, stock restored, commissions cancelled and paid money refunded. Only the final
    // order status differs (it stays "Rejected").
    const isClosingOrder = canonicalStatus === "Cancelled" || canonicalStatus === "Rejected";
    const closeVerb = canonicalStatus === "Rejected" ? "rejected" : "cancelled";

    if (isClosingOrder) {
      if (["Delivered", "Cancelled", "Rejected", "Returned"].includes(existingOrder.status)) {
        return res.status(400).json({
          success: false,
          code: "INVALID_STATUS_TRANSITION",
          message: `Order cannot be ${closeVerb} as it is already ${existingOrder.status}`,
        });
      }

      // Cancel booked courier shipments with the carrier BEFORE refunding/cancelling locally.
      const { cancelCourierShipmentsForOrder, isCourierGroupPastPickup } = await import(
        "../../../services/shipping/shippingService"
      );
      const pickedUpGroup: any = (existingOrder.fulfillmentGroups || []).find((g: any) => isCourierGroupPastPickup(g));
      if (pickedUpGroup) {
        return res.status(400).json({
          success: false,
          code: "COURIER_ALREADY_PICKED_UP",
          message: `Order cannot be ${closeVerb}: the courier has already picked up the shipment (Carrier Status: ${pickedUpGroup.thirdPartyOrderDetails?.status || pickedUpGroup.status})`,
        });
      }
      const closeReason = adminNotes || `Order ${closeVerb} by Admin`;
      const courierResults = await cancelCourierShipmentsForOrder(existingOrder._id.toString(), {
        reason: closeReason,
      });
      const failedCourier = courierResults.find((r) => !r.success);
      if (failedCourier) {
        return res.status(400).json({
          success: false,
          code: "COURIER_CANCELLATION_FAILED",
          message: `Order was not ${closeVerb}: the courier shipment could not be cancelled at the carrier (${failedCourier.message}). Nothing was changed or refunded.`,
        });
      }

      // Cancels items, restores stock, cancels commissions and refunds paid money. It marks the
      // order "Cancelled"; for a rejection the update below then sets the final status "Rejected".
      const { handleOnlineOrderCancellation } = await import(
        "../../../services/refundSettlementService"
      );
      const refundRes = await handleOnlineOrderCancellation(
        existingOrder._id.toString(),
        closeReason
      );

      if (!refundRes.success) {
        return res.status(400).json({
          success: false,
          message: `Admin ${closeVerb === "rejected" ? "rejection" : "cancellation"} failed: ${refundRes.message}`,
        });
      }

      updateData.cancelledAt = new Date();
      updateData.cancelledBy = (req as any).user?.userId;
    }

    // Update LOCAL_DELIVERY fulfillment groups if any
    if (existingOrder.fulfillmentGroups && existingOrder.fulfillmentGroups.length > 0) {
      updateData.fulfillmentGroups = existingOrder.fulfillmentGroups.map((fg: any) => {
        const fgObj = fg.toObject ? fg.toObject() : { ...fg };
        if (fgObj.fulfillmentType === "LOCAL_DELIVERY") {
          if (canonicalStatus === "Processed" && fgObj.status === "Pending") {
            fgObj.status = "Processing";
          } else if (canonicalStatus === "Picked up" || canonicalStatus === "Shipped") {
            fgObj.status = "Shipped";
          } else if (canonicalStatus === "Out for Delivery" || canonicalStatus === "On the way") {
            fgObj.status = "OutForDelivery";
          } else if (canonicalStatus === "Delivered") {
            fgObj.status = "Delivered";
          } else if (isClosingOrder) {
            fgObj.status = "Cancelled";
          }
        } else if (
          isClosingOrder &&
          (fgObj.fulfillmentType === "COURIER_SHIPPING" || fgObj.fulfillmentType === "THIRD_PARTY_API")
        ) {
          // Courier bookings were cancelled with the carrier above; this array is written back
          // wholesale, so it must carry that state or it would overwrite it with stale values.
          fgObj.status = "Cancelled";
          if (fgObj.thirdPartyOrderDetails) fgObj.thirdPartyOrderDetails.status = "Cancelled";
        }
        return fgObj;
      });
    }

    const order = await Order.findByIdAndUpdate(id, updateData, {
      new: true,
      runValidators: true,
    })
      .populate("customer", "name email phone")
      .populate("deliveryBoy", "name mobile")
      .populate("items");

    if (!order) {
      return res.status(404).json({
        success: false,
        message: "Order not found",
      });
    }

    // Release first-order free shipping claim if order is Cancelled or Rejected
    if ((canonicalStatus === "Cancelled" || canonicalStatus === "Rejected") && order.firstOrderFreeShippingApplied) {
      try {
        const { releaseFirstOrderFreeShippingClaim } = await import("../../../services/shipping/shippingPromotionService");
        const custId = (order.customer as any)?._id || order.customer;
        await releaseFirstOrderFreeShippingClaim(custId);
      } catch (relErr) {
        console.error("Error releasing first order free shipping claim on admin cancel/reject:", relErr);
      }
    }
    if (canonicalStatus === "Cancelled" || canonicalStatus === "Rejected") {
      const { releasePromotionUsageSafely } = await import("../../../services/promotionService");
      await releasePromotionUsageSafely(order, "admin cancel/reject");
    }

    const io: SocketIOServer = req.app.get("io");

    // Distribute commissions if order is delivered
    if (canonicalStatus === "Delivered" && existingOrder.status !== "Delivered") {
      try {
        // One idempotent hook: rider COD cash, courier COD pending record, prepaid escrow settlement
        const { recordDeliveryFinancials } = await import("../../../services/commissionService");
        const res: any = await recordDeliveryFinancials(id);
        if (res && res.success === false) console.error(`Delivery financials failed for order ${id}: ${res.message}`);
      } catch (error) {
        console.error("Error distributing commissions:", error);
      }
    }

    // Real-time broadcast
    if (io) {
      io.to(`order-${order._id}`).emit("order-updated", {
        orderId: order._id,
        orderNumber: order.orderNumber,
        status: order.status,
        deliveryBoyStatus: order.deliveryBoyStatus,
      });
    }

    // Notify customer of order status change (idempotently with eventId)
    if (order.customer && existingOrder.status !== canonicalStatus) {
      try {
        const { sendOrderStatusNotification } = await import(
          "../../../services/notificationService"
        );
        const customerId = (order.customer as any)._id?.toString() || order.customer.toString();
        sendOrderStatusNotification(order._id.toString(), customerId, canonicalStatus, io).catch((e) =>
          console.error("Error sending customer order status notification:", e)
        );
      } catch (notifErr) {
        console.error("Error importing notificationService:", notifErr);
      }
    }

    return res.status(200).json({
      success: true,
      message: "Order status updated successfully",
      data: order,
    });
  },
);

/**
 * Get available delivery partners for order (Admin manual assignment)
 */
export const getAvailableDeliveryPartners = asyncHandler(
  async (req: Request, res: Response) => {
    const { id } = req.params;
    const result = await getAvailableDeliveryPartnersForOrder(id, {
      role: "Admin",
      userId: (req as any).user?.userId || "admin",
    });
    return res.status(result.statusCode || 200).json(result);
  },
);

/**
 * Assign delivery boy to order (Admin manual assignment)
 */
export const assignDeliveryBoy = asyncHandler(
  async (req: Request, res: Response) => {
    const { id } = req.params;
    const { deliveryBoyId } = req.body;
    const io: SocketIOServer = req.app.get("io");
    const result = await assignDeliveryPartnerToOrder(
      id,
      deliveryBoyId,
      { role: "Admin", userId: (req as any).user?.userId || "admin" },
      io
    );
    return res.status(result.statusCode || 200).json(result);
  },
);

/**
 * Get orders by status
 */
export const getOrdersByStatus = asyncHandler(
  async (req: Request, res: Response) => {
    const { status } = req.params;
    const { page = 1, limit = 10, search, dateFrom, dateTo, seller } = req.query;
    const pageNum = Math.max(1, parseInt(page as string, 10) || 1);
    const limitNum = Math.max(1, parseInt(limit as string, 10) || 10);

    const validStatuses = [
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
    ];

    const matchedStatus = validStatuses.find(
      (s) => s.toLowerCase() === status.toLowerCase()
    );

    if (!matchedStatus) {
      return res.status(400).json({
        success: false,
        message: `Invalid status. Must be one of: ${validStatuses.join(", ")}`,
      });
    }

    const skip = (pageNum - 1) * limitNum;

    // Support both 'Out for Delivery' and 'Out For Delivery' in query
    const statusQuery = matchedStatus === "Out for Delivery"
      ? { $in: ["Out for Delivery", "Out For Delivery"] }
      : matchedStatus;

    const query: any = { status: statusQuery };
    if (seller && seller !== "all" && seller !== "All Sellers") {
      if (!mongoose.Types.ObjectId.isValid(seller as string)) {
        return res.status(400).json({ success: false, message: "Invalid seller id" });
      }
      const sellerOrderIds = await OrderItem.find({ seller }).distinct("order");
      query._id = { $in: sellerOrderIds };
    }
    if (dateFrom || dateTo) {
      query.orderDate = {};
      if (dateFrom) {
        const from = new Date(dateFrom as string);
        if (!isNaN(from.getTime())) query.orderDate.$gte = from;
      }
      if (dateTo) {
        const to = new Date(dateTo as string);
        if (!isNaN(to.getTime())) {
          if (!/T\d{2}:/.test(String(dateTo))) to.setHours(23, 59, 59, 999);
          query.orderDate.$lte = to;
        }
      }
    }
    if (search) {
      const safeSearch = String(search).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      query.$or = [
        { orderNumber: { $regex: safeSearch, $options: "i" } },
        { customerName: { $regex: safeSearch, $options: "i" } },
        { customerPhone: { $regex: safeSearch, $options: "i" } },
        { customerEmail: { $regex: safeSearch, $options: "i" } },
      ];
    }

    const [orders, total] = await Promise.all([
      Order.find(query)
        .populate("customer", "name email phone")
        .populate("deliveryBoy", "name mobile")
        .populate("items")
        .sort({ orderDate: -1 })
        .skip(skip)
        .limit(limitNum),
      Order.countDocuments(query),
    ]);

    return res.status(200).json({
      success: true,
      message: `Orders with status ${status} fetched successfully`,
      data: orders,
      pagination: {
        page: pageNum,
        limit: limitNum,
        total,
        pages: Math.ceil(total / limitNum),
      },
    });
  },
);

/**
 * Get all return requests
 */
export const getReturnRequests = asyncHandler(
  async (req: Request, res: Response) => {
    const {
      page = 1,
      limit = 10,
      search = "",
      status,
      seller,
      dateFrom,
      dateTo,
      sortBy = "createdAt",
      sortOrder = "desc",
    } = req.query;

    const query: any = {};

    // Status filter
    if (status && status !== "all") {
      query.status = status;
    }

    // Date filter
    if (dateFrom || dateTo) {
      query.createdAt = {};
      if (dateFrom) {
        const from = new Date(dateFrom as string);
        if (!isNaN(from.getTime())) query.createdAt.$gte = from;
      }
      if (dateTo) {
        const to = new Date(dateTo as string);
        if (!isNaN(to.getTime())) {
          if (!/T\d{2}:/.test(String(dateTo))) to.setHours(23, 59, 59, 999);
          query.createdAt.$lte = to;
        }
      }
    }

    // Search filter (complex because we need to search populated fields)
    // For now, simpler implementation - search by order ID or return reason or customer
    if (search) {
      const safeSearch = String(search).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      // Find orders matching search first
      const orders = await Order.find({
        orderNumber: { $regex: safeSearch, $options: "i" },
      }).select("_id");
      const orderIds = orders.map((o) => o._id);

      query.$or = [
        { order: { $in: orderIds } },
        { reason: { $regex: safeSearch, $options: "i" } },
        { description: { $regex: safeSearch, $options: "i" } },
      ];
    }

    // Seller filter requires looking up order items
    if (seller && seller !== "all") {
      // Find order items for this seller
      const orderItems = await OrderItem.find({ seller }).select("_id");
      const orderItemIds = orderItems.map((oi) => oi._id);
      query.orderItem = { $in: orderItemIds };
    }

    const retPage = Math.max(1, parseInt(page as string, 10) || 1);
    const retLimit = Math.max(1, parseInt(limit as string, 10) || 10);
    const skip = (retPage - 1) * retLimit;
    const sort: any = {};
    sort[sortBy as string] = sortOrder === "asc" ? 1 : -1;

    const [requests, total] = await Promise.all([
      Return.find(query)
        .populate("order", "orderNumber")
        .populate("customer", "name email phone")
        .populate({
          path: "orderItem",
          populate: {
            path: "product",
            select: "productName mainImage",
          },
        })
        .sort(sort)
        .skip(skip)
        .limit(retLimit),
      Return.countDocuments(query),
    ]);

    // Transform logic to match frontend expectations if necessary
    // AdminReturnRequest.tsx expects: _id, orderItemId, userName, productName, variant, price, quantity, total, status, requestedAt
    // It seems flattened. Let's send structured data and let frontend handle it, or flatten it here.
    // The frontend uses "request.orderItemId", "request.userName", "request.productName" etc.
    // This implies a flattened structure.

    const transformedRequests = requests.map((req: any) => ({
      _id: req._id,
      orderId: req.order?._id,
      orderNumber: req.order?.orderNumber,
      orderItemId: req.orderItem?._id, // Frontend displays this
      userId: req.customer?._id,
      userName: req.customer?.name || "Unknown",
      // product info from orderItem
      productId: req.orderItem?.product?._id,
      productName: req.orderItem?.productName || "Unknown Product",
      variant: req.orderItem?.variation,
      price: req.orderItem?.unitPrice || 0,
      quantity: req.quantity,
      total: req.quantity * (req.orderItem?.unitPrice || 0),
      reason: req.reason,
      status: req.status,
      requestedAt: req.createdAt,
      processedAt: req.processedAt,
    }));

    return res.status(200).json({
      success: true,
      message: "Return requests fetched successfully",
      data: transformedRequests,
      pagination: {
        page: retPage,
        limit: retLimit,
        total,
        pages: Math.ceil(total / retLimit),
      },
    });
  },
);

/**
 * Get return request by ID
 */
export const getReturnRequestById = asyncHandler(
  async (req: Request, res: Response) => {
    const { id } = req.params;

    const returnRequest = await Return.findById(id)
      .populate("order")
      .populate("customer", "name email phone")
      .populate({
        path: "orderItem",
        populate: [
          { path: "product", select: "productName mainImage" },
          { path: "seller", select: "sellerName storeName" },
        ],
      })
      .populate("processedBy", "firstName lastName");

    if (!returnRequest) {
      return res.status(404).json({
        success: false,
        message: "Return request not found",
      });
    }

    return res.status(200).json({
      success: true,
      message: "Return request details fetched successfully",
      data: returnRequest,
    });
  },
);

/**
 * Process return request (Update)
 */
export const processReturnRequest = asyncHandler(
  async (req: Request, res: Response) => {
    const { id } = req.params;
    const { status, rejectionReason, refundAmount, adminNotes } = req.body;

    // Admin can only set: Approved, Rejected (from Pending), or Pickup Pending (from Approved)
    // Full state machine is enforced in returnLifecycleService.
    // Direct admin-editable statuses (subset of full lifecycle):
    const validStatuses = ["Approved", "Rejected", "Pickup Pending"];
    if (status && !validStatuses.includes(status)) {
      return res.status(400).json({
        success: false,
        message: `Admin can only set return status to: ${validStatuses.join(", ")}. Other transitions are performed by delivery partner or seller.`,
      });
    }

    const returnRequest = await Return.findById(id);
    if (!returnRequest) {
      return res.status(404).json({
        success: false,
        message: "Return request not found",
      });
    }

    // Validate state machine transition
    if (status && !(status === "Approved" && ["Approved", "Reverse Shipment Created", "Pickup Pending"].includes(returnRequest.status))) {
      try {
        const { validateAdminReturnTransition } = await import("../../../services/returnLifecycleService");
        validateAdminReturnTransition(returnRequest.status as any, status as any);
      } catch (transErr: any) {
        return res.status(400).json({ success: false, message: transErr.message });
      }
    }

    const updateData: any = {
      processedBy: (req as any).user?.userId,
      processedAt: new Date(),
    };

    if (status) updateData.status = status;

    // Handle rejection reason
    if (status === "Rejected") {
      if (rejectionReason) updateData.rejectionReason = rejectionReason;
      else if (adminNotes) updateData.rejectionReason = adminNotes;
    }

    // When Admin approves, atomically advance to Pickup Pending
    // so the return never sits stuck in "Approved" without becoming "Pickup Pending"
    if (status === "Approved") {
      updateData.approvedAt = new Date();
      updateData.status = "Pickup Pending"; // Atomic: Approved → Pickup Pending
    }

    let updatedReturn: any;
    if (status === "Approved") {
      try {
        updatedReturn = await createApprovedReturnLogistics(id, undefined, (req as any).user?.userId);
      } catch (error) {
        if (error instanceof ReturnLogisticsError) {
          return res.status(error.statusCode).json({ success: false, code: error.apiCode, message: error.message });
        }
        throw error;
      }
    } else {
      updatedReturn = await Return.findByIdAndUpdate(id, updateData, {
        new: true,
        runValidators: true,
      })
        .populate("order")
        .populate("orderItem")
        .populate("customer", "name email phone");
    }

    // ⚠️ FINANCIAL SETTLEMENT: NEVER fires here.
    // Settlement ONLY occurs after seller confirms physical receipt (Handed To Seller → Completed)
    // which is handled by seller/returnController.ts → confirmSellerReceipt()
    // DO NOT add executeReturnRefundAndReversal() here.

    return res.status(200).json({
      success: true,
      message: `Return request ${status ? status.toLowerCase() : "updated"} successfully`,
      data: updatedReturn,
    });
  },
);

/**
 * Export orders to CSV
 */
export const exportOrders = asyncHandler(
  async (req: Request, res: Response) => {
    const { status, dateFrom, dateTo, search, seller, paymentStatus, channel } = req.query;
    const { IST_TZ, parseIstDateRange } = await import("../../../services/financeKpiService");

    const query: any = {};
    if (status) {
      query.status = status;
    } else {
      query.status = { $ne: "Pending" };
    }
    if (paymentStatus) query.paymentStatus = paymentStatus;
    if (channel === "QUICK_COMMERCE" || channel === "ECOMMERCE") {
      query.orderType = channel;
    }
    if (search && String(search).trim()) {
      const escaped = String(search).trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const rx = new RegExp(escaped, "i");
      query.$or = [
        { orderNumber: rx },
        { customerName: rx },
        { customerEmail: rx },
        { customerPhone: rx },
      ];
    }
    if (seller && mongoose.Types.ObjectId.isValid(String(seller))) {
      const orderIdsForSeller = await OrderItem.distinct("order", { seller: String(seller) });
      query._id = { $in: orderIdsForSeller };
    }
    if (dateFrom || dateTo) {
      const istRange = parseIstDateRange(
        dateFrom ? String(dateFrom).slice(0, 10) : undefined,
        dateTo ? String(dateTo).slice(0, 10) : undefined
      );
      query.orderDate = {};
      if (istRange.from) query.orderDate.$gte = istRange.from;
      if (istRange.to) query.orderDate.$lt = istRange.to;
      if (Object.keys(query.orderDate).length === 0) delete query.orderDate;
    }

    const orders = await Order.find(query)
      .populate("customer", "name email phone")
      .populate("deliveryBoy", "name mobile")
      .sort({ orderDate: -1 })
      .lean();

    const escapeCsvCell = (raw: unknown): string => {
      const str = String(raw ?? "");
      const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
      return `"${safe.replace(/"/g, '""')}"`;
    };

    // Convert to CSV format
    const csvHeaders = [
      "Order Number",
      "Customer Name",
      "Customer Email",
      "Customer Phone",
      "Order Date",
      "Status",
      "Payment Status",
      "Total Amount",
      "Delivery Address",
      "Delivery Boy",
    ];

    const csvRows = orders.map((order) => [
      order.orderNumber || "",
      order.customerName || "",
      order.customerEmail || "",
      order.customerPhone || "",
      order.orderDate ? new Date(order.orderDate).toLocaleString("en-IN", { timeZone: IST_TZ }) : "",
      order.status || "",
      order.paymentStatus || "",
      (order.total ?? 0).toString(),
      order.deliveryAddress
        ? `${order.deliveryAddress.address || ""}, ${order.deliveryAddress.city || ""} - ${order.deliveryAddress.pincode || ""}`
        : "",
      order.deliveryPreference === 'Self' ? 'Legacy Self Assigned' : (order.deliveryBoy ? (order.deliveryBoy as any).name : "Not Assigned"),
    ]);

    const csvContent = "\uFEFF" + [
      csvHeaders.map(escapeCsvCell).join(","),
      ...csvRows.map((row) => row.map(escapeCsvCell).join(",")),
    ].join("\n");

    res.setHeader("Content-Type", "text/csv");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename=orders_${Date.now()}.csv`,
    );
    res.send(csvContent);
  },
);

/**
 * Get pending order alerts for Admin (Platform QC orders)
 */
export const getPendingOrderAlerts = asyncHandler(
  async (_req: Request, res: Response) => {
    const { getAdminPendingOrderAlerts } = await import("../../../services/orderAlertService");
    const alerts = await getAdminPendingOrderAlerts();
    return res.status(200).json({
      success: true,
      data: alerts,
    });
  }
);

/**
 * Get 4x6 / official courier shipping labels for any order (Admin access)
 */
export const getAdminOrderShippingLabel = asyncHandler(
  async (req: Request, res: Response) => {
    const { id } = req.params;
    const { groupId, channel } = req.query || {};
    const { buildShippingLabelsResponse } = await import("../../seller/controllers/orderController");
    const result = await buildShippingLabelsResponse(id, {
      groupId: groupId ? String(groupId) : undefined,
      channel: channel ? String(channel) : undefined,
    });
    return res.status(result.statusCode).json(result.body);
  }
);
