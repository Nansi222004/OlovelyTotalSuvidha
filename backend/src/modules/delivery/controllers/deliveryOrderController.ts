import { Request, Response } from "express";
import { istDayBounds } from "../../../utils/istDay";
import { orderTripDistanceKm, formatTripDistance } from "../../../utils/deliveryDistance";
import { asyncHandler } from "../../../utils/asyncHandler";
import Order from "../../../models/Order";
import { notifySellersOfOrderUpdate } from "../../../services/sellerNotificationService";
import OrderItem from "../../../models/OrderItem";
import Seller from "../../../models/Seller";
import {
  generateDeliveryOtp,
  verifyDeliveryOtp,
} from "../../../services/deliveryOtpService";
import { processOrderStatusTransition } from "../../../services/orderService";
import { getDeliveryPendingOrderAlerts } from "../../../services/orderAlertService";
import { formatDeliveryAddress } from "../../../utils/addressUtils";
import { getDeliveryPartnerQcContext } from "../utils/deliveryOrderScopingHelper";
import DeliveryAssignment from "../../../models/DeliveryAssignment";
import AppSettings from "../../../models/AppSettings";
import { resolveInventoryOwner } from "../../../utils/inventoryHelper";

/**
 * Pickup point for a seller on a QC delivery. Vendor sellers use their own saved location.
 * The platform/admin "seller" has no map location of its own; its stock ships from the
 * platform Quick Commerce warehouse (Admin settings), so use that.
 */
const resolveSellerPickupLocation = async (
  sellerId: string,
): Promise<{ sellerId: string; storeName: string; address: string; city: string; latitude: number; longitude: number } | null> => {
  const seller: any = await Seller.findById(sellerId)
    .select("storeName sellerName address city latitude longitude isPlatform category email")
    .lean();
  if (!seller) return null;
  if (seller.latitude && seller.longitude) {
    return {
      sellerId: String(seller._id),
      storeName: seller.storeName,
      address: seller.address,
      city: seller.city,
      latitude: parseFloat(seller.latitude),
      longitude: parseFloat(seller.longitude),
    };
  }
  if (!resolveInventoryOwner(seller).isPlatform) return null;
  const settings: any = await AppSettings.findOne().select("platformQuickCommerceFulfillment").lean();
  const wh = settings?.platformQuickCommerceFulfillment;
  if (!wh?.latitude || !wh?.longitude) return null;
  return {
    sellerId: String(seller._id),
    storeName: wh.warehouseName || seller.storeName || "Olovely Warehouse",
    address: wh.warehouseAddress || "",
    city: wh.city || "",
    latitude: Number(wh.latitude),
    longitude: Number(wh.longitude),
  };
};
import { areAllFulfillmentGroupsDelivered } from "../../../utils/fulfillmentStatus";

/**
 * Get pending delivery order alerts (survives page refresh).
 */
export const getPendingOrderAlerts = asyncHandler(
  async (req: Request, res: Response) => {
    const deliveryId = req.user?.userId;
    if (!deliveryId) {
      return res.status(401).json({
        success: false,
        message: "Unauthorized",
      });
    }

    const alerts = await getDeliveryPendingOrderAlerts(deliveryId);

    return res.status(200).json({
      success: true,
      data: alerts,
    });
  },
);

/**
 * Helper to map order items for response
 */
const mapOrderItems = (items: any[]) => {
  if (!items || !Array.isArray(items)) return [];
  return items.map((item: any) => {
    const qty = item.quantity || 0;
    const itemTotal = typeof item.total === "number" && !isNaN(item.total) ? item.total : 0;
    const unitPrice = item.unitPrice != null
      ? item.unitPrice
      : (qty > 0 && itemTotal > 0 ? itemTotal / qty : itemTotal);

    return {
      id: item._id,
      name: item.productName || "Unknown Item",
      quantity: qty,
      price: unitPrice,
      unitPrice: unitPrice,
      total: itemTotal,
      image: item.productImage,
      variation: item.variation,
      variantTitle: item.variantTitle,
      sku: item.sku,
      promotion:
        item?.promotion && (Number(item.promotion.freeQuantity) > 0 || Number(item.promotion.promoDiscount) > 0)
          ? {
            freeQuantity: Number(item.promotion.freeQuantity) || 0,
            promoDiscount: Number(item.promotion.promoDiscount) || 0,
          }
          : null,
    };
  });
};

/**
 * Rider's earning on one order: delivery commission plus the tip, counted only once it has been
 * credited to this rider (creditOrderTip sets tipCreditedTo). Rounded to paise.
 */
const riderOrderEarning = (commissionAmount: number, order: any, riderId: string) => {
  const r2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
  const tip =
    order?.tipCreditedAt && order?.tipCreditedTo && order.tipCreditedTo.toString() === String(riderId)
      ? r2(order.tipAmount)
      : 0;
  const commission = r2(commissionAmount);
  return { deliveryCommission: commission, deliveryTip: tip, deliveryEarning: r2(commission + tip) };
};

/**
 * Get All Orders History
 * Returns all past orders with pagination
 */
export const getAllOrdersHistory = asyncHandler(
  async (req: Request, res: Response) => {
    const deliveryId = req.user?.userId;
    const page = parseInt(req.query.page as string) || 1;
    const limit = parseInt(req.query.limit as string) || 20;
    const skip = (page - 1) * limit;

    const orders = await Order.find({
      deliveryBoy: deliveryId,
      orderType: { $ne: "ECOMMERCE" },
    })
      .populate("items") // Populate OrderItems
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit);

    const total = await Order.countDocuments({
      deliveryBoy: deliveryId,
      orderType: { $ne: "ECOMMERCE" },
    });

    // Batched Commission Fetch for Efficiency
    const { default: Commission } = await import("../../../models/Commission");
    const orderIds = orders.map((o) => o._id);
    // Same basis as the dashboard / Earnings screen: a cancelled earning is not an earning,
    // and only this rider's own commission counts (an order may have been reassigned).
    const commissions = await Commission.find({
      order: { $in: orderIds },
      type: "DELIVERY_BOY",
      deliveryBoy: deliveryId,
      status: { $ne: "Cancelled" },
    });

    const commissionMap = new Map<string, number>();
    commissions.forEach((c) => {
      commissionMap.set(c.order.toString(), Number(c.commissionAmount) || 0);
    });

    // Format orders for frontend - only showing assigned QC items and QC subtotal
    const formattedOrders = orders.reduce((acc: any[], order) => {
      const qcCtx = getDeliveryPartnerQcContext(order, deliveryId!);
      if (!qcCtx.isAuthorized || !qcCtx.hasQcItems || qcCtx.isEcommerceOnly) {
        return acc;
      }

      acc.push({
        id: order._id,
        orderId: order.orderNumber,
        customerName: order.customerName,
        customerPhone: order.customerPhone,
        status: qcCtx.displayStatus,

        address: formatDeliveryAddress(order.deliveryAddress).formatted,
        deliveryAddress: order.deliveryAddress,
        totalAmount: qcCtx.assignedQcTotal,
        subtotal: qcCtx.assignedQcSubtotal,
        assignedSubtotal: qcCtx.assignedQcSubtotal,
        // Cash the rider must collect (0 when prepaid); list cards show this, not totalAmount.
        codAmountToCollect: qcCtx.assignedQcCodAmount,
        paymentMethod: order.paymentMethod,
        deliveryDistanceKm: orderTripDistanceKm(order),
        distance: formatTripDistance(orderTripDistanceKm(order)),
        // Earning = delivery commission + the customer's tip once credited to this rider
        // (the wallet balance includes both).
        ...riderOrderEarning(commissionMap.get(order._id.toString()) || 0, order, deliveryId!),
        items: mapOrderItems(qcCtx.assignedQcItems),
        createdAt: order.createdAt,
        estimatedDeliveryTime: order.estimatedDeliveryDate
          ? new Date(order.estimatedDeliveryDate).toLocaleTimeString("en-IN", {
            timeZone: "Asia/Kolkata",
            hour: "2-digit",
            minute: "2-digit",
          })
          : "N/A",
      });
      return acc;
    }, []);

    res.status(200).json({
      success: true,
      data: formattedOrders,
      pagination: {
        current: page,
        pages: Math.ceil(total / limit),
        total,
      },
    });
  },
);

