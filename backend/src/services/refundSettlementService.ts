import mongoose from "mongoose";
import Order from "../models/Order";
import OrderItem from "../models/OrderItem";
import Payment from "../models/Payment";
import Commission from "../models/Commission";
import Return from "../models/Return";
import Customer from "../models/Customer";
import Refund from "../models/Refund";
import { processRefund } from "./paymentService";
import { debitWallet, creditWallet } from "./walletManagementService";
import { itemIncludedGst, itemSellerCommission } from "./financeMath";
import {
  orderHasPromotions,
  orderHasSellerFundedPromotions,
  promotionAwareRefundForOrder,
  reconcileSellerFundedCommissions,
  unitsGoneBefore,
} from "./promotionSettlementService";

const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;

export interface IItemRefundCalculation {
  returnedItemTotal: number;
  returnedCommissionRate: number;
  returnedCommissionAmount: number;
  sellerNetReversal: number;
  customerRefundAmount: number;
  allocatedCouponDiscount?: number;
}

/**
  * Calculate exact refund and reversal breakdown for a returned item/quantity.
  * Handles partial quantity returns and coupon discount allocations.
  * Ensures customer never receives a refund higher than actual paid amount for the item.
  */
export const calculateItemRefundAmount = (
  orderItem: any,
  quantityToReturn: number,
  orderSubtotal: number = 0,
  orderDiscount: number = 0
): IItemRefundCalculation => {
  const returnQty = Math.min(quantityToReturn, orderItem.quantity);
  const proportion = returnQty / orderItem.quantity;
  const returnedItemTotal = Math.round(orderItem.total * proportion * 100) / 100;

  // BUG FIX: Use ?? (nullish coalescing) not || (logical or).
  // With ||, commissionRate=0 would fall back to 10, charging sellers a 10% fee when they have 0% commission.
  const returnedCommissionRate = orderItem.commissionRate ?? 10;
  // B-3: commission on the ex-GST value of the returned share (same helper as commission creation)
  const returnedTax = itemIncludedGst(orderItem) * proportion;
  const returnedCommissionAmount = itemSellerCommission({ total: returnedItemTotal, taxAmount: returnedTax, taxRate: orderItem.taxRate }, returnedCommissionRate);
  const sellerNetReversal = Math.round((returnedItemTotal - returnedCommissionAmount) * 100) / 100;

  // Coupon-Aware Customer Refund Calculation:
  // Allocate order-level coupon discount proportionally to the returned item/quantity value.
  let allocatedCouponDiscount = 0;
  if (orderDiscount > 0 && orderSubtotal > 0) {
    const itemProportion = returnedItemTotal / orderSubtotal;
    allocatedCouponDiscount = Math.round(orderDiscount * itemProportion * 100) / 100;
    // Cap allocated coupon discount to never exceed total order discount or returned item total
    allocatedCouponDiscount = Math.min(allocatedCouponDiscount, orderDiscount);
    allocatedCouponDiscount = Math.min(allocatedCouponDiscount, returnedItemTotal);
  }

  const customerRefundAmount = Math.max(0, Math.round((returnedItemTotal - allocatedCouponDiscount) * 100) / 100);

  if (orderDiscount > 0) {
    console.log(`[COUPON REFUND CALCULATION]
Order ID: ${orderItem.order || "N/A"}
Order Subtotal: ₹${orderSubtotal}
Order Discount: ₹${orderDiscount}
Returned Item Value: ₹${returnedItemTotal}
Allocated Coupon Discount: ₹${allocatedCouponDiscount}
Customer Refund Amount: ₹${customerRefundAmount}`);
  }

  return {
    returnedItemTotal,
    returnedCommissionRate,
    returnedCommissionAmount,
    sellerNetReversal,
    customerRefundAmount,
    allocatedCouponDiscount,
  };
};

/**
  * 1. PRE-FULFILLMENT ORDER CANCELLATION REFUND (100% Full Customer Refund)
  * Idempotently refunds 100% of all amounts actually paid by customer (Wallet + Razorpay).
  * Delivery fee and platform fee are 100% refunded because order was cancelled before fulfillment.
  */
