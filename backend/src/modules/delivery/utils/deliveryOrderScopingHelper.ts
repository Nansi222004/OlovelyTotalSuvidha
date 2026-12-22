import mongoose from "mongoose";
import { isFulfillmentStatusActionable } from "../../../utils/fulfillmentStatus";

export interface DeliveryPartnerQcContext {
  isAuthorized: boolean;
  hasQcItems: boolean;
  isEcommerceOnly: boolean;
  assignedQcItems: any[];
  assignedQcSubtotal: number;
  assignedQcShippingFee: number;
  assignedQcTotal: number;
  assignedQcCodAmount: number;
  qcSellerIds: string[];
  assignedQcGroups: any[];
  assignedFulfillmentGroup?: any;
  relevantSellerPickups: any[];
  displayStatus: string;
  isActionable: boolean;
}

export const isDeliveryQcStatusActionable = (status: unknown): boolean =>
  isFulfillmentStatusActionable(status);

/**
 * Pure helper function to inspect an order and resolve Quick Commerce scoping
 * for an authenticated delivery partner.
 * 
 * ZERO DATABASE MUTATION. Does not modify the input order or DB documents.
 * 
 * @param order Order document (plain object or Mongoose document)
 * @param deliveryBoyId The authenticated delivery partner's ID
 * @param hasActiveOffer Optional boolean indicating if deliveryBoyId has an active pending offer for this order
 */