/**
 * Get Today's Assigned Orders
 */
export const getTodayOrders = asyncHandler(
  async (req: Request, res: Response) => {
    const deliveryId = req.user?.userId;

    // IST business day (server-local setHours() is UTC in production)
    const { start: todayStart, end: todayEnd } = istDayBounds();

    const orders = await Order.find({
      deliveryBoy: deliveryId,
      orderType: { $ne: "ECOMMERCE" },
      $or: [
        { createdAt: { $gte: todayStart, $lte: todayEnd } }, // Created today
        { updatedAt: { $gte: todayStart, $lte: todayEnd } }, // OR Updated today
      ],
    })
      .populate("items")
      .sort({ updatedAt: -1 });

    const formattedOrders = orders.reduce((acc: any[], order) => {
      const qcCtx = getDeliveryPartnerQcContext(order, deliveryId!);
      if (!qcCtx.isAuthorized || !qcCtx.hasQcItems || qcCtx.isEcommerceOnly) {
        return acc;
      }

      acc.push({
        id: order._id,
        orderId: order.orderNumber,
        customerName: order.customerName,
        customerPhone: order.customerPhone,
        status: qcCtx.displayStatus,

        address: formatDeliveryAddress(order.deliveryAddress).formatted,
        deliveryAddress: order.deliveryAddress,
        items: mapOrderItems(qcCtx.assignedQcItems), // Real assigned QC items only
        totalAmount: qcCtx.assignedQcTotal,
        subtotal: qcCtx.assignedQcSubtotal,
        assignedSubtotal: qcCtx.assignedQcSubtotal,
        // Cash the rider must collect (0 when prepaid); list cards show this, not totalAmount.
        codAmountToCollect: qcCtx.assignedQcCodAmount,
        paymentMethod: order.paymentMethod,
        estimatedDeliveryTime: order.estimatedDeliveryDate
          ? new Date(order.estimatedDeliveryDate).toLocaleTimeString("en-IN", {
            timeZone: "Asia/Kolkata",
            hour: "2-digit",
            minute: "2-digit",
          })
          : "N/A",
        createdAt: order.createdAt,
        // Trip distance (pickup → customer road km, same as admin / pay basis)
        deliveryDistanceKm: orderTripDistanceKm(order),
        distance: formatTripDistance(orderTripDistanceKm(order)),
      });
      return acc;
    }, []);

    return res.status(200).json({
      success: true,
      data: formattedOrders,
    });
  },
);

/**
 * Get Pending Orders
 */
export const getPendingOrders = asyncHandler(
  async (req: Request, res: Response) => {
    const deliveryId = req.user?.userId;

    // Parent status is not authoritative for a rider on MIXED orders. Fetch the
    // rider's local-delivery candidates and filter by fulfillment actionability.
    const orders = await Order.find({
      deliveryBoy: deliveryId,
      orderType: { $ne: "ECOMMERCE" },
    })
      .populate("items")
      .sort({ createdAt: -1 });

    const formattedOrders = orders.reduce((acc: any[], order) => {
      const qcCtx = getDeliveryPartnerQcContext(order, deliveryId!);
      if (
        !qcCtx.isAuthorized ||
        !qcCtx.hasQcItems ||
        qcCtx.isEcommerceOnly ||
        !qcCtx.isActionable
      ) {
        return acc;
      }

      acc.push({
        id: order._id,
        orderId: order.orderNumber,
        customerName: order.customerName,
        customerPhone: order.customerPhone,
        status: qcCtx.displayStatus,
        address: formatDeliveryAddress(order.deliveryAddress).formatted,
        items: mapOrderItems(qcCtx.assignedQcItems), // Real assigned QC items only
        totalAmount: qcCtx.assignedQcTotal,
        subtotal: qcCtx.assignedQcSubtotal,
        assignedSubtotal: qcCtx.assignedQcSubtotal,
        // Cash the rider must collect (0 when prepaid); list cards show this, not totalAmount.
        codAmountToCollect: qcCtx.assignedQcCodAmount,
        paymentMethod: order.paymentMethod,
        estimatedDeliveryTime: order.estimatedDeliveryDate
          ? new Date(order.estimatedDeliveryDate).toLocaleTimeString("en-IN", {
            timeZone: "Asia/Kolkata",
            hour: "2-digit",
            minute: "2-digit",
          })
          : "N/A",
        createdAt: order.createdAt,
        // Trip distance (pickup → customer road km, same as admin / pay basis)
        deliveryDistanceKm: orderTripDistanceKm(order),
        distance: formatTripDistance(orderTripDistanceKm(order)),
      });
      return acc;
    }, []);

    return res.status(200).json({
      success: true,
      data: formattedOrders,
    });
  },
);

/**
 * Get Specific Order Details
 */