export const handleOnlineOrderCancellation = async (
  orderId: string,
  cancellationReason?: string
): Promise<{ success: boolean; message: string; data?: any }> => {
  const maxRetries = 5;
  let attempt = 0;

  while (attempt < maxRetries) {
    attempt++;
    let session: mongoose.ClientSession | null = null;
    try {
      session = await mongoose.startSession();
      session.startTransaction();
    } catch (txErr) {
      session = null;
    }

    try {
      const order = session ? await Order.findById(orderId).session(session) : await Order.findById(orderId);
      if (!order) {
        throw new Error("Order not found");
      }

      // Enforce cancellation timing: Delivered orders CANNOT be cancelled
      if (order.status === "Delivered") {
        throw new Error("Delivered orders cannot be cancelled via cancellation flow. Please use the Customer Return process.");
      }

      if (order.paymentStatus === "Refunded") {
        if (session) await session.commitTransaction();
        return { success: true, message: "Order is already marked Refunded (Idempotent)." };
      }

      let walletRefundExecuted = false;
      let onlineRefundExecuted = false;

      // Refunds already made for part of this order (step 2: partial cancellation) must not be
      // paid again. Without earlier partial refunds both values are 0 and nothing changes.
      const priorRefundDocs = session
        ? await Refund.find({ order: order._id, status: "Completed" }).session(session)
        : await Refund.find({ order: order._id, status: "Completed" });
      const priorRefundTotal = round2(priorRefundDocs.reduce((s, r: any) => s + (r.amount || 0), 0));
      const priorPayment: any = priorRefundTotal > 0
        ? await Payment.findOne({ $or: [{ order: order._id }, ...(order.paymentId ? [{ razorpayPaymentId: order.paymentId }] : [])] }).session(session || null)
        : null;
      const priorOnlineRefunded = round2(priorPayment?.refundAmount || 0);
      const priorWalletRefunded = Math.max(0, round2(priorRefundTotal - priorOnlineRefunded));
      const walletToRefund = Math.max(0, round2((order.walletAmountUsed || 0) - priorWalletRefunded));

      // 1. REFUND WALLET PORTION (wallet amount actually used, minus earlier partial refunds)
      if (walletToRefund > 0 && order.customer) {
        const walletRes = await creditWallet(
          order.customer.toString(),
          "CUSTOMER",
          walletToRefund,
          `Order cancellation refund for #${order.orderNumber}`,
          order._id.toString(),
          undefined,
          session || undefined,
          `CANCEL_REFUND_WALLET_${order._id.toString()}`,
          "ORDER_CANCELLATION_REFUND"
        );
        if (!walletRes.success) {
          throw new Error(`Failed to refund wallet portion: ${walletRes.message}`);
        }
        walletRefundExecuted = true;
      }

      // 2. REFUND RAZORPAY ONLINE PORTION: only money actually CAPTURED (R-09). Unpaid online
      // orders carried the intended amount in onlineAmountPaid, so cancelling one used to "refund"
      // money that was never received and email the customer about it.
      const onlineCaptured = order.paymentStatus === "Paid" || Boolean(order.qcDoorstepOnlinePaid);
      const onlineAmountToRefund = onlineCaptured
        ? Math.max(0, round2(
            (order.onlineAmountPaid || (order.paymentMethod === "Online" ? Math.max(0, order.total - (order.walletAmountUsed || 0)) : 0))
            - priorOnlineRefunded,
          ))
        : 0;
      let refundResultData: any = null;

      if (onlineAmountToRefund > 0) {
        const queryOrs: any[] = [{ order: order._id }];
        if (order.paymentId) queryOrs.push({ razorpayPaymentId: order.paymentId });

        let payment = session 
          ? await Payment.findOne({ $or: queryOrs }).session(session)
          : await Payment.findOne({ $or: queryOrs });

        if (payment && payment.status !== "Refunded") {
          // processRefund records the cumulative refund on the Payment itself (R-06 idempotent)
          const refundResult = await processRefund(
            payment._id.toString(),
            onlineAmountToRefund,
            cancellationReason || "Order cancelled before delivery",
            session || undefined,
            `CANCEL_${order._id.toString()}`
          );

          if (!refundResult.success) {
            throw new Error(refundResult.message || "Failed to process Razorpay online refund");
          }
          refundResultData = refundResult.data;
          onlineRefundExecuted = true;
        } else if (!payment && order.paymentId) {
          console.warn(`⚠️ Payment document missing for order ${order.orderNumber}, but paymentId ${order.paymentId} exists. Creating payment doc to process refund.`);
          const newPay = new Payment({
            order: order._id,
            customer: order.customer,
            paymentMethod: "Online",
            paymentGateway: "Razorpay",
            razorpayPaymentId: order.paymentId,
            amount: onlineAmountToRefund,
            currency: "INR",
            status: "Completed",
            paidAt: new Date(),
          });
          if (session) await newPay.save({ session }); else await newPay.save();

          const refundResult = await processRefund(
            newPay._id.toString(),
            onlineAmountToRefund,
            cancellationReason || "Order cancelled before delivery",
            session || undefined,
            `CANCEL_${order._id.toString()}`
          );
          if (!refundResult.success) {
            throw new Error(refundResult.message || "Failed to process Razorpay online refund");
          }
          refundResultData = refundResult.data;
          onlineRefundExecuted = true;
        }
      }

      // 3. RESTORE INVENTORY STOCK — use mutateStock for atomicity and variation isolation
      if (Array.isArray(order.items) && order.items.length > 0) {
        const { mutateStock } = await import('./inventoryService');
        for (const itemRef of order.items) {
          const orderItem = await OrderItem.findById(itemRef).session(session);
          if (orderItem && orderItem.status !== "Cancelled") {
            // Resolve variationId — prefer ObjectId field, fall back to string match
            let resolvedVariationId: string | null = null;
            if ((orderItem as any).variationId) {
              resolvedVariationId = (orderItem as any).variationId.toString();
            } else if (orderItem.variation && orderItem.product) {
              const Product = (await import("../models/Product")).default;
              const prodForLookup = await Product.findById(orderItem.product).select('variations').lean();
              if (prodForLookup?.variations?.length) {
                const matchedVar: any = (prodForLookup.variations as any[]).find((v: any) =>
                  v.value === orderItem.variation || v.title === orderItem.variation || v.pack === orderItem.variation
                );
                if (matchedVar?._id) resolvedVariationId = matchedVar._id.toString();
              }
            }

            try {
              await mutateStock({
                productId: orderItem.product.toString(),
                variationId: resolvedVariationId,
                quantity: +orderItem.quantity,   // positive = restore
                type: 'RETURN',
                referenceType: 'RETURN',
                referenceId: order._id.toString(),
                orderItemId: orderItem._id.toString(),
                performedByRole: 'SYSTEM',
                note: 'Return/refund stock restore',
              });
            } catch (stockErr: any) {
              console.warn(`[RefundService] Stock restore failed for product ${orderItem.product}:`, stockErr.message);
            }

            orderItem.status = "Cancelled";
            await orderItem.save({ session });
          }
        }
      }

      // 4. CLEANUP DELIVERY ASSIGNMENT
      if (order.deliveryBoy) {
        const DeliveryAssignment = (await import("../models/DeliveryAssignment")).default;
        await DeliveryAssignment.findOneAndUpdate(
          { order: order._id },
          { status: "Cancelled", failedAt: new Date(), failureReason: cancellationReason || "Order cancelled" },
          { session }
        );
        order.deliveryBoyStatus = "Failed";
      }

      const prevStatus = order.status;
      const prevPayStatus = order.paymentStatus;

      // Mark Refunded ONLY when money was actually returned (R-09). An unpaid online order or a
      // COD order keeps its payment status; it is never reported as refunded.
      const somethingRefunded = walletRefundExecuted || onlineRefundExecuted;
      if (somethingRefunded) order.paymentStatus = "Refunded";
      order.status = "Cancelled";

      console.log(`\n[REFUND ORDER UPDATE]\nOrder ID: ${order._id}\nPrevious status: ${prevStatus}\nNew status: Cancelled\nPrevious paymentStatus: ${prevPayStatus}\nNew paymentStatus: ${order.paymentStatus}`);

      if (session) {
        await order.save({ session });
        await Commission.updateMany(
          { order: order._id, status: { $in: ["Pending", "OnHold"] } },
          { $set: { status: "Cancelled" } },
          { session }
        );
        await session.commitTransaction();
      } else {
        await order.save();
        await Commission.updateMany(
          { order: order._id, status: { $in: ["Pending", "OnHold"] } },
          { $set: { status: "Cancelled" } }
        );
      }

      // Release first-order free shipping claim so customer retains future eligibility
      if (order.firstOrderFreeShippingApplied) {
        try {
          const { releaseFirstOrderFreeShippingClaim } = await import("./shipping/shippingPromotionService");
          const custId = (order.customer as any)?._id || order.customer;
          await releaseFirstOrderFreeShippingClaim(custId);
        } catch (relErr) {
          console.error("Error releasing first order free shipping claim in refundSettlementService:", relErr);
        }
      }
      {
        const { releasePromotionUsageSafely } = await import("./promotionService");
        await releasePromotionUsageSafely(order, "refund settlement full cancel");
      }

      // Immediately re-fetch from MongoDB to verify DB persistence
      const verifyOrder = await Order.findById(order._id).lean();
      console.log(`\n[REFUND ORDER DB VERIFY]\nOrder ID: ${verifyOrder?._id}\nstatus: ${verifyOrder?.status}\npaymentStatus: ${verifyOrder?.paymentStatus}\npaymentId: ${verifyOrder?.paymentId}`);

      const totalRefunded = walletToRefund + (onlineAmountToRefund || 0);
      if (totalRefunded > 0) {
        import("./orderEmailService").then(({ sendCustomerRefundEmail }) => {
          sendCustomerRefundEmail(order._id.toString(), {
            amount: totalRefunded,
            reason: cancellationReason || "Order cancellation refund",
            method: (walletToRefund && onlineAmountToRefund) ? "Wallet & Online Payment" : (walletToRefund ? "Olovely Wallet" : "Original Payment Method"),
            status: "Completed",
          }).catch((err) => console.error("[OrderEmailService] Cancellation refund email error:", err));
        }).catch(() => undefined);
      }

      return {
        success: true,
        message: "Order cancellation refund executed successfully (100% actual customer payment returned)",
        data: {
          orderId: order._id,
          walletRefunded: walletToRefund,
          onlineRefunded: onlineAmountToRefund,
          onlineResult: refundResultData,
        },
      };
    } catch (error: any) {
      if (session) await session.abortTransaction();
      const isWriteConflict =
        error?.message?.includes('Write conflict') ||
        error?.message?.includes('WriteConflict') ||
        error?.code === 112 ||
        error?.codeName === 'WriteConflict' ||
        (typeof error?.hasErrorLabel === 'function' && error.hasErrorLabel('TransientTransactionError'));

      if (isWriteConflict && attempt < maxRetries) {
        await new Promise(r => setTimeout(r, 150 * attempt));
        continue;
      }

      console.error("Error in handleOnlineOrderCancellation:", error);
      return {
        success: false,
        message: error.message || "Failed to handle order cancellation refund",
      };
    } finally {
      if (session) session.endSession();
    }
  }

  return { success: false, message: "Failed to process cancellation refund due to transaction write conflicts" };
};

