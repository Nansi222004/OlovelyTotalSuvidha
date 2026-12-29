/**
 * seller/returnController.ts
 *
 * Seller return management with:
 * - AUTHORIZATION: Seller can only view/act on returns for THEIR order items
 * - STATE MACHINE: Seller can approve/reject requests and perform QC only after physical receipt
 * - SETTLEMENT: Refund/replacement processing starts only after positive product verification
 */

import { Request, Response } from "express";
import { asyncHandler } from "../../../utils/asyncHandler";
import Return from "../../../models/Return";
import OrderItem from "../../../models/OrderItem";
import Order from "../../../models/Order";
import Product from "../../../models/Product";
import { applySellerItemChannelFilter } from "../../../utils/sellerChannelItemFilter";
import { resolveAuthorizedSellerChannel } from "../../../utils/sellerChannelHelper";
import {
  createApprovedReturnLogistics,
  processReturnQc,
  ReturnLogisticsError,
} from "../../../services/returnShippingService";


/**
 * Helper: verify the return's orderItem belongs to the authenticated seller.
 * Returns the orderItem if valid, throws a 403 error if not.
 */
async function assertReturnBelongsToSeller(
  returnId: string,
  sellerId: string
): Promise<any> {
  const returnReq = await Return.findById(returnId).populate("orderItem");
  if (!returnReq) {
    throw Object.assign(new Error("Return request not found"), { statusCode: 404 });
  }

  const orderItem = returnReq.orderItem as any;
  if (!orderItem || orderItem.seller?.toString() !== sellerId) {
    throw Object.assign(
      new Error("You are not authorized to manage this return. It does not belong to your store."),
      { statusCode: 403 }
    );
  }

  return { returnReq, orderItem };
}

/**
 * GET /returns
 * Seller's return requests — filtered to ONLY their own order items.
 */