export const getOrderDetails = asyncHandler(
  async (req: Request, res: Response) => {
    const { id } = req.params;
    const deliveryId = req.user?.userId;

    if (!deliveryId) {
      return res.status(401).json({ success: false, message: "Unauthorized" });
    }

    const order = await Order.findById(id).populate("items");

    if (!order) {
      return res
        .status(404)
        .json({ success: false, message: "Order not found" });
    }

    // Check if delivery boy has an active pending offer if not directly assigned
    let hasActiveOffer = false;
    const isDirectlyAssigned =
      order.deliveryBoy &&
      order.deliveryBoy.toString() === deliveryId.toString();

    if (!isDirectlyAssigned) {
      const { default: DeliveryOrderOffer } = await import(
        "../../../models/DeliveryOrderOffer"
      );
      const activeOffer = await DeliveryOrderOffer.findOne({
        order: id,
        deliveryBoy: deliveryId,
        status: "pending",
      });
      if (activeOffer) {
        hasActiveOffer = true;
      }
    }

    const qcCtx = getDeliveryPartnerQcContext(order, deliveryId, hasActiveOffer);

    // If order is purely Ecommerce courier shipping, local delivery partner cannot access it
    if (qcCtx.isEcommerceOnly) {
      return res.status(403).json({
        success: false,
        message:
          "This order is fulfilled via courier shipping and has no local delivery items assigned to you.",
      });
    }

    // If not authorized or has no assigned QC items, deny access under existing authorization conventions
    if (!qcCtx.isAuthorized || !qcCtx.hasQcItems) {
      return res.status(403).json({
        success: false,
        message: "This order is not assigned to you",
      });
    }

    // Fetch Delivery Earning for this order
    const { default: Commission } = await import("../../../models/Commission");
    const commission = await Commission.findOne({
      order: id,
      type: "DELIVERY_BOY",
      deliveryBoy: deliveryId,
      status: { $ne: "Cancelled" },
    });

    // Order-level charges, so the rider app can label exactly what the cash amount includes.
    // Handling / gift / coupon / wallet belong to this rider only when they carry the whole order
    // (on mixed orders they sit with the courier part); the tip is always the rider's.
    const orderAny = order as any;
    const coversWholeOrder =
      qcCtx.assignedQcItems.length === (Array.isArray(order.items) ? order.items.length : 0);
    const money = (v: unknown) => Math.max(0, Number(v) || 0);
    const round2 = (v: number) => Math.round(v * 100) / 100;
    const totalOrderDiscount = money(order.discount);
    const qcPromoDiscount = round2(
      qcCtx.assignedQcItems
        .filter((item: any) => item?.status !== "Cancelled")
        .reduce((sum: number, item: any) => sum + Math.max(0, Number(item?.promotion?.promoDiscount) || 0), 0)
    );
    // assignedQcSubtotal / assignedQcTotal already deduct qcPromoDiscount; only pass the non-BOGO
    // coupon portion as couponDiscount so the delivery UI does not subtract BOGO twice.
    const orderPromoDiscount = Math.min(totalOrderDiscount, money(orderAny.promotionDiscount));
    const nonPromoCouponDiscount = orderAny.couponDiscount != null
      ? Math.min(totalOrderDiscount, money(orderAny.couponDiscount))
      : Math.max(0, round2(totalOrderDiscount - orderPromoDiscount));
    const chargeBreakdown = {
      handlingFee: coversWholeOrder ? money(order.platformFee) : 0,
      tipAmount: money(orderAny.tipAmount),
      // Quick Commerce charges: always part of what the rider collects (like the tip)
      smallCartFee: money(orderAny.smallCartFee),
      qcCodCharge: money(orderAny.qcCodCharge),
      giftPackagingFee: coversWholeOrder ? money(orderAny.giftPackagingFee) : 0,
      promotionDiscount: qcPromoDiscount,
      couponDiscount: coversWholeOrder ? nonPromoCouponDiscount : 0,
      walletUsed: coversWholeOrder ? money(orderAny.walletAmountUsed) : 0,
    };

    const formattedOrder = {
      id: order._id,
      orderId: order.orderNumber,
      customerName: order.customerName,
      customerPhone: order.customerPhone,
      address: formatDeliveryAddress(order.deliveryAddress).formatted,
      deliveryAddress: order.deliveryAddress,
      ...chargeBreakdown,
      status: qcCtx.displayStatus,
      deliveryBoy: order.deliveryBoy,
      deliveryBoyStatus: order.deliveryBoyStatus,
      deliveryAssignmentStatus: (order as any).deliveryAssignmentStatus,
      sellerPickups: qcCtx.relevantSellerPickups,
      items: mapOrderItems(qcCtx.assignedQcItems), // ONLY assigned QC items
      totalAmount: qcCtx.assignedQcTotal,
      subtotal: qcCtx.assignedQcSubtotal,
      assignedSubtotal: qcCtx.assignedQcSubtotal,
      assignedShippingFee: qcCtx.assignedQcShippingFee,
      assignedTotal: qcCtx.assignedQcTotal,
      codAmountToCollect: qcCtx.assignedQcCodAmount,
      paymentMethod: order.paymentMethod,
      paymentStatus: order.paymentStatus,
      isCod: String(order.paymentMethod || "").toUpperCase() === "COD" && !orderAny.qcDoorstepOnlinePaid,
      qcDoorstepOnlinePaid: Boolean(orderAny.qcDoorstepOnlinePaid),
      qcDoorstepOnlineAmountPaid: Number(orderAny.qcDoorstepOnlineAmountPaid || 0),
      doorstepQrCodeId: orderAny.doorstepQrCodeId || null,
      createdAt: order.createdAt,
      // Trip distance (pickup → customer road km, same as admin / pay basis)
      deliveryDistanceKm: orderTripDistanceKm(order),
      distance: formatTripDistance(orderTripDistanceKm(order)),
      ...riderOrderEarning(commission ? Number(commission.commissionAmount) || 0 : 0, order, deliveryId!),
    };

    return res.status(200).json({
      success: true,
      data: formattedOrder,
    });
  },
);

/**
 * Update Order Status
 */
