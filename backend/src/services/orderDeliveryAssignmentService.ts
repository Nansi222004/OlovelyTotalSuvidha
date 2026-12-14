import mongoose from "mongoose";
import { Server as SocketIOServer } from "socket.io";
import Order from "../models/Order";
import OrderItem from "../models/OrderItem";
import Delivery from "../models/Delivery";
import DeliveryAssignment from "../models/DeliveryAssignment";
import Seller from "../models/Seller";
import AppSettings from "../models/AppSettings";
import { calculateDistance } from "../utils/locationHelper";
import { notifyDeliveryBoyOfAssignment } from "./orderNotificationService";

export interface DeliveryActorContext {
  role: "Seller" | "Admin";
  userId: string;
}

export interface FormattedDeliveryPartner {
  _id: any;
  name: string;
  mobile: string;
  email?: string;
  vehicleNumber: string;
  vehicleType: string;
  profileImage: string;
  isOnline: boolean;
  available: string;
  status: string;
  distanceKm: number | null;
  isBusy: boolean;
  activeOrdersCount: number;
}

export async function findOrderForDelivery(orderIdOrNumber: string) {
  if (mongoose.Types.ObjectId.isValid(orderIdOrNumber)) {
    const byId = await Order.findById(orderIdOrNumber);
    if (byId) return byId;
  }
  return await Order.findOne({ orderNumber: orderIdOrNumber });
}

/**
 * Shared available delivery partners retrieval for Seller or Admin.
 * Calculates proximity using Seller store coordinates or canonical Platform Quick Commerce warehouse origin.
 */
/** Smallest pickup radius used for rider matching, so a tiny store radius still finds riders. */
const MIN_RIDER_PICKUP_RADIUS_KM = 5;
const DEFAULT_RIDER_PICKUP_RADIUS_KM = 10;

/** Why online riders were left out of the list, so the UI can explain an empty list. */
export interface RiderAvailabilityMeta {
  /** Origin label (store name or "platform warehouse"); null if the origin location is unknown */
  originLabel: string | null;
  radiusKm: number | null;
  /** Online riders counted before the distance filter */
  onlineCount: number;
  /** Online riders hidden because their location is not known yet */
  hiddenNoLocationCount: number;
  /** Online riders hidden because they are farther than radiusKm */
  hiddenOutOfRangeCount: number;
}

export interface RiderPickupOrigin {
  latitude: number;
  longitude: number;
  radiusKm: number;
  /** Who the origin belongs to, for messages: the store name or "platform warehouse" */
  label: string;
}

const toCoord = (value: any): number | null => {
  const n = typeof value === "string" ? parseFloat(value) : Number(value);
  return Number.isFinite(n) && n !== 0 ? n : null;
};

const toRadius = (value: any): number => {
  const n = Number(value);
  const radius = Number.isFinite(n) && n > 0 ? n : DEFAULT_RIDER_PICKUP_RADIUS_KM;
  return Math.max(MIN_RIDER_PICKUP_RADIUS_KM, radius);
};

/**
 * Where the rider has to pick the order up, and how far away a rider may be.
 * Seller: their own store. Admin: the store that owns the order's local-delivery items,
 * or the platform warehouse for platform-owned items. Returns null when the location
 * is unknown; callers then skip the distance filter, as before.
 */