/**
   * 2. CUSTOMER RETURN FINANCIAL SETTLEMENT & REFUND (Post-delivery)
   * Reverses seller earnings, cancels item commissions, and refunds the customer.
   * Product Price Only is refundable (delivery and platform fees are non-refundable).
   * Uses deterministic refund allocation: consumes wallet-funded portion first, then Razorpay.
   */
export const executeReturnRefundAndReversal = async (
  returnId: string,
  processedByUserId?: string
): Promise<{ success: boolean; message: string; data?: any }> => {
  const maxRetries = 5;
  let attempt = 0;

  while (attempt < maxRetries) {
    attempt++;
    const session = await mongoose.startSession();
    session.startTransaction();

    try {
      const returnReq = await Return.findById(returnId).session(session);
      if (!returnReq) {
        throw new Error("Return request not found");
      }

      // Idempotency Protection: If financial settlement was already completed, skip
      if (returnReq.financialSettlementStatus === "Completed") {
        await session.commitTransaction();
        return {
          success: true,
          message: "Return financial settlement already completed (Idempotent).",
          data: returnReq,
        };
      }

      const order = await Order.findById(returnReq.order).session(session);
      if (!order) {
        throw new Error("Associated order not found");
      }

      const orderItem = await OrderItem.findById(returnReq.orderItem).session(session);
      if (!orderItem) {
        throw new Error("Associated order item not found");
      }

      // Calculate exact refund & reversal values (Product Price Only & Coupon-Aware)
      const breakdown = calculateItemRefundAmount(
        orderItem,
        returnReq.quantity,
        order.subtotal,
        order.discount || 0
      );
      let productRefundTotal = breakdown.customerRefundAmount;
      let matchedPaymentPre: any = null;

      // Buy X Get Y orders: claw back the free benefit instead of a proportional split
      // (returning the free unit refunds ₹0; returning a buy unit refunds price − free discount).
      const isPromotionOrder = orderHasPromotions(order);
      let promoItems: any[] = [];
      let promoGoneBefore: Record<string, number> = {};
      const promoLeaving: Record<string, number> = { [String(orderItem._id)]: Number(returnReq.quantity) || 0 };
      if (isPromotionOrder) {
        promoItems = await OrderItem.find({ order: order._id }).session(session);
        promoGoneBefore = await unitsGoneBefore(order._id, promoItems, session);
        const promoRefund = promotionAwareRefundForOrder(order, promoItems, promoGoneBefore, promoLeaving);
        productRefundTotal = promoRefund.refund;
        breakdown.customerRefundAmount = promoRefund.refund;
        console.log(`[BOGO REFUND] Order ${order.orderNumber}: paid before ₹${promoRefund.payableBefore}, after ₹${promoRefund.payableAfter}, refund ₹${promoRefund.refund}`);
      }

      // Cumulative Refund Cap Safety Check:
      // Ensure cumulative customer refunds for this order never exceed order.total
      const existingRefunds = await Refund.find({ order: order._id, status: "Completed" }).session(session);
      const totalAlreadyRefunded = existingRefunds.reduce((sum, r) => sum + (r.amount || 0), 0);
      const remainingMaxRefundable = Math.max(0, Math.round((order.total - totalAlreadyRefunded) * 100) / 100);

      if (productRefundTotal > remainingMaxRefundable) {
        productRefundTotal = remainingMaxRefundable;
      }

      // 1. REVERSE SELLER EARNING (If order was delivered & settled)
      const existingCommission = await Commission.findOne({
        order: order._id,
        orderItem: orderItem._id,
        type: "SELLER",
      }).session(session);

      let sellerReversed = false;
      let sellerReversalShortfall = 0;
      const sellerId = orderItem.seller.toString();

      if (isPromotionOrder && orderHasSellerFundedPromotions(order)) {
        // Seller-funded offer: re-evaluate the offer on kept units and move every affected
        // commission (this line and the kept lines whose free benefit changed) to its target.
        const recon = await reconcileSellerFundedCommissions({
          order,
          items: promoItems,
          goneBefore: promoGoneBefore,
          leaving: promoLeaving,
          eventKey: `RETURN_${returnReq._id.toString()}`,
          session,
        });
        sellerReversed = recon.adjustedCommissions > 0;
        sellerReversalShortfall = recon.shortfall;
        breakdown.sellerNetReversal = round2(Math.max(0, -recon.netDelta));
      } else if (existingCommission && existingCommission.status !== "Cancelled" && existingCommission.orderAmount > 0) {
        // Reverse exactly the portion of THIS commission record that corresponds to the returned
        // value (using the record's own amounts, i.e. what was actually held/credited).
        // A partial-quantity return shrinks the commission instead of cancelling it; previously the
        // whole record was cancelled, so the seller's earning for the kept units was stuck in
        // onHoldBalance forever (OnHold) or never paid (COD Pending).
        const fraction = Math.min(1, breakdown.returnedItemTotal / existingCommission.orderAmount);
        const commNet = round2(existingCommission.orderAmount - existingCommission.commissionAmount);
        const isFull = fraction >= 0.9999;
        const reversedOrderAmount = isFull ? existingCommission.orderAmount : round2(existingCommission.orderAmount * fraction);
        const reversedCommission = isFull ? existingCommission.commissionAmount : round2(existingCommission.commissionAmount * fraction);
        const netReversal = isFull ? commNet : round2(reversedOrderAmount - reversedCommission);
        breakdown.sellerNetReversal = netReversal;
        breakdown.returnedCommissionAmount = reversedCommission;

        const previousStatus = existingCommission.status;
        if (previousStatus === "OnHold") {
          const { default: Seller } = await import("../models/Seller");
          await Seller.findByIdAndUpdate(
            sellerId,
            { $inc: { onHoldBalance: -netReversal } },
            { session }
          );
          sellerReversed = true;
        } else if (previousStatus === "Paid" && netReversal > 0) {
          const debitRes = await debitWallet(
            sellerId,
            "SELLER",
            netReversal,
            `Return reversal for order #${order.orderNumber} (${returnReq.quantity}x ${orderItem.productName})`,
            order._id.toString(),
            session,
            `RETURN_REVERSAL_${returnReq._id.toString()}`
          );
          if (debitRes.success) {
            sellerReversed = true;
          } else {
            // Seller already withdrew the money. Customer refund is not blocked, but the
            // shortfall is surfaced (see docs/OLOVELY_REMAINING_ISSUES.md: negative balance policy).
            sellerReversalShortfall = netReversal;
            console.error(`[RETURN REVERSAL SHORTFALL] Seller ${sellerId} could not be debited ₹${netReversal} for return ${returnReq._id}: ${debitRes.message}`);
          }
        }

        if (isFull) {
          existingCommission.status = "Cancelled";
        } else {
          existingCommission.orderAmount = round2(existingCommission.orderAmount - reversedOrderAmount);
          existingCommission.commissionAmount = round2(existingCommission.commissionAmount - reversedCommission);
        }
        await existingCommission.save({ session });
      }

      // 2. DETERMINISTIC CUSTOMER REFUND ALLOCATION
      // Allocate productRefundTotal: wallet-funded portion first, then Razorpay (online orders),
      // and anything not refunded to the gateway (COD / failed gateway refund) to the wallet.
      matchedPaymentPre = order.onlineAmountPaid && order.onlineAmountPaid > 0
        ? await Payment.findOne({ $or: [{ order: order._id }, ...(order.paymentId ? [{ razorpayPaymentId: order.paymentId }] : [])] }).session(session)
        : null;
      const priorOnlineRefunded = round2(matchedPaymentPre?.refundAmount || 0);
      const priorWalletPortionRefunded = Math.max(0, round2(totalAlreadyRefunded - priorOnlineRefunded));
      const walletAllocationMax = Math.max(0, round2((order.walletAmountUsed || 0) - priorWalletPortionRefunded));
      const walletRefundPortion = round2(Math.min(walletAllocationMax, productRefundTotal));
      const remainingProductRefund = round2(productRefundTotal - walletRefundPortion);

      let refundDetails: any = { walletRefundPortion, remainingProductRefund, sellerReversalShortfall };
      let matchedPayment: any = null;

      // Credit wallet portion if any
      if (walletRefundPortion > 0 && order.customer) {
        const walletCreditRes = await creditWallet(
          order.customer.toString(),
          "CUSTOMER",
          walletRefundPortion,
          `Return refund for order #${order.orderNumber} (${returnReq.quantity}x ${orderItem.productName})`,
          order._id.toString(),
          undefined,
          session,
          `RETURN_REFUND_WALLET_${returnReq._id.toString()}`,
          "COD_RETURN_REFUND",
          returnReq._id.toString()
        );
        if (!walletCreditRes.success) {
          throw new Error(`Failed to credit wallet portion of return refund: ${walletCreditRes.message}`);
        }
      }

      // Credit remaining product refund
      let gatewayRefunded = 0;
      if (remainingProductRefund > 0) {
        if (matchedPaymentPre && matchedPaymentPre.razorpayPaymentId) {
          matchedPayment = matchedPaymentPre;
          const gatewayRefundable = Math.max(0, round2((matchedPayment.amount || order.onlineAmountPaid || 0) - priorOnlineRefunded));
          const razorpayRefundAmount = round2(Math.min(order.onlineAmountPaid || 0, gatewayRefundable, remainingProductRefund));

          if (razorpayRefundAmount > 0) {
            // processRefund records the cumulative refund on the Payment itself
            const refundResult = await processRefund(
              matchedPayment._id.toString(),
              razorpayRefundAmount,
              `Return refund for order #${order.orderNumber}`,
              session,
              `RETURN_${returnReq._id.toString()}`
            );

            if (refundResult.success) {
              gatewayRefunded = razorpayRefundAmount;
              refundDetails.razorpayRefundAmount = razorpayRefundAmount;
              refundDetails.refundResult = refundResult.data;
              const refreshedPayment = await Payment.findById(matchedPayment._id).session(session);
              if (refreshedPayment && refreshedPayment.status === "Refunded") {
                order.paymentStatus = "Refunded";
                await order.save({ session });
              }
            } else {
              console.warn(`[RETURN REFUND] Razorpay refund note: ${refundResult.message}`);
            }
          }
        }
      }

      // Whatever was NOT refunded to the gateway goes to the customer wallet (COD orders,
      // gateway failure). Previously the wallet was ALWAYS credited the full remainder, so
      // online customers were refunded twice (bank + wallet); and because it reused the
      // wallet-portion reference, COD customers who had also used wallet lost the remainder.
      const walletRemainder = round2(remainingProductRefund - gatewayRefunded);
      if (walletRemainder > 0) {
        const targetCustomerId = (order.customer || returnReq.customer)?.toString();
        if (targetCustomerId) {
          console.log(`[RETURN REFUND] Return ID: ${returnReq._id}, Customer ID: ${targetCustomerId}, Order ID: ${order._id}, Wallet Refund Amount: ₹${walletRemainder}`);
          const custWalletRes = await creditWallet(
            targetCustomerId,
            "CUSTOMER",
            walletRemainder,
            `Return refund for order #${order.orderNumber}`,
            order._id.toString(),
            undefined,
            session,
            `RETURN_REFUND_WALLET_REMAINDER_${returnReq._id.toString()}`,
            "COD_RETURN_REFUND",
            returnReq._id.toString()
          );
          if (!custWalletRes.success) {
            console.error(`[RETURN REFUND ERROR] Customer wallet credit failed: ${custWalletRes.message}`);
            throw new Error(`Failed to credit customer wallet return refund: ${custWalletRes.message}`);
          }
          console.log(`[RETURN REFUND] Wallet Credit Successful. Transaction ID: ${custWalletRes.data?.transactionId}`);
          refundDetails.codWalletRefundAmount = walletRemainder;
        }
      }


      // 3. RECORD REFUND & COMPLETE RETURN SETTLEMENT
      const refundData: any = {
        order: order._id,
        customer: returnReq.customer,
        amount: productRefundTotal,
        reason: returnReq.reason,
        status: "Completed",
        paymentMethod: order.paymentMethod,
      };

      if (matchedPayment) {
        refundData.payment = matchedPayment._id;
      }

      const refundDoc = new Refund(refundData);
      await refundDoc.save({ session });

      returnReq.status = "Completed";
      returnReq.financialSettlementStatus = "Completed";
      returnReq.refundAmount = productRefundTotal;
      returnReq.refundId = refundDoc._id as any;
      if (processedByUserId) {
        returnReq.processedBy = new mongoose.Types.ObjectId(processedByUserId);
      }
      returnReq.processedAt = new Date();
      await returnReq.save({ session });

      orderItem.status = "Returned";
      await orderItem.save({ session });

      // Check if all items in order are returned
      const remainingActiveItems = await OrderItem.countDocuments({
        order: order._id,
        status: { $ne: "Returned" }
      }).session(session);

      if (remainingActiveItems === 0) {
        order.status = "Returned";
        await order.save({ session });
      }

      await session.commitTransaction();

      if (breakdown.customerRefundAmount > 0) {
        import("./orderEmailService").then(({ sendCustomerRefundEmail }) => {
          sendCustomerRefundEmail(order._id.toString(), {
            amount: breakdown.customerRefundAmount,
            reason: returnReq.reason || "Return item refund",
            method: "Wallet / Original Payment Method",
            status: "Completed",
            refundId: returnReq._id.toString(),
          }).catch((err) => console.error("[OrderEmailService] Return refund email error:", err));
        }).catch(() => undefined);
      }

      return {
        success: true,
        message: "Return financial settlement and refund executed successfully",
        data: {
          returnId: returnReq._id,
          breakdown,
          sellerReversed,
          refundDetails,
        },
      };
    } catch (error: any) {
      await session.abortTransaction();
      const isWriteConflict =
        error?.message?.includes('Write conflict') ||
        error?.message?.includes('WriteConflict') ||
        error?.code === 112 ||
        error?.codeName === 'WriteConflict' ||
        (typeof error?.hasErrorLabel === 'function' && error.hasErrorLabel('TransientTransactionError'));
      
      if (isWriteConflict && attempt < maxRetries) {
        console.warn(`[Return Settlement] Write conflict on attempt ${attempt}/${maxRetries}. Retrying in ${200 * attempt}ms...`);
        await new Promise(r => setTimeout(r, 200 * attempt));
        continue;
      }

      console.error("Error executing return refund & reversal:", error);
      return {
        success: false,
        message: error.message || "Failed to execute return refund & reversal",
      };
    } finally {
      session.endSession();
    }
  }

  return { success: false, message: "Failed to execute return refund due to transaction write conflicts" };
};