export const getReturnRequests = asyncHandler(
  async (req: Request, res: Response) => {
    const sellerId = (req as any).user?.userId;
    const {
      status,
      requestType,
      channel,
      dateFrom,
      dateTo,
      search,
      sortBy = "createdAt",
      sortOrder = "desc",
      page = 1,
      limit = 10,
    } = req.query;

    const pageNum = Math.max(1, parseInt(String(page || "1"), 10) || 1);
    const limitNum = Math.min(1000, Math.max(1, parseInt(String(limit || "10"), 10) || 10));

    // Resolve channel filter safely if provided
    const itemFilter: any = { seller: sellerId };
    if (channel) {
      const resolution = await resolveAuthorizedSellerChannel(sellerId, String(channel));
      if (resolution.error) {
        return res.status(resolution.statusCode || 400).json({
          success: false,
          message: resolution.error,
        });
      }
      // Channel by the item's checkout snapshot, so returns for deleted/changed products stay visible
      await applySellerItemChannelFilter(itemFilter, sellerId, resolution.data?.activeChannel);
    }

    // Find this seller's OrderItem IDs
    const sellerOrderItems = await OrderItem.find(itemFilter).select("_id");
    const sellerOrderItemIds = sellerOrderItems.map((item) => item._id);

    const query: any = { orderItem: { $in: sellerOrderItemIds } };
    if (status && status !== "All Status") {
      query.status = status;
    }
    if (requestType && requestType !== "All Types") {
      query.requestType = requestType;
    }
    if (dateFrom || dateTo) {
      const createdFilter: Record<string, Date> = {};
      if (dateFrom) {
        const from = new Date(String(dateFrom));
        if (!isNaN(from.getTime())) createdFilter.$gte = from;
      }
      if (dateTo) {
        const to = new Date(String(dateTo));
        if (!isNaN(to.getTime())) {
          if (!/T\d{2}:/.test(String(dateTo))) {
            to.setHours(23, 59, 59, 999);
          }
          createdFilter.$lte = to;
        }
      }
      if (Object.keys(createdFilter).length > 0) {
        query.createdAt = createdFilter;
      }
    }

    if (search) {
      const escaped = String(search).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const [matchingOrders, matchingItems] = await Promise.all([
        Order.find({
          $or: [
            { orderNumber: { $regex: escaped, $options: "i" } },
            { customerName: { $regex: escaped, $options: "i" } },
          ],
        }).distinct("_id"),
        OrderItem.find({
          _id: { $in: sellerOrderItemIds },
          productName: { $regex: escaped, $options: "i" },
        }).distinct("_id"),
      ]);
      query.$or = [
        { order: { $in: matchingOrders } },
        { orderItem: { $in: matchingItems } },
        { reason: { $regex: escaped, $options: "i" } },
        { status: { $regex: escaped, $options: "i" } },
      ];
    }

    const sortDir = sortOrder === "asc" ? 1 : -1;
    const dbSortMap: Record<string, string> = {
      returnDate: "createdAt",
      date: "createdAt",
      status: "status",
      requestType: "requestType",
    };
    const popSortKeys = new Set(["orderItemId", "product", "variant", "price", "discPrice", "quantity", "total"]);
    const requestedSortKey = String(sortBy || "createdAt");
    const usePopulatedSort = popSortKeys.has(requestedSortKey);
    const sortField = dbSortMap[requestedSortKey] || "createdAt";

    let returnsQuery = Return.find(query)
      .populate({ path: "orderItem", select: "productName productImage quantity unitPrice total sku variation variantTitle" })
      .populate({ path: "order", select: "orderNumber customerName" })
      .populate("customer", "name email mobile")
      .sort({ [sortField]: sortDir });

    if (!usePopulatedSort) {
      returnsQuery = returnsQuery.skip((pageNum - 1) * limitNum).limit(limitNum);
    }

    const returns = await returnsQuery;
    const total = await Return.countDocuments(query);

    const formatReturnRow = (ret: any) => {
      const item = ret.orderItem as any;
      const order = ret.order as any;
      const price = Number(item?.unitPrice || 0);
      const lineQty = Number(item?.quantity || 0);
      const quantity = Number(ret.quantity || lineQty || 1);
      const totalAmount =
        item?.total != null && lineQty > 0
          ? Math.round((Number(item.total) / lineQty) * quantity * 100) / 100
          : Math.round(price * quantity * 100) / 100;

      return {
        id: ret._id,
        orderItemId: item?._id?.toString() || ret._id?.toString(),
        product: item?.productName || "Unknown Product",
        productName: item?.productName || "Unknown Product",
        variant: item?.variantTitle || item?.variation || item?.sku || "Standard",
        requestType: ret.requestType || "RETURN",
        price,
        discPrice: price,
        quantity,
        total: totalAmount,
        customerName: order?.customerName || (ret.customer as any)?.name || "Unknown Customer",
        orderId: order?.orderNumber || "Unknown Order",
        amount: totalAmount,
        status: ret.status,
        date: ret.createdAt,
        returnReason: ret.reason,
        rejectionReason: (ret as any).rejectionReason || (ret as any).qcReason,
        image: item?.productImage,
        lifecycleStage: (() => {
          const stages: Record<string, number> = {
            Pending: 1, Approved: 2, "Pickup Pending": 3,
            "Delivery Partner Assigned": 4, "Picked Up": 5, "In Transit": 6,
            "Handed To Seller": 7, Completed: 8, Rejected: 0,
          };
          return stages[ret.status] || 1;
        })(),
      };
    };

    let formattedReturns = returns.map(formatReturnRow);
    if (usePopulatedSort) {
      formattedReturns.sort((a: any, b: any) => {
        if (["price", "discPrice", "quantity", "total"].includes(requestedSortKey)) {
          return ((Number(a[requestedSortKey]) || 0) - (Number(b[requestedSortKey]) || 0)) * sortDir;
        }
        return String(a[requestedSortKey] || "").localeCompare(String(b[requestedSortKey] || "")) * sortDir;
      });
      const skip = (pageNum - 1) * limitNum;
      formattedReturns = formattedReturns.slice(skip, skip + limitNum);
    }

    return res.status(200).json({
      success: true,
      data: formattedReturns,
      pagination: { total, page: pageNum, pages: Math.max(1, Math.ceil(total / limitNum)) },
    });
  }
);

/**
 * GET /returns/:id
 * Return detail — seller must own the item.
 */