export async function resolveRiderPickupOrigin(
  order: any,
  actor: DeliveryActorContext
): Promise<RiderPickupOrigin | null> {
  let sellerId: any = actor.role === "Seller" ? actor.userId : null;

  if (!sellerId) {
    const qcGroup = (order.fulfillmentGroups || []).find(
      (g: any) => g.fulfillmentType === "LOCAL_DELIVERY"
    );
    const vendorItem: any = await OrderItem.findOne({
      order: order._id,
      ownerType: "VENDOR",
      status: { $ne: "Cancelled" },
      ...(qcGroup?.items?.length ? { _id: { $in: qcGroup.items } } : {}),
    }).select("seller");
    sellerId = vendorItem?.seller || null;
  }

  if (sellerId) {
    const seller: any = await Seller.findById(sellerId).select("latitude longitude serviceRadiusKm storeName");
    const latitude = toCoord(seller?.latitude);
    const longitude = toCoord(seller?.longitude);
    if (latitude === null || longitude === null) return null;
    return {
      latitude,
      longitude,
      radiusKm: toRadius(seller?.serviceRadiusKm),
      label: seller?.storeName || "the store",
    };
  }

  const settings: any = await AppSettings.findOne().select("platformQuickCommerceFulfillment").lean();
  const platLoc = settings?.platformQuickCommerceFulfillment;
  const latitude = toCoord(platLoc?.latitude);
  const longitude = toCoord(platLoc?.longitude);
  if (latitude === null || longitude === null) return null;
  return {
    latitude,
    longitude,
    radiusKm: toRadius(platLoc?.serviceRadiusKm),
    label: "the platform warehouse",
  };
}

const riderDistanceKm = (origin: RiderPickupOrigin, rider: any): number | null => {
  const coords = rider?.location?.coordinates;
  if (!Array.isArray(coords) || coords.length !== 2) return null;
  const [riderLng, riderLat] = coords;
  if (!Number.isFinite(riderLat) || !Number.isFinite(riderLng) || (riderLat === 0 && riderLng === 0)) return null;
  return Math.round(calculateDistance(origin.latitude, origin.longitude, riderLat, riderLng) * 10) / 10;
};