export const updateOrderStatus = asyncHandler(
  async (req: Request, res: Response) => {
    const { id } = req.params;
    const { status } = req.body;
    const deliveryId = req.user?.userId;

    const order = await Order.findById(id).populate("items");
    if (!order) {
      return res
        .status(404)
        .json({ success: false, message: "Order not found" });
    }

    const qcCtx = getDeliveryPartnerQcContext(order, deliveryId!);
    if (!qcCtx.isAuthorized || !qcCtx.hasQcItems || qcCtx.isEcommerceOnly) {
      return res
        .status(403)
        .json({ success: false, message: "This order is not assigned to you" });
    }

    // Riders may only move an order through pickup. "Delivered" must go through the customer's
    // OTP (verify-otp endpoint) and "Picked up" through the at-the-store pickup check.
    const RIDER_SETTABLE_STATUSES = ["Picked up", "Out for Delivery"];
    if (status === "Delivered") {
      return res.status(400).json({
        success: false,
        message: "Delivery must be confirmed with the customer's OTP.",
      });
    }
    if (!RIDER_SETTABLE_STATUSES.includes(status)) {
      return res.status(400).json({ success: false, message: `Riders cannot set status "${status}".` });
    }
    if (status === "Picked up" || status === "Out for Delivery") {
      const qcSellerIds = (qcCtx.qcSellerIds || []).map((s: any) => String(s));
      const pickups = ((order as any).sellerPickups || []).filter((p: any) =>
        qcSellerIds.includes(String(p.seller)),
      );
      // Admin/seller already marked the order "Picked up" (e.g. rider GPS was off): the rider may
      // continue to "Out for Delivery" without the at-the-store check.
      const pickupConfirmedByStaff =
        status === "Out for Delivery" && (order.status === "Picked up" || qcCtx.displayStatus === "Picked up");
      const hasUnconfirmedStorePickup = pickups.length === 0 || !pickups.every((p: any) => p.pickedUpAt);
      if (!pickupConfirmedByStaff && hasUnconfirmedStorePickup) {
        return res.status(400).json({
          success: false,
          message: "Confirm pickup at each store first (you must be within 500 m of the store).",
        });
      }
    }

    // Save previous status before updating
    const previousStatus = order.status;

    // Scope status transition to QC fulfillment group
    if (order.fulfillmentGroups && order.fulfillmentGroups.length > 0) {
      const assignedGroupIds = new Set(qcCtx.assignedQcGroups.map((group: any) => group.groupId));
      order.fulfillmentGroups.forEach((g: any) => {
        if (g.fulfillmentType === "LOCAL_DELIVERY" && assignedGroupIds.has(g.groupId)) {
          if (status === "Picked up") g.status = "Shipped";
          else if (status === "Out for Delivery") g.status = "OutForDelivery";
          else if (status === "Delivered") g.status = "Delivered";
          else if (status === "Cancelled") g.status = "Cancelled";
        }
      });
    }

    // Status transition logic
    if (status === "Picked up" || status === "Out for Delivery") {
      order.deliveryBoyStatus = "Picked Up";
      order.status = status;
    } else if (status === "Delivered") {
      order.deliveryBoyStatus = "Delivered";

      // In a mixed order, set order.status to Delivered only if all groups are delivered
      if (order.fulfillmentGroups && order.fulfillmentGroups.length > 0) {
        const allGroupsDelivered = areAllFulfillmentGroupsDelivered(order.fulfillmentGroups);
        if (allGroupsDelivered || order.orderType !== "MIXED") {
          order.status = "Delivered";
          order.deliveredAt = new Date();
          order.paymentStatus = "Paid"; // Assume paid on delivery (or already paid)
        }
      } else {
        order.status = "Delivered";
        order.deliveredAt = new Date();
        order.paymentStatus = "Paid"; // Assume paid on delivery (or already paid)
      }

      // CASH COLLECTION AND COMMISSION LOGIC
      if (order.paymentMethod === "COD" && !(order as any).qcDoorstepOnlinePaid) {
        // Use new COD processing function
        const { processCODOrderDelivery } =
          await import("../../../services/commissionService");
        try {
          await processCODOrderDelivery(id, undefined, deliveryId);
          console.log(`[COD] Order ${order.orderNumber} delivery processed successfully`);
        } catch (codError: any) {
          console.error("Error processing COD order delivery:", codError);
          // Rollback order status if COD processing fails
          return res.status(500).json({
            success: false,
            message: `Failed to process COD delivery: ${codError.message}`,
          });
        }
      }
      // Non-COD commissions are distributed AFTER order.save() below: distributeCommissions
      // re-reads the order and refuses unless its persisted status is "Delivered".
    } else if (status) {
      order.status = status;
    }

    await order.save();

    if (status === "Delivered" && order.status === "Delivered" && previousStatus !== "Delivered") {
      const { recordDeliveryFinancials } =
        await import("../../../services/commissionService");
      try {
        const distRes: any = await recordDeliveryFinancials(id, deliveryId);
        if (distRes && distRes.success === false) {
          console.error(`Commission distribution failed for order ${order.orderNumber}: ${distRes.message}`);
        }
      } catch (commError: any) {
        console.error("Error distributing commissions:", commError);
        // Continue even if commission distribution fails
      }
    }
    if (status === "Delivered") {
      await DeliveryAssignment.findOneAndUpdate(
        { order: order._id, deliveryBoy: deliveryId },
        { $set: { status: "Delivered", deliveredAt: new Date() } },
      );
    }

    // Emit socket events for status changes
    const io = (req.app as any).get("io");
    if (io) {
      if (status === "Picked up" && previousStatus !== "Picked up") {
        // Emit order-taken event
        io.to(`order-${id}`).emit("order-taken", {
          orderId: id,
          message: "Order has been picked up from seller",
        });
      }

      if (status === "Delivered" && previousStatus !== "Delivered") {
        const parentDelivered = order.status === "Delivered";
        // Emit order-delivered event to all relevant parties
        io.to(`order-${id}`).emit("order-delivered", {
          orderId: id,
          orderNumber: order.orderNumber,
          scope: "LOCAL_DELIVERY",
          fulfillmentStatus: "Delivered",
          fulfillmentGroupIds: qcCtx.assignedQcGroups.map((group: any) => group.groupId),
          parentStatus: order.status,
          parentDelivered,
          message: parentDelivered
            ? "Order has been delivered successfully"
            : "Quick Commerce shipment has been delivered successfully",
        });

        // Also emit to delivery boy room
        io.to(`delivery-${deliveryId}`).emit("order-delivered", {
          orderId: id,
          orderNumber: order.orderNumber,
          scope: "LOCAL_DELIVERY",
          fulfillmentStatus: "Delivered",
          parentStatus: order.status,
          parentDelivered,
          message: "Order delivered successfully",
        });
      }

      // Trigger notification to sellers for payment status change or specific transitions
      if (order.paymentStatus === "Paid" || status === "Delivered") {
        notifySellersOfOrderUpdate(io, order, "STATUS_UPDATE");
      }

      // Notify customer of order status change
      if (order.customer && previousStatus !== order.status) {
        try {
          const { sendOrderStatusNotification } = await import(
            "../../../services/notificationService"
          );
          const customerId = (order.customer as any)._id?.toString() || order.customer.toString();
          sendOrderStatusNotification(order._id.toString(), customerId, order.status, io).catch((e) =>
            console.error("Error sending customer order status notification:", e)
          );
        } catch (notifErr) {
          console.error("Error importing notificationService:", notifErr);
        }
      }
    }

    return res.status(200).json({
      success: true,
      message: `Order status updated to ${status}`,
      data: order,
    });
  },
);

/**
 * Get Return Orders
 */
export const getReturnOrders = asyncHandler(
  async (req: Request, res: Response) => {
    const deliveryId = req.user?.userId;

    const orders = await Order.find({
      deliveryBoy: deliveryId,
      orderType: { $ne: "ECOMMERCE" },
      status: { $in: ["Returned", "Cancelled", "Rejected"] },
    })
      .populate("items")
      .sort({ updatedAt: -1 });

    const formattedOrders = orders.reduce((acc: any[], order) => {
      const qcCtx = getDeliveryPartnerQcContext(order, deliveryId!);
      if (!qcCtx.isAuthorized || !qcCtx.hasQcItems || qcCtx.isEcommerceOnly) {
        return acc;
      }

      acc.push({
        id: order._id,
        orderId: order.orderNumber,
        customerName: order.customerName,
        customerPhone: order.customerPhone,
        status: qcCtx.displayStatus,
        address: formatDeliveryAddress(order.deliveryAddress).formatted,
        items: mapOrderItems(qcCtx.assignedQcItems),
        totalAmount: qcCtx.assignedQcTotal,
        subtotal: qcCtx.assignedQcSubtotal,
        assignedSubtotal: qcCtx.assignedQcSubtotal,
        // Cash the rider must collect (0 when prepaid); list cards show this, not totalAmount.
        codAmountToCollect: qcCtx.assignedQcCodAmount,
        paymentMethod: order.paymentMethod,
        createdAt: order.createdAt,
        // Trip distance (pickup → customer road km, same as admin / pay basis)
        deliveryDistanceKm: orderTripDistanceKm(order),
        distance: formatTripDistance(orderTripDistanceKm(order)),
      });
      return acc;
    }, []);

    return res.status(200).json({
      success: true,
      data: formattedOrders,
    });
  },
);