export const getReturnRequestById = asyncHandler(
  async (req: Request, res: Response) => {
    const { id } = req.params;
    const sellerId = (req as any).user?.userId;

    let returnReq: any;
    let orderItem: any;

    try {
      const result = await assertReturnBelongsToSeller(id, sellerId!);
      returnReq = result.returnReq;
      orderItem = result.orderItem;
    } catch (err: any) {
      return res.status(err.statusCode || 500).json({ success: false, message: err.message });
    }

    const order = returnReq.order as any;
    const fullReturn = await Return.findById(id)
      .populate({ path: "orderItem", select: "productName productImage quantity unitPrice total sku" })
      .populate({ path: "order", select: "orderNumber customerName deliveryAddress paymentMethod" })
      .populate("customer", "name email mobile")
      .populate("deliveryBoy", "name mobile");

    if (!fullReturn) {
      return res.status(404).json({ success: false, message: "Return request not found" });
    }

    const item = fullReturn.orderItem as any;
    const orderDoc = fullReturn.order as any;

    const { getReturnLifecycleSummary } = await import("../../../services/returnLifecycleService");
    const lifecycle = getReturnLifecycleSummary(fullReturn.status as any);

    const formattedDetail = {
      id: fullReturn._id,
      orderId: orderDoc?.orderNumber,
      orderItemId: item?._id?.toString() || fullReturn._id?.toString(),
      productName: item?.productName || "Unknown Product",
      variantTitle: (item as any)?.variantTitle || (item as any)?.variation || item?.sku || "Standard",
      price: item?.unitPrice || 0,
      discPrice: item?.unitPrice || 0,
      quantity: fullReturn.quantity,
      status: fullReturn.status,
      requestType: fullReturn.requestType || "RETURN",
      returnDate: fullReturn.createdAt,
      lifecycle,
      customerName: orderDoc?.customerName || (fullReturn.customer as any)?.name || "Unknown Customer",
      customerEmail: (fullReturn.customer as any)?.email || "",
      customerPhone: (fullReturn.customer as any)?.mobile || "",
      customerAddress: orderDoc?.deliveryAddress
        ? `${orderDoc.deliveryAddress.address}, ${orderDoc.deliveryAddress.city}, ${orderDoc.deliveryAddress.pincode}`
        : "N/A",
      shippingAddress: orderDoc?.deliveryAddress
        ? `${orderDoc.deliveryAddress.address}, ${orderDoc.deliveryAddress.city}, ${orderDoc.deliveryAddress.pincode}`
        : "N/A",
      paymentMethod: orderDoc?.paymentMethod,
      deliveryBoy: fullReturn.deliveryBoy
        ? {
            _id: (fullReturn.deliveryBoy as any)?._id,
            name: (fullReturn.deliveryBoy as any)?.name,
            phone: (fullReturn.deliveryBoy as any)?.mobile,
          }
        : null,
      deliveryPartner: fullReturn.deliveryBoy
        ? {
            name: (fullReturn.deliveryBoy as any)?.name,
            mobile: (fullReturn.deliveryBoy as any)?.mobile,
          }
        : null,
      items: [
        {
          id: item?._id,
          name: item?.productName,
          sku: item?.sku || "N/A",
          price: item?.unitPrice || 0,
          quantity: fullReturn.quantity,
          total: item?.total
            ? Number(((item.total / Math.max(1, Number(item.quantity) || 1)) * fullReturn.quantity).toFixed(2))
            : (item?.unitPrice || 0) * fullReturn.quantity,
          image: item?.productImage,
        },
      ],
      subtotal: item?.total
        ? Number(((item.total / Math.max(1, Number(item.quantity) || 1)) * fullReturn.quantity).toFixed(2))
        : (item?.unitPrice || 0) * fullReturn.quantity,
      total: item?.total
        ? Number(((item.total / Math.max(1, Number(item.quantity) || 1)) * fullReturn.quantity).toFixed(2))
        : (item?.unitPrice || 0) * fullReturn.quantity,
      reason: fullReturn.reason,
      reasonDescription: fullReturn.description,
      rejectionReason: (fullReturn as any).rejectionReason || (fullReturn as any).qcReason,
      // Lifecycle timestamps
      approvedAt: fullReturn.approvedAt,
      pickedUpAt: fullReturn.pickedUpAt,
      inTransitAt: fullReturn.inTransitAt,
      handedToSellerAt: fullReturn.handedToSellerAt,
      completedAt: fullReturn.completedAt,
    };

    return res.status(200).json({ success: true, data: formattedDetail });
  }
);