export async function getAvailableDeliveryPartnersForOrder(
  orderId: string,
  actor: DeliveryActorContext
): Promise<{
  success: boolean;
  message?: string;
  statusCode?: number;
  data?: FormattedDeliveryPartner[];
  meta?: RiderAvailabilityMeta;
}> {
  const order = await findOrderForDelivery(orderId);
  if (!order) {
    return { success: false, message: "Order not found", statusCode: 404 };
  }

  // Channel guard: Local delivery assignment is only applicable for Quick Commerce orders or orders with QC items
  if (order.orderType === "ECOMMERCE") {
    return {
      success: false,
      message:
        "Local delivery assignment is only applicable for Quick Commerce orders. Ecommerce orders are fulfilled via courier shipping.",
      statusCode: 400,
    };
  }


  if (actor.role === "Seller") {
    const sellerItems = await OrderItem.findOne({ order: order._id, seller: actor.userId });
    if (!sellerItems) {
      return {
        success: false,
        message: "You are not authorized to view delivery partners for this order",
        statusCode: 403,
      };
    }

    const seller = await Seller.findById(actor.userId).select("latitude longitude vendorType");
    if (seller?.vendorType === "ECOMMERCE") {
      return {
        success: false,
        message: "ECOMMERCE-only vendors cannot assign local delivery partners. Use courier shipping.",
        statusCode: 400,
      };
    }

    if (order.fulfillmentGroups && order.fulfillmentGroups.length > 0) {
      const qcGroup = order.fulfillmentGroups.find(
        (g: any) => g.fulfillmentType === "LOCAL_DELIVERY"
      );
      if (!qcGroup) {
        return {
          success: false,
          message: "Your items in this order are fulfilled via Courier Shipping. Local delivery partners cannot be assigned.",
          statusCode: 400,
        };
      }

      const sellerHasQcItem = await OrderItem.exists({
        order: order._id,
        seller: actor.userId,
        _id: { $in: qcGroup.items },
      });
      if (!sellerHasQcItem) {
        return {
          success: false,
          message: "Your items in this order are fulfilled via Courier Shipping. Local delivery partners cannot be assigned.",
          statusCode: 400,
        };
      }
    }

  } else {
    // Admin context: Platform-owned Quick Commerce
    const hasPlatformQcItems = await OrderItem.exists({
      order: order._id,
      ownerType: "PLATFORM",
      productType: "QUICK_COMMERCE",
      status: { $ne: "Cancelled" },
    });

    const hasQcGroup = (order.fulfillmentGroups || []).some(
      (g: any) => g.fulfillmentType === "LOCAL_DELIVERY"
    );

    if (!hasPlatformQcItems && !hasQcGroup && order.orderType !== "QUICK_COMMERCE") {
      return {
        success: false,
        message: "This order does not contain Quick Commerce items requiring local delivery assignment.",
        statusCode: 400,
      };
    }
  }

  // Pickup point (seller's store, or platform warehouse for platform items) and the
  // radius riders must be within. Riders far away (e.g. another state) are not offered.
  const origin = await resolveRiderPickupOrigin(order, actor);

  // Fetch active & online delivery partners
  const deliveryBoys = await Delivery.find({
    status: "Active",
    isOnline: true,
    available: "Available",
  }).select(
    "name mobile email vehicleNumber vehicleType isOnline available status location profileImage"
  );

  // Count active in-progress orders for each delivery boy
  const busyOrders = await Order.find({
    deliveryBoy: { $in: deliveryBoys.map((d) => d._id) },
    deliveryBoyStatus: { $in: ["Assigned", "Picked Up", "In Transit"] },
    status: { $nin: ["Delivered", "Cancelled", "Rejected", "Returned"] },
  }).select("deliveryBoy");

  const riderOrderCounts: Record<string, number> = {};
  busyOrders.forEach((o) => {
    const id = o.deliveryBoy?.toString();
    if (id) {
      riderOrderCounts[id] = (riderOrderCounts[id] || 0) + 1;
    }
  });

  let hiddenNoLocationCount = 0;
  let hiddenOutOfRangeCount = 0;
  const ridersInRange = origin
    ? deliveryBoys.filter((rider) => {
        const distanceKm = riderDistanceKm(origin, rider);
        // Unknown rider location cannot be checked, so it is not offered
        if (distanceKm === null) {
          hiddenNoLocationCount += 1;
          return false;
        }
        if (distanceKm > origin.radiusKm) {
          hiddenOutOfRangeCount += 1;
          return false;
        }
        return true;
      })
    : deliveryBoys;

  const formattedRiders: FormattedDeliveryPartner[] = ridersInRange.map((rider) => {
    const distanceKm: number | null = origin ? riderDistanceKm(origin, rider) : null;

    const activeOrdersCount = riderOrderCounts[rider._id.toString()] || 0;
    const isBusy = activeOrdersCount > 0;

    return {
      _id: rider._id,
      name: rider.name,
      mobile: rider.mobile,
      email: rider.email,
      vehicleNumber: rider.vehicleNumber || "",
      vehicleType: rider.vehicleType || "Bike",
      profileImage: rider.profileImage || "",
      isOnline: rider.isOnline,
      available: rider.available,
      status: rider.status,
      distanceKm,
      isBusy,
      activeOrdersCount,
    };
  });

  // Sort: Available non-busy riders first, then by distance ascending
  formattedRiders.sort((a, b) => {
    if (a.isBusy !== b.isBusy) return a.isBusy ? 1 : -1;
    if (a.distanceKm !== null && b.distanceKm !== null) return a.distanceKm - b.distanceKm;
    if (a.distanceKm !== null) return -1;
    if (b.distanceKm !== null) return 1;
    return a.name.localeCompare(b.name);
  });

  return {
    success: true,
    data: formattedRiders,
    meta: {
      originLabel: origin?.label ?? null,
      radiusKm: origin?.radiusKm ?? null,
      onlineCount: deliveryBoys.length,
      hiddenNoLocationCount,
      hiddenOutOfRangeCount,
    },
  };
}

/**
 * Shared delivery partner assignment for Seller or Admin.
 * Atomically updates Order, updates LOCAL_DELIVERY fulfillment group, logs assignment, and notifies driver.
 */