/**
 * Get Seller Locations for Order
 * Returns all unique seller shop locations for items in this order
 */
export const getSellerLocationsForOrder = asyncHandler(
  async (req: Request, res: Response) => {
    const { id } = req.params;
    const deliveryId = req.user?.userId;

    if (!deliveryId) {
      return res.status(401).json({ success: false, message: "Unauthorized" });
    }

    const order = await Order.findById(id).populate("items");
    if (!order) {
      return res
        .status(404)
        .json({ success: false, message: "Order not found" });
    }

    // Check active offer if not directly assigned
    let hasActiveOffer = false;
    const isDirectlyAssigned =
      order.deliveryBoy &&
      order.deliveryBoy.toString() === deliveryId.toString();

    if (!isDirectlyAssigned) {
      const { default: DeliveryOrderOffer } = await import(
        "../../../models/DeliveryOrderOffer"
      );
      const activeOffer = await DeliveryOrderOffer.findOne({
        order: id,
        deliveryBoy: deliveryId,
        status: "pending",
      });
      if (activeOffer) {
        hasActiveOffer = true;
      }
    }

    const qcCtx = getDeliveryPartnerQcContext(order, deliveryId, hasActiveOffer);
    if (!qcCtx.isAuthorized || !qcCtx.hasQcItems || qcCtx.isEcommerceOnly) {
      return res
        .status(403)
        .json({ success: false, message: "This order is not assigned to you" });
    }

    // Get unique seller IDs from assigned QC items only
    const sellerIds = qcCtx.qcSellerIds;

    // Pickup points (platform stock -> platform QC warehouse); sellers with no location are skipped
    const sellerLocations = (
      await Promise.all(sellerIds.map((sid: any) => resolveSellerPickupLocation(String(sid))))
    ).filter(Boolean);

    return res.status(200).json({
      success: true,
      data: sellerLocations,
    });
  },
);

/**
 * Send Delivery OTP
 * Generates and sends OTP to customer
 */
export const sendDeliveryOtp = asyncHandler(
  async (req: Request, res: Response) => {
    const { id } = req.params;
    const { latitude, longitude } = req.body || {};
    const deliveryId = req.user?.userId;

    const order = await Order.findById(id).populate("items");
    if (!order) {
      return res
        .status(404)
        .json({ success: false, message: "Order not found" });
    }

    const qcCtx = getDeliveryPartnerQcContext(order, deliveryId!);
    if (!qcCtx.isAuthorized || !qcCtx.hasQcItems || qcCtx.isEcommerceOnly) {
      return res
        .status(403)
        .json({ success: false, message: "This order is not assigned to you" });
    }

    if (!qcCtx.isActionable) {
      return res
        .status(400)
        .json({ success: false, message: "Local delivery is already complete" });
    }

    if (qcCtx.displayStatus !== "Picked up" && qcCtx.displayStatus !== "Out for Delivery") {
      return res
        .status(400)
        .json({
          success: false,
          message: "Order must be picked up before sending delivery OTP",
        });
    }

    // Distance Security Check (>500m restriction)
    const testModeActive = process.env.NODE_ENV !== "production" && process.env.DELIVERY_TEST_MODE === "true";
    if (!testModeActive) {
      if (order.deliveryAddress?.latitude && order.deliveryAddress?.longitude) {
        if (latitude === undefined || longitude === undefined) {
          return res.status(400).json({
            success: false,
            code: "LOCATION_REQUIRED",
            message: "Current GPS location (latitude and longitude) is required to send delivery OTP.",
          });
        }
        const latNum = Number(latitude);
        const lngNum = Number(longitude);
        if (isNaN(latNum) || isNaN(lngNum) || latNum < -90 || latNum > 90 || lngNum < -180 || lngNum > 180) {
          return res.status(400).json({
            success: false,
            message: "Invalid GPS coordinates format provided.",
          });
        }

        const { calculateDistance } = await import("../../../utils/locationHelper");
        const distance = calculateDistance(
          latNum,
          lngNum,
          Number(order.deliveryAddress.latitude),
          Number(order.deliveryAddress.longitude)
        );
        if (distance > 0.5) {
          return res.status(403).json({
            success: false,
            code: "DISTANCE_REQUIREMENT_NOT_SATISFIED",
            message: `Distance requirement not satisfied. You are ${(distance * 1000).toFixed(0)}m away. Move within 500m to request OTP.`,
          });
        }
      }
    } else {
      console.log(`[DELIVERY TEST MODE] GPS proximity check bypassed for order ${id}`);
    }

    try {
      const { reconcilePendingDoorstepQrBeforeOtp, DeliveryCodQrError } = await import(
        "../../../services/deliveryCodQrService"
      );
      const io = (req.app as any).get("io");
      try {
        await reconcilePendingDoorstepQrBeforeOtp(id, deliveryId!, { closeIfUnpaid: false }, io);
      } catch (qrErr: any) {
        if (qrErr instanceof DeliveryCodQrError) {
          return res.status(qrErr.statusCode).json({ success: false, message: qrErr.message });
        }
        throw qrErr;
      }

      const result = await generateDeliveryOtp(id);

      // Emit otp-sent event to delivery boy
      if (io) {
        io.to(`delivery-${deliveryId}`).emit("otp-sent", {
          orderId: id,
          orderNumber: order.orderNumber,
          message: "Delivery OTP sent to customer",
        });
      }

      return res.status(200).json({
        success: true,
        message: result.message,
      });
    } catch (error: any) {
      return res.status(400).json({
        success: false,
        message: error.message || "Failed to send delivery OTP",
      });
    }
  },
);

/**
 * Verify Delivery OTP and mark order as delivered
 */