export function getDeliveryPartnerQcContext(
  order: any,
  deliveryBoyId: string,
  hasActiveOffer: boolean = false
): DeliveryPartnerQcContext {
  if (!order || !deliveryBoyId) {
    return {
      isAuthorized: false,
      hasQcItems: false,
      isEcommerceOnly: false,
      assignedQcItems: [],
      assignedQcSubtotal: 0,
      assignedQcShippingFee: 0,
      assignedQcTotal: 0,
      assignedQcCodAmount: 0,
      qcSellerIds: [],
      assignedQcGroups: [],
      relevantSellerPickups: [],
      displayStatus: "Pending",
      isActionable: false,
    };
  }

  const orderObj = order.toObject ? order.toObject() : order;
  const normalizedDeliveryId = deliveryBoyId.toString().trim();

  const fulfillmentGroups = Array.isArray(orderObj.fulfillmentGroups)
    ? orderObj.fulfillmentGroups
    : [];

  const hasFulfillmentGroups = fulfillmentGroups.length > 0;

  // 1. Identify Quick Commerce groups (LOCAL_DELIVERY) vs Ecommerce groups (COURIER_SHIPPING / THIRD_PARTY_API)
  const qcGroups = fulfillmentGroups.filter(
    (g: any) => g.fulfillmentType === "LOCAL_DELIVERY"
  );
  const ecomGroups = fulfillmentGroups.filter(
    (g: any) =>
      g.fulfillmentType === "COURIER_SHIPPING" ||
      g.fulfillmentType === "THIRD_PARTY_API"
  );

  const isEcommerceOnly =
    orderObj.orderType === "ECOMMERCE" ||
    (hasFulfillmentGroups && qcGroups.length === 0 && ecomGroups.length > 0);

  // If order is purely Ecommerce courier shipping, local delivery partner has no QC items
  if (isEcommerceOnly) {
    return {
      isAuthorized: false,
      hasQcItems: false,
      isEcommerceOnly: true,
      assignedQcItems: [],
      assignedQcSubtotal: 0,
      assignedQcShippingFee: 0,
      assignedQcTotal: 0,
      assignedQcCodAmount: 0,
      qcSellerIds: [],
      assignedQcGroups: [],
      relevantSellerPickups: [],
      displayStatus: orderObj.status || "Pending",
      isActionable: false,
    };
  }

  // 2. Ownership & Authorization check using existing assignment source of truth
  const orderAssignedId = orderObj.deliveryBoy
    ? (orderObj.deliveryBoy._id || orderObj.deliveryBoy).toString()
    : null;

  const isDirectlyAssigned = orderAssignedId === normalizedDeliveryId;

  // For orders with fulfillment groups, check if this partner is assigned to the QC group or top-level order
  let assignedQcGroups: any[] = [];
  if (hasFulfillmentGroups) {
    assignedQcGroups = qcGroups.filter((g: any) => {
      const groupBoyId = g.deliveryBoy
        ? (g.deliveryBoy._id || g.deliveryBoy).toString()
        : null;
      return (
        groupBoyId === normalizedDeliveryId ||
        (!groupBoyId && isDirectlyAssigned)
      );
    });

    // If not directly assigned yet but has an active offer for QC groups
    if (assignedQcGroups.length === 0 && hasActiveOffer) {
      assignedQcGroups = qcGroups.filter((g: any) => !g.deliveryBoy || g.deliveryBoy.toString() === normalizedDeliveryId);
      if (assignedQcGroups.length === 0) {
        assignedQcGroups = qcGroups;
      }
    }
  }

  const isAuthorized =
    isDirectlyAssigned ||
    assignedQcGroups.length > 0 ||
    hasActiveOffer;

  if (!isAuthorized) {
    return {
      isAuthorized: false,
      hasQcItems: qcGroups.length > 0 || (!hasFulfillmentGroups && orderObj.orderType !== "ECOMMERCE"),
      isEcommerceOnly: false,
      assignedQcItems: [],
      assignedQcSubtotal: 0,
      assignedQcShippingFee: 0,
      assignedQcTotal: 0,
      assignedQcCodAmount: 0,
      qcSellerIds: [],
      assignedQcGroups: [],
      relevantSellerPickups: [],
      displayStatus: orderObj.status || "Pending",
      isActionable: false,
    };
  }

  // 3. Resolve assigned QC items
  const allItems = Array.isArray(orderObj.items) ? orderObj.items : [];
  let assignedQcItems: any[] = [];

  if (hasFulfillmentGroups) {
    if (assignedQcGroups.length > 0) {
      const assignedItemIds = new Set<string>();
      assignedQcGroups.forEach((g: any) => {
        if (Array.isArray(g.items)) {
          g.items.forEach((it: any) => {
            const id = (it._id || it).toString();
            assignedItemIds.add(id);
          });
        }
      });

      assignedQcItems = allItems.filter((item: any) => {
        const itemId = (item._id || item).toString();
        return assignedItemIds.has(itemId);
      });
    } else {
      assignedQcItems = [];
    }
  } else {
    // Legacy / simple QC order with no fulfillment groups
    // If orderType is not ECOMMERCE, items belong to QC
    assignedQcItems = allItems.filter((item: any) => {
      return item.productType !== "ECOMMERCE";
    });
  }

  const hasQcItems =
    assignedQcItems.length > 0 ||
    qcGroups.length > 0 ||
    (!hasFulfillmentGroups && orderObj.orderType !== "ECOMMERCE");

  // Cancelled items (seller-rejected / partially cancelled) are never handed over or paid for.
  const isCancelledItem = (item: any) => String(item?.status || "") === "Cancelled";
  const isCancelledGroup = (group: any) => String(group?.status || "") === "Cancelled";

  // 4. Calculate QC item subtotal from assigned items only
  const assignedQcSubtotal = assignedQcItems.filter((item: any) => !isCancelledItem(item)).reduce((acc: number, item: any) => {
    const itemTotal =
      typeof item.total === "number" && !isNaN(item.total)
        ? item.total
        : (Number(item.unitPrice || item.price || 0) * Number(item.quantity || 1));
    // Buy X Get Y: free units are not collected at the door
    const promoDiscount = Math.max(0, Number(item?.promotion?.promoDiscount) || 0);
    return acc + Math.max(0, Number(itemTotal || 0) - promoDiscount);
  }, 0);

  // Calculate assigned QC shipping fee
  let assignedQcShippingFee = 0;
  if (hasFulfillmentGroups) {
    assignedQcShippingFee = assignedQcGroups.filter((g: any) => !isCancelledGroup(g)).reduce((acc: number, g: any) => {
      return acc + Number(g.shippingFee || 0);
    }, 0);
  } else if (orderObj.orderType !== "ECOMMERCE" && assignedQcItems.length > 0) {
    assignedQcShippingFee = Number(orderObj.shipping || 0);
  }

  const assignedQcTotal = Number((assignedQcSubtotal + assignedQcShippingFee).toFixed(2));

  // Calculate actual COD amount this delivery partner is responsible to collect
  let assignedQcCodAmount = 0;
  const isCod = String(orderObj.paymentMethod || "").toUpperCase() === "COD" && !orderObj.qcDoorstepOnlinePaid;

  if (isCod && isAuthorized && hasQcItems && !isEcommerceOnly) {
    const fullCodPending = Number(orderObj.codAmountPending ?? orderObj.total ?? 0);
    if (fullCodPending > 0) {
      if (orderObj.orderType === "QUICK_COMMERCE" && qcGroups.length <= 1) {
        // Pure QC single-rider order: full COD pending belongs to this rider
        assignedQcCodAmount = fullCodPending;
      } else {
        // Mixed/multi-group orders are explicit fulfillment partitions. The local rider
        // collects the assigned QC items + QC shipping, plus the customer's tip (B-1: the
        // tip is 100% the rider's, so the rider collects it in person). The tip is collected
        // once, by the rider of the first QC group. Ecommerce items, the platform fee and
        // coupon/wallet reductions belong to the courier's share (see courierCodService).
        const tipAmount = Math.max(0, Number(orderObj.tipAmount) || 0);
        const tipOwnerGroup = qcGroups.find((g: any) => !isCancelledGroup(g));
        // Legacy orders without QC groups: this rider is the only collector. Otherwise only the
        // rider of the first non-cancelled QC group collects it (none if every QC part is cancelled).
        const collectsTip = qcGroups.length === 0 || (!!tipOwnerGroup && assignedQcGroups.includes(tipOwnerGroup));
        // The small cart fee and QC COD charge belong to the Quick Commerce part too: collected with the tip.
        const smallCartFee = Math.max(0, Number(orderObj.smallCartFee) || 0);
        const qcCodCharge = Math.max(0, Number(orderObj.qcCodCharge) || 0);
        assignedQcCodAmount = Math.min(
          assignedQcTotal + (collectsTip ? tipAmount + smallCartFee + qcCodCharge : 0),
          fullCodPending,
        );
      }
      // Safety cap: cannot exceed full COD pending or assigned gross
      assignedQcCodAmount = Math.min(assignedQcCodAmount, fullCodPending);
    }
  }

  // 5. Determine unique QC seller IDs from assigned QC items
  const qcSellerIdSet = new Set<string>();
  assignedQcItems.forEach((item: any) => {
    const sId = item.seller ? (item.seller._id || item.seller).toString() : null;
    if (sId) {
      qcSellerIdSet.add(sId);
    }
  });
  const qcSellerIds = Array.from(qcSellerIdSet);

  // 6. Filter seller pickups to only include QC sellers
  const allPickups = Array.isArray(orderObj.sellerPickups)
    ? orderObj.sellerPickups
    : [];
  const relevantSellerPickups = allPickups.filter((p: any) => {
    const sId = p.seller ? (p.seller._id || p.seller).toString() : null;
    return sId && qcSellerIdSet.has(sId);
  });

  // 7. Determine display status for the delivery partner view
  let displayStatus = orderObj.status || "Pending";
  if (assignedQcGroups.length > 0) {
    const groupStatuses = assignedQcGroups.map((group: any) => group.status);
    const groupStatus = groupStatuses.every((status: string) => status === "Delivered")
      ? "Delivered"
      : groupStatuses.find((status: string) => isDeliveryQcStatusActionable(status)) || groupStatuses[0];
    if (groupStatus === "Delivered") {
      displayStatus = "Delivered";
    } else if (groupStatus === "OutForDelivery") {
      displayStatus = "Out for Delivery";
    } else if (groupStatus === "Shipped") {
      displayStatus = "Picked up";
    } else if (groupStatus === "ReadyForPickup") {
      displayStatus = "Ready for pickup";
    }
  }

  const isActionable = hasFulfillmentGroups
    ? assignedQcGroups.some((group: any) => isDeliveryQcStatusActionable(group.status))
    : isDeliveryQcStatusActionable(displayStatus);

  return {
    isAuthorized,
    hasQcItems,
    isEcommerceOnly,
    assignedQcItems,
    assignedQcSubtotal: Number(assignedQcSubtotal.toFixed(2)),
    assignedQcShippingFee: Number(assignedQcShippingFee.toFixed(2)),
    assignedQcTotal,
    assignedQcCodAmount: Number(assignedQcCodAmount.toFixed(2)),
    qcSellerIds,
    assignedQcGroups,
    assignedFulfillmentGroup: assignedQcGroups[0] || null,
    relevantSellerPickups,
    displayStatus,
    isActionable,
  };
}