export async function assignDeliveryPartnerToOrder(
  orderId: string,
  deliveryBoyId: string,
  actor: DeliveryActorContext,
  io?: SocketIOServer
): Promise<{ success: boolean; message: string; statusCode?: number; data?: any }> {
  if (!deliveryBoyId) {
    return { success: false, message: "Delivery partner ID is required", statusCode: 400 };
  }

  const order = await findOrderForDelivery(orderId);
  if (!order) {
    return { success: false, message: "Order not found", statusCode: 404 };
  }

  // Channel guard
  if (order.orderType === "ECOMMERCE") {
    return {
      success: false,
      message:
        "Local delivery assignment is only applicable for Quick Commerce orders. Ecommerce orders are fulfilled via courier shipping.",
      statusCode: 400,
    };
  }

  // Authorization check
  if (actor.role === "Seller") {
    const sellerItems = await OrderItem.findOne({ order: order._id, seller: actor.userId });
    if (!sellerItems) {
      return {
        success: false,
        message: "You are not authorized to assign delivery for this order",
        statusCode: 403,
      };
    }

    const seller = await Seller.findById(actor.userId).select("vendorType");
    if (seller?.vendorType === "ECOMMERCE") {
      return {
        success: false,
        message: "ECOMMERCE-only vendors cannot assign local delivery partners. Use courier shipping.",
        statusCode: 400,
      };
    }

    if (order.fulfillmentGroups && order.fulfillmentGroups.length > 0) {
      const qcGroup = order.fulfillmentGroups.find(
        (g: any) => g.fulfillmentType === "LOCAL_DELIVERY"
      );
      if (!qcGroup) {
        return {
          success: false,
          message: "Your items in this order are fulfilled via Courier Shipping. Local delivery partners cannot be assigned.",
          statusCode: 400,
        };
      }

      const sellerHasQcItem = await OrderItem.exists({
        order: order._id,
        seller: actor.userId,
        _id: { $in: qcGroup.items },
      });
      if (!sellerHasQcItem) {
        return {
          success: false,
          message: "Your items in this order are fulfilled via Courier Shipping. Local delivery partners cannot be assigned.",
          statusCode: 400,
        };
      }
    }
  } else {
    // Admin context: Must have QC items
    const hasPlatformQcItems = await OrderItem.exists({
      order: order._id,
      ownerType: "PLATFORM",
      productType: "QUICK_COMMERCE",
      status: { $ne: "Cancelled" },
    });

    const hasQcGroup = (order.fulfillmentGroups || []).some(
      (g: any) => g.fulfillmentType === "LOCAL_DELIVERY"
    );

    if (!hasPlatformQcItems && !hasQcGroup && order.orderType !== "QUICK_COMMERCE") {
      return {
        success: false,
        message: "This order does not contain Quick Commerce items requiring local delivery assignment.",
        statusCode: 400,
      };
    }
  }

  if (["Delivered", "Cancelled", "Rejected", "Returned"].includes(order.status)) {
    return {
      success: false,
      message: `Cannot assign delivery partner to order with status ${order.status}`,
      statusCode: 400,
    };
  }

  // Verify delivery boy exists and is active
  const deliveryBoy = await Delivery.findById(deliveryBoyId);
  if (!deliveryBoy) {
    return { success: false, message: "Delivery partner not found", statusCode: 404 };
  }

  if (deliveryBoy.status !== "Active") {
    return { success: false, message: "Delivery partner is not active", statusCode: 400 };
  }

  // The rider must be near the pickup point (same rule as the rider list)
  const pickupOrigin = await resolveRiderPickupOrigin(order, actor);
  if (pickupOrigin) {
    const distanceKm = riderDistanceKm(pickupOrigin, deliveryBoy);
    if (distanceKm === null) {
      return {
        success: false,
        message: "This delivery partner's location is unknown. Ask them to go online with location enabled, then try again.",
        statusCode: 400,
      };
    }
    if (distanceKm > pickupOrigin.radiusKm) {
      return {
        success: false,
        message: `This delivery partner is ${distanceKm} km from ${pickupOrigin.label}. Only partners within ${pickupOrigin.radiusKm} km can be assigned.`,
        statusCode: 400,
      };
    }
  }

  // Check if order is already assigned to a different rider
  if (order.deliveryBoy && order.deliveryBoy.toString() !== deliveryBoyId.toString()) {
    return {
      success: false,
      message: "Order is already assigned to another delivery partner",
      statusCode: 409,
    };
  }

  const nextStatus =
    order.status === "Pending" || order.status === "Received" || order.status === "Accepted"
      ? "Processed"
      : order.status;

  // Update LOCAL_DELIVERY group with assigned rider while keeping COURIER_SHIPPING groups untouched
  const updatedFulfillmentGroups = (order.fulfillmentGroups || []).map((fg: any) => {
    const fgObj = fg.toObject ? fg.toObject() : { ...fg };
    if (fgObj.fulfillmentType === "LOCAL_DELIVERY") {
      return {
        ...fgObj,
        deliveryBoy: deliveryBoyId,
        status: fgObj.status === "Pending" ? "Processing" : fgObj.status,
      };
    }
    return fgObj;
  });

  const updatedOrder = await Order.findOneAndUpdate(
    {
      _id: order._id,
      $or: [
        { deliveryBoy: null },
        { deliveryBoy: { $exists: false } },
        { deliveryBoy: deliveryBoyId },
      ],
      status: { $nin: ["Delivered", "Cancelled", "Rejected", "Returned"] },
    },
    {
      $set: {
        deliveryBoy: deliveryBoyId,
        deliveryBoyStatus: "Assigned",
        assignedAt: new Date(),
        deliveryPreference: actor.role === "Seller" ? "Self" : "Admin",
        deliveryAssignmentStatus: "Assigned",
        deliveryAssignmentResolvedAt: new Date(),
        status: nextStatus,
        fulfillmentGroups: updatedFulfillmentGroups,
      },
    },
    { new: true }
  )
    .populate("customer", "name email phone")
    .populate("deliveryBoy", "name mobile email vehicleNumber vehicleType")
    .populate("fulfillmentGroups.deliveryBoy", "name mobile email vehicleNumber vehicleType")
    .populate("items");

  if (!updatedOrder) {
    const currentOrder = await Order.findById(order._id);
    if (currentOrder?.deliveryBoy && currentOrder.deliveryBoy.toString() !== deliveryBoyId.toString()) {
      return {
        success: false,
        message: "Order was already assigned to another delivery partner",
        statusCode: 409,
      };
    }
    return { success: false, message: "Failed to assign delivery partner", statusCode: 400 };
  }

  // Create or update delivery assignment record
  await DeliveryAssignment.findOneAndUpdate(
    { order: order._id },
    {
      order: order._id,
      deliveryBoy: deliveryBoyId,
      assignedAt: new Date(),
      assignedBy: actor.userId,
      status: "Assigned",
    },
    { upsert: true, new: true }
  );

  // Trigger notification to delivery boy & broadcast order update
  if (io) {
    notifyDeliveryBoyOfAssignment(io, updatedOrder, deliveryBoyId);

    io.to(`order-${order._id}`).emit("order-updated", {
      orderId: order._id,
      orderNumber: order.orderNumber,
      deliveryBoy: deliveryBoyId,
      deliveryBoyName: deliveryBoy.name,
      deliveryBoyPhone: deliveryBoy.mobile,
      status: updatedOrder.status,
      deliveryBoyStatus: "Assigned",
      deliveryAssignmentStatus: "Assigned",
    });
  }

  return {
    success: true,
    message: "Delivery partner assigned successfully",
    data: updatedOrder,
  };
}