export const verifyDeliveryOtpController = asyncHandler(
  async (req: Request, res: Response) => {
    const { id } = req.params;
    const { otp } = req.body;
    const deliveryId = req.user?.userId;

    if (!otp) {
      return res
        .status(400)
        .json({ success: false, message: "OTP is required" });
    }

    const order = await Order.findById(id).populate("items");
    if (!order) {
      return res
        .status(404)
        .json({ success: false, message: "Order not found" });
    }

    const qcCtx = getDeliveryPartnerQcContext(order, deliveryId!);
    if (!qcCtx.isAuthorized || !qcCtx.hasQcItems || qcCtx.isEcommerceOnly) {
      return res
        .status(403)
        .json({ success: false, message: "This order is not assigned to you" });
    }
    if (!qcCtx.isActionable) {
      return res
        .status(400)
        .json({ success: false, message: "Local delivery is already complete" });
    }

    try {
      const { reconcilePendingDoorstepQrBeforeOtp, DeliveryCodQrError } = await import(
        "../../../services/deliveryCodQrService"
      );
      const ioPre = (req.app as any).get("io");
      try {
        await reconcilePendingDoorstepQrBeforeOtp(id, deliveryId!, { closeIfUnpaid: true }, ioPre);
      } catch (qrErr: any) {
        if (qrErr instanceof DeliveryCodQrError) {
          return res.status(qrErr.statusCode).json({ success: false, message: qrErr.message });
        }
        throw qrErr;
      }

      const previousStatus = order.status;
      // The controller owns fulfillment-aware status updates. The OTP service
      // must not transiently mark a MIXED parent order Delivered.
      const result = await verifyDeliveryOtp(id, otp, { markOrderDelivered: false });
      // Note: verifyDeliveryOtp is from service, not this controller

      // Reload order to get updated status
      const updatedOrder = await Order.findById(id).populate("items");

      if (updatedOrder) {
        // Update only the QC fulfillment group(s) assigned to this rider.
        if (updatedOrder.fulfillmentGroups && updatedOrder.fulfillmentGroups.length > 0) {
          const assignedGroupIds = new Set(qcCtx.assignedQcGroups.map((group: any) => group.groupId));
          updatedOrder.fulfillmentGroups.forEach((g: any) => {
            if (g.fulfillmentType === "LOCAL_DELIVERY" && assignedGroupIds.has(g.groupId)) {
              g.status = "Delivered";
            }
          });

          const allGroupsDelivered = areAllFulfillmentGroupsDelivered(updatedOrder.fulfillmentGroups);

          // In a MIXED order, if courier groups are NOT delivered yet, parent order is not fully Delivered
          if (allGroupsDelivered || updatedOrder.orderType !== "MIXED") {
            updatedOrder.status = "Delivered";
            updatedOrder.deliveredAt = new Date();
          } else {
            updatedOrder.status = previousStatus;
          }
        } else {
          updatedOrder.status = "Delivered";
          updatedOrder.deliveredAt = new Date();
        }

        const nextParentStatus = updatedOrder.status;
        const nextPaymentStatus =
          updatedOrder.status === "Delivered" && updatedOrder.paymentStatus !== "Refunded"
            ? "Paid"
            : updatedOrder.paymentStatus;

        const atomicClaim = await Order.findOneAndUpdate(
          {
            _id: updatedOrder._id,
            ...(nextParentStatus === "Delivered"
              ? { status: { $ne: "Delivered" } }
              : { deliveryBoyStatus: { $ne: "Delivered" } }),
          },
          {
            $set: {
              status: nextParentStatus,
              deliveryBoyStatus: "Delivered",
              paymentStatus: nextPaymentStatus,
              ...(updatedOrder.deliveredAt ? { deliveredAt: updatedOrder.deliveredAt } : {}),
              ...(updatedOrder.fulfillmentGroups ? { fulfillmentGroups: updatedOrder.fulfillmentGroups } : {}),
            },
          },
          { new: true }
        );
        if (!atomicClaim) {
          return res.status(200).json({
            success: true,
            message: "Order is already delivered",
            data: { orderId: id, status: "Delivered" },
          });
        }
        updatedOrder.status = atomicClaim.status;
        updatedOrder.paymentStatus = atomicClaim.paymentStatus;
        updatedOrder.deliveryBoyStatus = atomicClaim.deliveryBoyStatus;
        await DeliveryAssignment.findOneAndUpdate(
          { order: updatedOrder._id, deliveryBoy: deliveryId },
          { $set: { status: "Delivered", deliveredAt: new Date() } },
        );

        // Process order status transition for financial transactions
        try {
          await processOrderStatusTransition(id, "Delivered", previousStatus);
        } catch (transitionError: any) {
          console.error(
            "Error processing order status transition:",
            transitionError,
          );
          // Continue even if transition fails - order is already marked as delivered
        }
      }

      // Emit socket events for real-time status update
      if (updatedOrder && (updatedOrder.status === "Delivered" || updatedOrder.deliveryBoyStatus === "Delivered")) {
        const io = (req.app as any).get("io");
        if (io && previousStatus !== "Delivered") {
          const parentDelivered = updatedOrder.status === "Delivered";
          const deliveredGroupIds = qcCtx.assignedQcGroups.map((group: any) => group.groupId);

          // This event ends local rider tracking. Its payload explicitly
          // distinguishes a QC fulfillment completion from parent completion.
          io.to(`order-${id}`).emit("order-delivered", {
            orderId: id,
            orderNumber: updatedOrder.orderNumber,
            scope: "LOCAL_DELIVERY",
            fulfillmentStatus: "Delivered",
            fulfillmentGroupIds: deliveredGroupIds,
            parentStatus: updatedOrder.status,
            parentDelivered,
            message: parentDelivered
              ? "Order has been delivered successfully"
              : "Quick Commerce shipment has been delivered successfully",
          });

          // Also emit to delivery boy room
          io.to(`delivery-${deliveryId}`).emit("order-delivered", {
            orderId: id,
            orderNumber: updatedOrder.orderNumber,
            scope: "LOCAL_DELIVERY",
            fulfillmentStatus: "Delivered",
            parentStatus: updatedOrder.status,
            parentDelivered,
            message: "Order delivered successfully",
          });

          // Notify sellers of status update
          notifySellersOfOrderUpdate(io, updatedOrder, "STATUS_UPDATE");
        }
      }

      return res.status(200).json({
        success: true,
        message: result.message,
        data: updatedOrder,
      });
    } catch (error: any) {
      return res.status(400).json({
        success: false,
        message: error.message || "Failed to verify delivery OTP",
      });
    }
  },
);

/**
 * Check Proximity to Seller
 * Checks if delivery boy is within 500m of a specific seller
 */