/**
 * PATCH /returns/:id/status
 * Seller can ONLY approve or reject a Pending return/exchange.
 * Transitions enforced: Pending → Approved | Rejected
 * On Approved: status atomically becomes "Pickup Pending" (admin then assigns DP).
 *
 * NO financial settlement is triggered here.
 */
export const updateReturnStatus = asyncHandler(
  async (req: Request, res: Response) => {
    const { id } = req.params;
    const { status } = req.body;
    const sellerId = (req as any).user?.userId;

    // Seller can only set these statuses
    const sellerAllowedStatuses = ["Approved", "Rejected"];
    if (!sellerAllowedStatuses.includes(status)) {
      return res.status(400).json({
        success: false,
        message: `Sellers can only set return/exchange status to: ${sellerAllowedStatuses.join(", ")}`,
      });
    }

    // Authorization: verify return belongs to this seller
    let returnReq: any;
    try {
      const result = await assertReturnBelongsToSeller(id, sellerId!);
      returnReq = result.returnReq;
    } catch (err: any) {
      return res.status(err.statusCode || 500).json({ success: false, message: err.message });
    }

    // State machine: seller can only act from "Pending"
    if (!(status === "Approved" && ["Approved", "Reverse Shipment Created", "Pickup Pending"].includes(returnReq.status))) {
      try {
        const { validateSellerReturnTransition } = await import("../../../services/returnLifecycleService");
        validateSellerReturnTransition(returnReq.status as any, status as any);
      } catch (err: any) {
        return res.status(400).json({ success: false, message: err.message });
      }
    }

    const updateData: any = {
      processedBy: sellerId,
      processedAt: new Date(),
    };

    if (status === "Approved") {
      // Atomic: Pending → Approved → Pickup Pending (never leaves a return stuck at Approved)
      updateData.status = "Pickup Pending";
      updateData.approvedAt = new Date();
    } else {
      updateData.status = "Rejected";
      const rejectionReason = req.body.reason || req.body.rejectionReason;
      if (!rejectionReason || typeof rejectionReason !== 'string' || !rejectionReason.trim()) {
        return res.status(400).json({
          success: false,
          message: "A reason is required when rejecting a request.",
        });
      }
      updateData.rejectionReason = rejectionReason.trim();
    }

    let updatedReturn: any;
    if (status === "Approved") {
      try {
        updatedReturn = await createApprovedReturnLogistics(id, undefined, sellerId);
      } catch (error) {
        if (error instanceof ReturnLogisticsError) {
          return res.status(error.statusCode).json({ success: false, code: error.apiCode, message: error.message });
        }
        throw error;
      }
    } else {
      updatedReturn = await Return.findByIdAndUpdate(id, updateData, { new: true });
    }
    const reqType = returnReq.requestType || "RETURN";

    // Send customer notification via notificationService
    try {
      const { sendReturnStatusNotificationToCustomer } = await import("../../../services/notificationService");
      const order = await Order.findById(returnReq.order);
      const item = await OrderItem.findById(returnReq.orderItem);
      const productName = item?.productName || "Product";
      const orderNum = order?.orderNumber || "Order";
      const io = req.app.get("io");

      await sendReturnStatusNotificationToCustomer(
        returnReq.customer.toString(),
        orderNum,
        productName,
        status,
        updateData.rejectionReason,
        returnReq.order.toString(),
        io,
        reqType,
        returnReq._id.toString()
      );
    } catch (notifErr) {
      console.error("Error sending customer status notification:", notifErr);
    }

    // NO financial settlement here — ONLY triggered after seller confirms physical receipt.

    return res.status(200).json({
      success: true,
      message:
        status === "Approved"
          ? `${reqType === "EXCHANGE" ? "Exchange" : "Return"} approved. Reverse pickup processing has started.`
          : `${reqType === "EXCHANGE" ? "Exchange" : "Return"} rejected successfully.`,
      data: updatedReturn,
    });
  }
);


