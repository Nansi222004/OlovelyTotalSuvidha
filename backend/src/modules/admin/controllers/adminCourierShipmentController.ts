import { Request, Response } from "express";
import { asyncHandler } from "../../../utils/asyncHandler";
import Order from "../../../models/Order";
import OrderItem from "../../../models/OrderItem";
import Seller from "../../../models/Seller";
import { getShippingProvider } from "../../../services/shipping/shippingService";
import { shiprocketHttpClient } from "../../../services/shipping/shiprocketHttpClient";

/**
 * Admin view of every courier (Shiprocket) booking, one row per courier fulfillment group.
 *
 * Stage is derived from the SHIPMENT, not the order, so an order that was cancelled in the app
 * while its Shiprocket shipment is still live shows up under "Awaiting pickup" with a warning —
 * exactly the case that makes a courier turn up for a cancelled order.
 */
export type CourierShipmentStage =
  | "awaiting_pickup"
  | "in_transit"
  | "not_booked"
  | "delivered"
  | "rto"
  | "cancelled"
  | "test";

const STAGES: CourierShipmentStage[] = [
  "awaiting_pickup",
  "in_transit",
  "not_booked",
  "delivered",
  "rto",
  "cancelled",
  "test",
];

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const getCourierShipments = asyncHandler(async (req: Request, res: Response) => {
  const stage = String(req.query.stage || "awaiting_pickup");
  const page = Math.max(1, parseInt(String(req.query.page || "1"), 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(String(req.query.limit || "20"), 10) || 20));
  const search = String(req.query.search || "").trim();

  const pipeline: any[] = [
    {
      $match: {
        fulfillmentGroups: {
          $elemMatch: {
            fulfillmentType: { $in: ["COURIER_SHIPPING", "THIRD_PARTY_API"] },
            $or: [
              { "thirdPartyOrderDetails.externalOrderId": { $nin: [null, ""] } },
              { "shippingDetails.awbNumber": { $nin: [null, ""] } },
              { "thirdPartyOrderDetails.idempotencyKey": { $nin: [null, ""] } },
            ],
          },
        },
      },
    },
    { $unwind: "$fulfillmentGroups" },
    {
      $match: {
        "fulfillmentGroups.fulfillmentType": { $in: ["COURIER_SHIPPING", "THIRD_PARTY_API"] },
        $or: [
          { "fulfillmentGroups.thirdPartyOrderDetails.externalOrderId": { $nin: [null, ""] } },
          { "fulfillmentGroups.shippingDetails.awbNumber": { $nin: [null, ""] } },
          { "fulfillmentGroups.thirdPartyOrderDetails.idempotencyKey": { $nin: [null, ""] } },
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
        total: 1,
        customerName: 1,
        customerPhone: 1,
        createdAt: 1,
        groupId: "$fulfillmentGroups.groupId",
        groupStatus: "$fulfillmentGroups.status",
        seller: "$fulfillmentGroups.seller",
        groupTotal: "$fulfillmentGroups.subtotal",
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
        // Bookings made with the built-in mock provider (test mode): no real courier exists.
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
        // Order is closed in the app but the courier booking is still live at Shiprocket.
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
        // The app asked Shiprocket to cancel this booking (seller reject / all sellers rejected /
        // order cancel) and Shiprocket refused or errored; the booking is still live.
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
        // Mock/test bookings never reach a real courier, so they never need a Shiprocket cancel.
        orderClosedButShipmentLive: { $and: [{ $not: ["$isTest"] }, "$orderClosedButShipmentLive"] },
        courierCancelFailed: { $and: [{ $not: ["$isTest"] }, "$courierCancelFailed"] },
        // Why a group has no courier booking yet. The booking is only attempted when the seller
        // accepts the order, and only once it is paid (Online) or COD.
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
    const rx = new RegExp(escapeRegex(search), "i");
    pipeline.push({
      $match: { $or: [{ orderNumber: rx }, { awbNumber: rx }, { externalOrderId: rx }, { customerName: rx }] },
    });
  }

  const listMatch = stage === "all" || !STAGES.includes(stage as CourierShipmentStage) ? {} : { stage };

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

  const pageRows: any[] = result?.rows || [];
  const sellerIds = [...new Set(pageRows.map((r) => r.seller && String(r.seller)).filter(Boolean))];
  const sellers: any[] = sellerIds.length
    ? await Seller.find({ _id: { $in: sellerIds } })
        .select(
          "storeName sellerName isPlatform shippingConfig.pickupCity shippingConfig.pickupPincode shippingConfig.shiprocketPickupLocationName"
        )
        .lean()
    : [];
  const sellerById = new Map(sellers.map((s) => [String(s._id), s]));

  const rows = pageRows.map((r: any) => {
    const s = r.seller ? sellerById.get(String(r.seller)) : undefined;
    return {
      ...r,
      seller: s
        ? {
            _id: s._id,
            storeName: s.storeName || s.sellerName,
            isPlatform: !!s.isPlatform,
            pickupCity: s.shippingConfig?.pickupCity,
            pickupPincode: s.shippingConfig?.pickupPincode,
            pickupLocationName: s.shippingConfig?.shiprocketPickupLocationName,
          }
        : null,
    };
  });

  return res.status(200).json({
    success: true,
    data: {
      rows,
      counts,
      warnings: result?.warnings?.[0]?.count || 0,
      pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) },
    },
  });
});

/**
 * Cancel a stuck courier booking at Shiprocket (or sync if Shiprocket already shows CANCELED)
 * and update the fulfillment group status in MongoDB so the warning clears.
 */
export const cancelOrSyncCourierShipment = asyncHandler(async (req: Request, res: Response) => {
  const { orderId, groupId } = req.params;

  const order: any = await Order.findById(orderId);
  if (!order) {
    return res.status(404).json({ success: false, message: "Order not found" });
  }

  const group: any = (order.fulfillmentGroups || []).find((g: any) => String(g.groupId) === String(groupId));
  if (!group) {
    return res.status(404).json({ success: false, message: `Fulfillment group '${groupId}' not found` });
  }
  if (group.fulfillmentType !== "COURIER_SHIPPING" && group.fulfillmentType !== "THIRD_PARTY_API") {
    return res.status(400).json({ success: false, message: "Not a courier fulfillment group" });
  }

  const isClosedOrder = ["Cancelled", "Rejected", "Returned"].includes(String(order.status));
  const hasFailedCancelMarker = Boolean(group.thirdPartyOrderDetails?.cancelRequestFailedAt);
  const groupItems = await OrderItem.find({ _id: { $in: group.items || [] } }).select("status").lean();
  const allGroupItemsCancelled = groupItems.length > 0 && groupItems.every((i: any) => i.status === "Cancelled");

  if (!isClosedOrder && group.status !== "Cancelled" && !hasFailedCancelMarker && !allGroupItemsCancelled) {
    return res.status(400).json({
      success: false,
      message: "Order is still active. Cancel or reject the order first before cancelling its courier shipment.",
    });
  }

  const markGroupCancelled = async () => {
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

  const externalOrderId = String(group.thirdPartyOrderDetails?.externalOrderId || "").trim();
  const providerId = group.thirdPartyOrderDetails?.providerId;
  if (!externalOrderId || providerId === "mock_provider") {
    await markGroupCancelled();
    return res.status(200).json({
      success: true,
      message: "Courier group marked as Cancelled locally.",
    });
  }

  // Check Shiprocket live status first so manually-cancelled Shiprocket orders sync cleanly.
  if ((!providerId || providerId === "shiprocket") && shiprocketHttpClient.hasCredentials()) {
    try {
      const srRes: any = await shiprocketHttpClient.request({
        method: "GET",
        url: `/v1/external/orders/show/${externalOrderId}`,
      });
      const srOrder = srRes?.data || srRes;
      const srStatus = String(srOrder?.status || "").trim().toUpperCase();
      if (srStatus === "CANCELED" || srStatus === "CANCELLED") {
        await markGroupCancelled();
        return res.status(200).json({
          success: true,
          message: `Synced: Shiprocket order #${externalOrderId} was already cancelled.`,
        });
      }
      if (srStatus === "DELIVERED" || srStatus === "RTO DELIVERED") {
        await Order.updateOne(
          { _id: order._id, "fulfillmentGroups.groupId": group.groupId },
          {
            $set: {
              "fulfillmentGroups.$.thirdPartyOrderDetails.status": srStatus === "DELIVERED" ? "Delivered" : "Returned",
            },
          }
        );
        return res.status(400).json({
          success: false,
          message: `Cannot cancel: Shiprocket reports order #${externalOrderId} is already ${srStatus}.`,
        });
      }
    } catch (lookupErr: any) {
      console.warn(`[CourierShipments] Live Shiprocket lookup failed for #${externalOrderId}:`, lookupErr?.message);
    }
  }

  const provider = getShippingProvider(providerId);
  const cancelRes = await provider.cancelShipment(externalOrderId, `Order ${order.status} in app (Admin Courier Shipments)`);
  if (cancelRes.success) {
    await markGroupCancelled();
    return res.status(200).json({
      success: true,
      message: `Shiprocket order #${externalOrderId} cancelled and synced.`,
    });
  }

  await Order.updateOne(
    { _id: order._id, "fulfillmentGroups.groupId": group.groupId },
    {
      $set: {
        "fulfillmentGroups.$.thirdPartyOrderDetails.cancelRequestFailedAt": new Date(),
        "fulfillmentGroups.$.thirdPartyOrderDetails.cancelRequestError": String(cancelRes.message || "Carrier cancellation failed").slice(0, 500),
      },
    }
  ).catch(() => undefined);

  return res.status(400).json({
    success: false,
    message: cancelRes.message || "Failed to cancel shipment in Shiprocket",
  });
});