export const checkSellerProximity = asyncHandler(
  async (req: Request, res: Response) => {
    const { id } = req.params;
    const { sellerId, latitude, longitude } = req.body;
    const deliveryId = req.user?.userId;

    if (!deliveryId) {
      return res.status(401).json({ success: false, message: "Unauthorized" });
    }

    if (!sellerId) {
      return res
        .status(400)
        .json({
          success: false,
          message: "Seller ID, latitude, and longitude are required",
        });
    }

    const latNum = latitude === null || latitude === "" ? NaN : Number(latitude);
    const lngNum = longitude === null || longitude === "" ? NaN : Number(longitude);
    if (
      !Number.isFinite(latNum) ||
      !Number.isFinite(lngNum) ||
      latNum < -90 ||
      latNum > 90 ||
      lngNum < -180 ||
      lngNum > 180
    ) {
      return res.status(400).json({
        success: false,
        message: "Valid latitude (-90..90) and longitude (-180..180) are required",
      });
    }

    const order = await Order.findById(id).populate("items");
    if (!order) {
      return res
        .status(404)
        .json({ success: false, message: "Order not found" });
    }

    const qcCtx = getDeliveryPartnerQcContext(order, deliveryId);
    if (!qcCtx.isAuthorized) {
      return res
        .status(403)
        .json({ success: false, message: "This order is not assigned to you" });
    }

    if (!qcCtx.hasQcItems || qcCtx.isEcommerceOnly) {
      return res.status(403).json({
        success: false,
        message: "This order has no Quick Commerce items assigned to you",
      });
    }

    if (!qcCtx.qcSellerIds.includes(sellerId.toString())) {
      return res.status(400).json({
        success: false,
        message: "Seller does not belong to your assigned Quick Commerce delivery",
      });
    }

    // Get seller location
    const seller = await resolveSellerPickupLocation(String(sellerId));
    if (!seller) {
      return res
        .status(404)
        .json({ success: false, message: "Seller location not found" });
    }

    // Calculate distance using locationHelper
    const { calculateDistance } = await import("../../../utils/locationHelper");
    const distance = calculateDistance(
      latNum,
      lngNum,
      seller.latitude,
      seller.longitude,
    );

    const withinRange = Number.isFinite(distance) && distance <= 0.5; // 500m = 0.5km

    return res.status(200).json({
      success: true,
      data: {
        withinRange,
        distance: distance.toFixed(3), // in km
        distanceMeters: Math.round(distance * 1000), // in meters
        sellerName: seller.storeName,
      },
    });
  },
);

/**
 * Confirm Seller Pickup
 * Confirms pickup from a specific seller and updates order status
 */
export const confirmSellerPickup = asyncHandler(
  async (req: Request, res: Response) => {
    const { id } = req.params;
    const { sellerId, latitude, longitude } = req.body;
    const deliveryId = req.user?.userId;

    if (!deliveryId) {
      return res.status(401).json({ success: false, message: "Unauthorized" });
    }

    if (!sellerId) {
      return res
        .status(400)
        .json({
          success: false,
          message: "Seller ID, latitude, and longitude are required",
        });
    }

    const latNum = latitude === null || latitude === "" ? NaN : Number(latitude);
    const lngNum = longitude === null || longitude === "" ? NaN : Number(longitude);
    if (
      !Number.isFinite(latNum) ||
      !Number.isFinite(lngNum) ||
      latNum < -90 ||
      latNum > 90 ||
      lngNum < -180 ||
      lngNum > 180
    ) {
      return res.status(400).json({
        success: false,
        message: "Valid latitude (-90..90) and longitude (-180..180) are required",
      });
    }

    const order = await Order.findById(id).populate("items");
    if (!order) {
      return res
        .status(404)
        .json({ success: false, message: "Order not found" });
    }

    const qcCtx = getDeliveryPartnerQcContext(order, deliveryId);
    if (!qcCtx.isAuthorized) {
      return res
        .status(403)
        .json({ success: false, message: "This order is not assigned to you" });
    }

    if (!qcCtx.hasQcItems || qcCtx.isEcommerceOnly) {
      return res.status(403).json({
        success: false,
        message: "This order has no Quick Commerce items assigned to you",
      });
    }

    // Ensure the seller belongs to the assigned QC delivery
    if (!qcCtx.qcSellerIds.includes(sellerId.toString())) {
      return res.status(400).json({
        success: false,
        message: "Seller does not belong to your assigned Quick Commerce delivery",
      });
    }

    // Verify proximity to seller
    const seller = await resolveSellerPickupLocation(String(sellerId));
    if (!seller) {
      return res
        .status(404)
        .json({ success: false, message: "Seller location not found" });
    }

    const { calculateDistance } = await import("../../../utils/locationHelper");
    const distance = calculateDistance(
      latNum,
      lngNum,
      seller.latitude,
      seller.longitude,
    );

    if (!Number.isFinite(distance) || distance > 0.5) {
      // 500m = 0.5km
      return res.status(400).json({
        success: false,
        message: `You must be within 500 meters of the seller to confirm pickup. Current distance: ${Math.round(distance * 1000)}m`,
      });
    }

    // Check if this seller is already picked up
    const existingPickup = order.sellerPickups?.find(
      (pickup: any) => pickup.seller.toString() === sellerId,
    );

    if (existingPickup && existingPickup.pickedUpAt) {
      return res.status(400).json({
        success: false,
        message: "This seller has already been picked up",
      });
    }

    // Initialize sellerPickups array if it doesn't exist
    if (!order.sellerPickups) {
      order.sellerPickups = [];
    }

    // Add or update pickup confirmation for this seller
    const pickupIndex = order.sellerPickups.findIndex(
      (pickup: any) => pickup.seller.toString() === sellerId,
    );

    const pickupData = {
      seller: sellerId,
      pickedUpAt: new Date(),
      pickedUpBy: deliveryId,
      latitude,
      longitude,
    };

    if (pickupIndex >= 0) {
      order.sellerPickups[pickupIndex] = pickupData as any;
    } else {
      order.sellerPickups.push(pickupData as any);
    }

    // Calculate pickup completion using ONLY the relevant assigned QC sellers!
    const pickedUpQcSellerIds = order.sellerPickups
      .filter(
        (pickup: any) =>
          pickup.pickedUpAt &&
          qcCtx.qcSellerIds.includes(pickup.seller.toString()),
      )
      .map((pickup: any) => pickup.seller.toString());

    const allPickedUp = qcCtx.qcSellerIds.every((sId) =>
      pickedUpQcSellerIds.includes(sId),
    );

    // Update assigned QC fulfillment group if present
    if (qcCtx.assignedFulfillmentGroup) {
      const fg = (order.fulfillmentGroups as any[])?.find(
        (g) => g.groupId === qcCtx.assignedFulfillmentGroup?.groupId,
      );
      if (fg) {
        fg.status = allPickedUp ? "OutForDelivery" : "ReadyForPickup";
      }
    }

    // If all QC sellers picked up, automatically change status to "Out for Delivery"
    if (
      allPickedUp &&
      order.status !== "Out for Delivery" &&
      order.status !== "Delivered"
    ) {
      order.status = "Out for Delivery";
      order.deliveryBoyStatus = "In Transit";
    }

    await order.save();

    // Emit socket event
    const io = (req.app as any).get("io");
    if (io) {
      io.to(`order-${id}`).emit("seller-pickup-confirmed", {
        orderId: id,
        orderNumber: order.orderNumber,
        sellerId,
        sellerName: seller.storeName,
        allPickedUp,
        newStatus: order.status,
      });

      if (allPickedUp) {
        io.to(`delivery-${deliveryId}`).emit("all-sellers-picked-up", {
          orderId: id,
          orderNumber: order.orderNumber,
          message: "All items picked up. Order is now Out for Delivery.",
        });
      }
    }

    // Return sanitized order representation for response
    const orderObj = order.toObject ? order.toObject() : { ...order };
    const safeOrder = {
      ...orderObj,
      items: mapOrderItems(qcCtx.assignedQcItems),
      assignedSubtotal: qcCtx.assignedQcSubtotal,
      subtotal: qcCtx.assignedQcSubtotal,
      fulfillmentGroups: qcCtx.assignedFulfillmentGroup
        ? [qcCtx.assignedFulfillmentGroup]
        : [],
      shipmentDetails: undefined,
    };

    return res.status(200).json({
      success: true,
      message: allPickedUp
        ? "All sellers picked up! Order status changed to Out for Delivery."
        : `Pickup confirmed from ${seller.storeName}`,
      data: {
        order: safeOrder,
        allPickedUp,
        pickedUpSellers: pickedUpQcSellerIds.length,
        totalSellers: qcCtx.qcSellerIds.length,
      },
    });
  },
);

