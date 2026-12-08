import { Server as SocketIOServer } from "socket.io";
import mongoose from "mongoose";
import Order from "../models/Order";
import OrderItem from "../models/OrderItem";
import { notifyDeliveryBoysOfNewOrder } from "./orderNotificationService";
import { sendOrderStatusNotification } from "./notificationService";

type FulfillmentOutcome =
  | "waiting_for_sellers"
  | "all_rejected"
  | "ready_for_delivery"
  | "self_delivery";

interface FulfillmentComputation {
  uniqueSellerIds: string[];
  acceptedSellerIds: string[];
  rejectedSellerIds: string[];
  pendingSellerIds: string[];
  fulfillableItemIds: mongoose.Types.ObjectId[];
  allHaveResponded: boolean;
  anyAccepted: boolean;
  allRejected: boolean;
  outcome: FulfillmentOutcome;
}

export function computeFulfillment(order: any, items: any[]): FulfillmentComputation {
  const sellerItems = items.filter(
    (item: any) => item.ownerType !== "PLATFORM" && Boolean(item.seller),
  );
  const platformItems = items.filter(
    (item: any) =>
      item.ownerType === "PLATFORM" && item.productType === "QUICK_COMMERCE",
  );
  const platformEcommerceItems = items.filter(
    (item: any) =>
      item.ownerType === "PLATFORM" && item.productType === "ECOMMERCE",
  );

  const uniqueSellerIds = [
    ...new Set(sellerItems.map((item: any) => item.seller.toString())),
  ];

  const acceptedSellerIds = [
    ...new Set(
      sellerItems
        .filter((item: any) => item.sellerStatus === "Accepted")
        .map((item: any) => item.seller.toString()),
    ),
  ];

  const rejectedSellerIds = [
    ...new Set(
      sellerItems
        .filter((item: any) => item.sellerStatus === "Rejected")
        .map((item: any) => item.seller.toString()),
    ),
  ];

  const pendingSellerIds = uniqueSellerIds.filter(
    (sellerId) =>
      !acceptedSellerIds.includes(sellerId) && !rejectedSellerIds.includes(sellerId),
  );

  // Platform fulfillment status evaluation
  let platformResponded = true;
  let platformAccepted = false;
  let platformRejected = false;

  if (platformItems.length > 0) {
    const allPlatAccepted = platformItems.every((it: any) => it.sellerStatus === "Accepted");
    const allPlatRejected = platformItems.every((it: any) => it.sellerStatus === "Rejected" || it.status === "Cancelled");
    if (allPlatAccepted) {
      platformAccepted = true;
      platformResponded = true;
    } else if (allPlatRejected) {
      platformRejected = true;
      platformResponded = true;
    } else {
      platformResponded = false;
    }
  }

  const fulfillableItemIds = items
    .filter(
      (item: any) =>
        item.status !== "Cancelled" &&
        (item.sellerStatus === "Accepted" ||
          (item.ownerType === "PLATFORM" && item.productType === "ECOMMERCE")),
    )
    .map((item: any) => item._id as mongoose.Types.ObjectId);

  const allHaveResponded = pendingSellerIds.length === 0 && platformResponded;
  const anyAccepted = acceptedSellerIds.length > 0 || platformAccepted || platformEcommerceItems.length > 0;
  const hasResponseParticipants = uniqueSellerIds.length > 0 || platformItems.length > 0;
  const allRejected = hasResponseParticipants && allHaveResponded &&
    platformEcommerceItems.length === 0 &&
    (uniqueSellerIds.length === 0 || rejectedSellerIds.length === uniqueSellerIds.length) &&
    (platformItems.length === 0 || platformRejected);

  let outcome: FulfillmentOutcome = "waiting_for_sellers";
  if (allRejected) {
    outcome = "all_rejected";
  } else if (allHaveResponded && anyAccepted) {
    outcome = "ready_for_delivery";
  }

  return {
    uniqueSellerIds,
    acceptedSellerIds,
    rejectedSellerIds,
    pendingSellerIds,
    fulfillableItemIds,
    allHaveResponded,
    anyAccepted,
    allRejected,
    outcome,
  };
}