/**
 * POST /returns/:id/confirm-receipt
 *
 * Seller confirms receipt and approves product verification/QC.
 * This triggers the next eligible financial or replacement stage:
 *   - For RETURN: Customer receives refund, Seller earning reversed
 *   - For EXCHANGE: Zero refund; replacement dispatch starts only after QC approval
 *
 * RETURN: "Handed To Seller" → settlement → "Completed"
 * EXCHANGE: "Handed To Seller" → replacement shipment creation
 */
export const confirmSellerReceipt = asyncHandler(
  async (req: Request, res: Response) => {
    const { id } = req.params;
    const sellerId = (req as any).user?.userId;

    // Authorization
    let returnReq: any;
    try {
      const result = await assertReturnBelongsToSeller(id, sellerId!);
      returnReq = result.returnReq;
    } catch (err: any) {
      return res.status(err.statusCode || 500).json({ success: false, message: err.message });
    }

    // Idempotency: if already Completed with settlement done, return success
    if (
      returnReq.status === "Completed" &&
      returnReq.financialSettlementStatus === "Completed"
    ) {
      return res.status(200).json({
        success: true,
        message: `${returnReq.requestType === "EXCHANGE" ? "Exchange" : "Return"} is already completed and settled (idempotent).`,
        data: returnReq,
      });
    }

    // State machine check: must be in "Handed To Seller"
    if (!["Handed To Seller", "QC Pending", "Replacement Ready", "Forward Shipment Created", "Replacement Shipped"].includes(returnReq.status)) {
      return res.status(400).json({
        success: false,
        message: `Cannot confirm receipt — request is in "${returnReq.status}" status. Delivery partner must first hand the item to you.`,
      });
    }

    // Receipt confirmation is also the seller's positive product-verification/QC decision.
    // Refund/replacement is never released before this point.
    let finalReturn: any;
    try {
      finalReturn = await processReturnQc(id, true, sellerId);
    } catch (error: any) {
      if (error instanceof ReturnLogisticsError) {
        return res.status(error.statusCode).json({ success: false, code: error.apiCode, message: error.message });
      }
      throw error;
    }

    const reqType = returnReq.requestType || "RETURN";

    // Notify with the actual state. An exchange is not completed until the
    // independently tracked replacement shipment is delivered.
    try {
      const { sendReturnStatusNotificationToCustomer } = await import("../../../services/notificationService");
      const order = await Order.findById(returnReq.order);
      const item = await OrderItem.findById(returnReq.orderItem);
      const productName = item?.productName || "Product";
      const orderNum = order?.orderNumber || "Order";
      const io = req.app.get("io");

      await sendReturnStatusNotificationToCustomer(
        returnReq.customer.toString(),
        orderNum,
        productName,
        finalReturn.status,
        undefined,
        returnReq.order.toString(),
        io,
        reqType,
        returnReq._id.toString()
      );
    } catch (notifErr) {
      console.error("Error sending customer completion notification:", notifErr);
    }

    return res.status(200).json({
      success: true,
      message:
        reqType === "EXCHANGE"
          ? "Product verification approved. The replacement is now in its fulfillment stage."
          : "Product verification approved. Return settlement completed.",
      data: {
        return: finalReturn,
      },
    });

  }
);

/** Seller rejects the received product during QC; no refund or replacement is released. */
export const rejectSellerReturnQc = asyncHandler(async (req: Request, res: Response) => {
  const { id } = req.params;
  const sellerId = (req as any).user?.userId;
  const rawReason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
  if (!rawReason) {
    return res.status(400).json({
      success: false,
      message: "A reason is required when rejecting product verification (QC).",
    });
  }
  try {
    await assertReturnBelongsToSeller(id, sellerId!);
    const updated = await processReturnQc(id, false, sellerId);
    updated.qcReason = rawReason;
    await updated.save();
    return res.status(200).json({ success: true, message: "Product verification rejected. No refund or replacement was released.", data: updated });
  } catch (error: any) {
    if (error instanceof ReturnLogisticsError) {
      return res.status(error.statusCode).json({ success: false, code: error.apiCode, message: error.message });
    }
    throw error;
  }
});