/**
 * Check Proximity to Customer
 * Checks if delivery boy is within 500m of customer delivery address
 */
export const checkCustomerProximity = asyncHandler(
  async (req: Request, res: Response) => {
    const { id } = req.params;
    const { latitude, longitude } = req.body;
    const deliveryId = req.user?.userId;

    if (!deliveryId) {
      return res.status(401).json({ success: false, message: "Unauthorized" });
    }

    const latNum = Number(latitude);
    const lngNum = Number(longitude);

    if (latitude === undefined || longitude === undefined || isNaN(latNum) || isNaN(lngNum) || latNum < -90 || latNum > 90 || lngNum < -180 || lngNum > 180) {
      return res
        .status(400)
        .json({
          success: false,
          message: "Valid latitude (-90 to 90) and longitude (-180 to 180) are required",
        });
    }

    const order = await Order.findById(id).populate("items");
    if (!order) {
      return res
        .status(404)
        .json({ success: false, message: "Order not found" });
    }

    const qcCtx = getDeliveryPartnerQcContext(order, deliveryId);
    if (!qcCtx.isAuthorized) {
      return res
        .status(403)
        .json({ success: false, message: "This order is not assigned to you" });
    }

    if (!qcCtx.hasQcItems || qcCtx.isEcommerceOnly) {
      return res.status(403).json({
        success: false,
        message: "This order has no Quick Commerce items assigned to you",
      });
    }

    const testModeActive = process.env.NODE_ENV !== "production" && process.env.DELIVERY_TEST_MODE === "true";
    if (testModeActive) {
      return res.status(200).json({
        success: true,
        data: {
          withinRange: true,
          distance: "0.000",
          distanceMeters: 0,
          customerName: order.customerName,
          testMode: true,
          message: "Development Test Mode — GPS proximity check bypassed",
        },
      });
    }

    // Get customer location from delivery address
    const customerLat = order.deliveryAddress?.latitude;
    const customerLng = order.deliveryAddress?.longitude;

    if (!customerLat || !customerLng) {
      return res.status(400).json({
        success: false,
        message: "Customer delivery address coordinates not available",
      });
    }

    // Calculate distance
    const { calculateDistance } = await import("../../../utils/locationHelper");
    const distance = calculateDistance(
      latitude,
      longitude,
      customerLat,
      customerLng,
    );

    const withinRange = distance <= 0.5; // 500m = 0.5km

    return res.status(200).json({
      success: true,
      data: {
        withinRange,
        distance: distance.toFixed(3), // in km
        distanceMeters: Math.round(distance * 1000), // in meters
        customerName: order.customerName,
      },
    });
  },
);

/**
 * Accept Order (REST Endpoint Fallback)
 */
export const acceptOrderController = asyncHandler(
  async (req: Request, res: Response) => {
    const { id } = req.params;
    const deliveryId = req.user?.userId;

    if (!deliveryId) {
      return res.status(401).json({ success: false, message: "Unauthorized" });
    }

    const { handleOrderAcceptance } = await import(
      "../../../services/orderNotificationService"
    );
    const io = (req.app as any).get("io");
    const result = await handleOrderAcceptance(io, id, deliveryId);

    if (result.success) {
      return res.status(200).json(result);
    } else {
      return res.status(400).json(result);
    }
  }
);

/**
 * Reject Order (REST Endpoint Fallback)
 */
export const rejectOrderController = asyncHandler(
  async (req: Request, res: Response) => {
    const { id } = req.params;
    const deliveryId = req.user?.userId;

    if (!deliveryId) {
      return res.status(401).json({ success: false, message: "Unauthorized" });
    }

    const { handleOrderRejection } = await import(
      "../../../services/orderNotificationService"
    );
    const io = (req.app as any).get("io");
    const result = await handleOrderRejection(io, id, deliveryId);

    if (result.success) {
      return res.status(200).json(result);
    } else {
      return res.status(400).json(result);
    }
  }
);

async function runDeliveryQrAction(
  req: Request,
  res: Response,
  fn: (orderId: string, deliveryId: string, io: any) => Promise<unknown>,
) {
  const deliveryId = req.user?.userId;
  if (!deliveryId) {
    return res.status(401).json({ success: false, message: "Unauthorized" });
  }
  const { DeliveryCodQrError } = await import("../../../services/deliveryCodQrService");
  const io = (req.app as any).get("io");
  try {
    const data = await fn(req.params.id, deliveryId, io);
    return res.status(200).json({ success: true, data });
  } catch (error: any) {
    if (error instanceof DeliveryCodQrError) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    throw error;
  }
}

/**
 * Create (or reuse) a single-use fixed-amount Razorpay UPI QR for a COD delivery.
 */
export const createDeliveryUpiQrController = asyncHandler(
  async (req: Request, res: Response) => {
    const { createDeliveryCodQr } = await import("../../../services/deliveryCodQrService");
    return runDeliveryQrAction(req, res, (orderId, deliveryId, io) =>
      createDeliveryCodQr(orderId, deliveryId, io),
    );
  }
);

/**
 * Check payment status of a doorstep COD UPI QR (finalizes payment when captured).
 */
export const getDeliveryUpiQrStatusController = asyncHandler(
  async (req: Request, res: Response) => {
    const { getDeliveryCodQrStatus } = await import("../../../services/deliveryCodQrService");
    return runDeliveryQrAction(req, res, (orderId, deliveryId, io) =>
      getDeliveryCodQrStatus(orderId, req.params.qrCodeId, deliveryId, io),
    );
  }
);

/**
 * Close an unpaid doorstep COD UPI QR when switching back to Cash.
 */
export const closeDeliveryUpiQrController = asyncHandler(
  async (req: Request, res: Response) => {
    const { closeDeliveryCodQr } = await import("../../../services/deliveryCodQrService");
    return runDeliveryQrAction(req, res, (orderId, deliveryId, io) =>
      closeDeliveryCodQr(orderId, req.params.qrCodeId, deliveryId, io),
    );
  }
);