async function tryStartDeliveryAssignment(orderId: mongoose.Types.ObjectId): Promise<boolean> {
  const lockResult = await Order.findOneAndUpdate(
    {
      _id: orderId,
      deliveryBoy: { $exists: false },
      deliveryAssignmentStatus: { $in: ["NotStarted", "Failed", "Cancelled"] },
    },
    {
      $set: {
        deliveryAssignmentStatus: "Queued",
        deliveryAssignmentTriggeredAt: new Date(),
      },
    },
    { new: true },
  ).select("_id");

  return Boolean(lockResult);
}

export async function recomputeOrderFulfillment(
  orderId: string,
  io?: SocketIOServer,
): Promise<{
  outcome: FulfillmentOutcome;
  allHaveResponded: boolean;
  anyAccepted: boolean;
  allRejected: boolean;
}> {
  const order = await Order.findById(orderId);
  if (!order) {
    throw new Error("Order not found");
  }

  const items = await OrderItem.find({ order: order._id }).select(
    "_id seller sellerStatus status ownerType productType",
  );

  const state = computeFulfillment(order, items);

  order.acceptedSellerIds = state.acceptedSellerIds.map(
    (sellerId) => new mongoose.Types.ObjectId(sellerId),
  );
  order.rejectedSellerIds = state.rejectedSellerIds.map(
    (sellerId) => new mongoose.Types.ObjectId(sellerId),
  );
  order.fulfillableItems = state.fulfillableItemIds;

  if (state.allRejected) {
    const wasAlreadyCancelled = order.status === "Cancelled";
    order.status = "Cancelled";
    order.cancellationReason = order.cancellationReason || "All sellers rejected the order.";
    order.cancelledAt = order.cancelledAt || new Date();
    order.sellerConfirmationStatus = "Rejected";
    order.deliveryAssignmentStatus = "Cancelled";
    order.deliveryAssignmentResolvedAt = new Date();
    await order.save();

    // Nobody will hand over the parcels: cancel every booked courier shipment with the carrier
    // (idempotent; already-cancelled groups are skipped, failures are logged for manual action).
    try {
      const { cancelCourierShipmentsForOrder } = await import("./shipping/shippingService");
      await cancelCourierShipmentsForOrder(order._id.toString(), { reason: order.cancellationReason });
    } catch (courierErr) {
      console.error("Error cancelling courier shipments on all_rejected:", courierErr);
    }

    // Settle every item: stock back, seller commissions cancelled, and everything the customer
    // actually paid (wallet AND online, minus anything already refunded) returned. Previously only
    // online payments were refunded and rejected items never had their stock restored.
    try {
      const { settleCancelledOrderItems } = await import("./orderPartCancellationService");
      const settlement = await settleCancelledOrderItems(
        order._id.toString(),
        items.map((item: any) => String(item._id)),
        { reason: order.cancellationReason },
      );
      if (!settlement.success) console.error(`Settlement failed on all_rejected for ${order.orderNumber}: ${settlement.message}`);
    } catch (refundErr) {
      console.error("Error settling cancelled items on all_rejected:", refundErr);
    }

    // The order is already marked Cancelled above, so the settlement service skips its own
    // "release on cancel" step. Give the first-order free shipping back here, otherwise a customer
    // whose very first order was rejected (e.g. admin rejected platform items) loses the benefit.
    // Only on the transition to Cancelled: a later re-run must not release a benefit the customer
    // has since used on another order.
    if (!wasAlreadyCancelled && (order as any).firstOrderFreeShippingApplied && order.customer) {
      try {
        const { releaseFirstOrderFreeShippingClaim } = await import("./shipping/shippingPromotionService");
        const customerId = (order.customer as any)._id || order.customer;
        await releaseFirstOrderFreeShippingClaim(customerId);
      } catch (releaseErr) {
        console.error(`First-order free shipping release failed on all_rejected for ${order.orderNumber}:`, releaseErr);
      }
    }
    if (!wasAlreadyCancelled) {
      const { releasePromotionUsageSafely } = await import("./promotionService");
      await releasePromotionUsageSafely(order, "all_rejected");
    }

    if (io) {
      io.to(`order-${orderId}`).emit("order-status-update", {
        orderId,
        status: "Cancelled",
        message: "Unfortunately, all sellers rejected your order. It has been cancelled.",
      });
    }

    if (order.customer) {
      const customerId = (order.customer as any)._id?.toString() || order.customer.toString();
      sendOrderStatusNotification(order._id.toString(), customerId, "Cancelled", io).catch((e) =>
        console.error("Error sending customer cancellation notification on all_rejected:", e)
      );
    }

    return {
      outcome: "all_rejected",
      allHaveResponded: true,
      anyAccepted: false,
      allRejected: true,
    };
  }

  if (!state.allHaveResponded) {
    order.sellerConfirmationStatus = state.anyAccepted ? "Partial" : "Pending";
    if (state.anyAccepted && order.status !== "Accepted") {
      order.status = "Accepted";
    }
    if (order.deliveryAssignmentStatus === "Queued" || order.deliveryAssignmentStatus === "Searching") {
      order.deliveryAssignmentStatus = "NotStarted";
    }
    await order.save();

    return {
      outcome: "waiting_for_sellers",
      allHaveResponded: false,
      anyAccepted: state.anyAccepted,
      allRejected: false,
    };
  }

  order.status = "Accepted";
  order.sellerConfirmationStatus = "Resolved";
  order.deliveryAssignmentResolvedAt = undefined;
  await order.save();

  // Notify customer that order was accepted by seller
  if (order.customer) {
    const customerId = (order.customer as any)._id?.toString() || order.customer.toString();
    sendOrderStatusNotification(order._id.toString(), customerId, "Accepted", io).catch((e) =>
      console.error("Error sending customer Accepted notification:", e)
    );
  }

  // Manual Assignment Model:
  // "Self" (Assign by Seller) -> Seller manually selects specific rider.
  // "Admin" (Assign by Admin) -> Admin manually assigns specific rider.
  // No automatic multi-rider broadcast for manual assignment preferences.
  const shouldTriggerAssignment = false;

  if (io && state.rejectedSellerIds.length > 0) {
    io.to(`order-${orderId}`).emit("order-partial-rejection", {
      orderId,
      message:
        "Some items in your order were rejected by a seller and have been cancelled. The remaining items will be delivered.",
    });
  }

  if (!shouldTriggerAssignment) {
    const hasQc = (order.fulfillmentGroups || []).some((g: any) => g.fulfillmentType === 'LOCAL_DELIVERY') || (order.orderType === 'QUICK_COMMERCE');
    if (!hasQc) {
      order.deliveryAssignmentStatus = "Cancelled";
    } else if (!["Assigned", "Queued", "Searching"].includes(order.deliveryAssignmentStatus || "")) {
      order.deliveryAssignmentStatus = order.deliveryBoy ? "Assigned" : "NotStarted";
    }
    order.deliveryAssignmentResolvedAt = order.deliveryBoy ? new Date() : order.deliveryAssignmentResolvedAt;
    await order.save();

    return {
      outcome: "ready_for_delivery",
      allHaveResponded: true,
      anyAccepted: true,
      allRejected: false,
    };
  }

  const deliveryOrder = await Order.findById(order._id)
    .populate({
      path: "items",
      match: { sellerStatus: "Accepted", status: { $ne: "Cancelled" } },
      populate: { path: "seller" },
    })
    .lean();

  if (!deliveryOrder || !Array.isArray(deliveryOrder.items) || deliveryOrder.items.length === 0) {
    await Order.findByIdAndUpdate(order._id, {
      $set: {
        deliveryAssignmentStatus: "Failed",
      },
    });

    return {
      outcome: "ready_for_delivery",
      allHaveResponded: true,
      anyAccepted: true,
      allRejected: false,
    };
  }

  await Order.findByIdAndUpdate(order._id, {
    $set: {
      deliveryAssignmentStatus: "Searching",
    },
  });

  try {
    if (io) {
      await notifyDeliveryBoysOfNewOrder(io, deliveryOrder);
    }
  } catch (error) {
    await Order.findByIdAndUpdate(order._id, {
      $set: {
        deliveryAssignmentStatus: "Failed",
      },
    });
    throw error;
  }

  return {
    outcome: "ready_for_delivery",
    allHaveResponded: true,
    anyAccepted: true,
    allRejected: false,
  };
}
