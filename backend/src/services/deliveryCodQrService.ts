/**
 * Doorstep UPI QR payments for Quick Commerce COD deliveries.
 *
 * When a customer with a COD order prefers to pay online at delivery time, the rider
 * chooses "Online (UPI QR)" in the delivery app. This service creates a single-use,
 * fixed-amount Razorpay UPI QR on the merchant (Admin) Razorpay account for ONLY the
 * assigned Quick Commerce COD amount (`qcCtx.assignedQcCodAmount`).
 *
 * Once Razorpay captures the payment:
 *  - A completed `Payment` record is created against the Order (for audit & refunds).
 *  - `Order.onlineAmountPaid` grows and `Order.codAmountPending` drops by the paid amount.
 *  - Pure QC orders flip `paymentMethod` to "Online" and `paymentStatus` to "Paid".
 *  - MIXED orders keep `paymentMethod = "COD"` for the remaining Shiprocket courier share,
 *    while marking `qcDoorstepOnlinePaid = true` so the rider owes ₹0 cash and QC seller
 *    commissions settle through the PREPAID escrow path.
 */
import mongoose from "mongoose";
import Razorpay from "razorpay";
import { Server as SocketIOServer } from "socket.io";
import Order from "../models/Order";
import Payment from "../models/Payment";
import AppSettings from "../models/AppSettings";
import { getDeliveryPartnerQcContext } from "../modules/delivery/utils/deliveryOrderScopingHelper";

export class DeliveryCodQrError extends Error {
  constructor(public statusCode: number, message: string) {
    super(message);
    this.name = "DeliveryCodQrError";
  }
}

export interface DeliveryQrClient {
  create(params: Record<string, unknown>): Promise<any>;
  fetch(qrCodeId: string): Promise<any>;
  fetchAllPayments(qrCodeId: string): Promise<any>;
  close(qrCodeId: string): Promise<any>;
}

let injectedClient: DeliveryQrClient | null = null;
/** Test hook: replace the Razorpay QR client (pass null to restore). */
export const setDeliveryQrClientForTests = (client: DeliveryQrClient | null) => {
  injectedClient = client;
};

const getClient = (): DeliveryQrClient => {
  if (injectedClient) return injectedClient;
  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  if (!keyId || !keySecret) {
    throw new DeliveryCodQrError(
      503,
      "Razorpay is not configured on the server, so online QR collection is unavailable.",
    );
  }
  const razorpay: any = new Razorpay({ key_id: keyId, key_secret: keySecret });
  return {
    create: (params) => razorpay.qrCode.create(params),
    fetch: (id) => razorpay.qrCode.fetch(id),
    fetchAllPayments: (id) => razorpay.qrCode.fetchAllPayments(id),
    close: (id) => razorpay.qrCode.close(id),
  };
};

const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
const toPaise = (rupees: number) => Math.round(Number(rupees) * 100);
const QR_ID_PATTERN = /^qr_[A-Za-z0-9]+$/;
const QR_LIFETIME_SECONDS = 15 * 60;
const MAX_DOORSTEP_UPI_AMOUNT = 200000;

const assertQrId = (qrCodeId: string) => {
  if (!QR_ID_PATTERN.test(String(qrCodeId || ""))) {
    throw new DeliveryCodQrError(400, "Invalid UPI QR reference.");
  }
};

const razorpayMessage = (error: any) =>
  error?.error?.description || error?.description || error?.message || "Razorpay request failed";

/** Load order and verify the authenticated rider owns an actionable QC COD delivery. */
async function loadAuthorizedRiderOrder(orderId: string, deliveryBoyId: string) {
  if (!mongoose.Types.ObjectId.isValid(orderId)) {
    throw new DeliveryCodQrError(400, "Invalid order ID");
  }
  const order: any = await Order.findById(orderId).populate("items");
  if (!order) {
    throw new DeliveryCodQrError(404, "Order not found");
  }
  const qcCtx = getDeliveryPartnerQcContext(order, deliveryBoyId);
  if (!qcCtx.isAuthorized || !qcCtx.hasQcItems || qcCtx.isEcommerceOnly) {
    throw new DeliveryCodQrError(403, "This order is not assigned to you");
  }
  if (!qcCtx.isActionable) {
    throw new DeliveryCodQrError(400, "Local delivery is already complete");
  }
  return { order, qcCtx };
}

/** Inspect Razorpay state for a delivery doorstep QR without modifying DB. */
async function fetchQrPaymentState(qrCodeId: string, expectedOrderId: string) {
  assertQrId(qrCodeId);
  try {
    const client = getClient();
    const [qr, paymentList] = await Promise.all([
      client.fetch(qrCodeId),
      client.fetchAllPayments(qrCodeId),
    ]);
    const notesOrderId = String(qr?.notes?.orderId || "");
    const source = String(qr?.notes?.source || "");
    if (source !== "DELIVERY_COD_QR" || (notesOrderId && notesOrderId !== expectedOrderId)) {
      throw new DeliveryCodQrError(400, "This QR code does not belong to this delivery order.");
    }
    const items: any[] = paymentList?.items || [];
    const captured = items.filter((p: any) => p?.status === "captured");
    const payment = captured[0];
    return {
      qrCodeId,
      imageUrl: String(qr?.image_url || ""),
      qrStatus: String(qr?.status || ""),
      closeBy: qr?.close_by ? new Date(Number(qr.close_by) * 1000).toISOString() : undefined,
      fixedAmount: round2(Number(qr?.payment_amount || 0) / 100),
      closeReason: String(qr?.close_reason || ""),
      paymentsReceived: Number(qr?.payments_count_received || 0) + items.length > 0,
      paid: Boolean(payment),
      paymentId: payment ? String(payment.id) : undefined,
      amountPaid: payment ? round2(Number(payment.amount) / 100) : 0,
      capturedPayments: captured.length,
    };
  } catch (error: any) {
    if (error instanceof DeliveryCodQrError) throw error;
    throw new DeliveryCodQrError(502, `Could not check the UPI payment: ${razorpayMessage(error)}`);
  }
}

/**
 * Idempotently finalize a captured doorstep Razorpay UPI QR payment against an Order.
 * Safe to invoke concurrently from polling and Razorpay webhook handlers.
 */
export async function finalizeDeliveryCodQrPayment(
  orderId: string,
  qrCodeId: string,
  razorpayPaymentId: string,
  amountPaid: number,
  io?: SocketIOServer,
): Promise<{ alreadySettled: boolean; order: any; amountPaid: number; paymentId: string }> {
  const paidValue = round2(amountPaid);
  if (!Number.isFinite(paidValue) || paidValue <= 0) {
    throw new DeliveryCodQrError(400, "Invalid captured payment amount.");
  }

  let updatedOrder: any = null;
  let alreadySettled = false;

  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const order: any = await Order.findById(orderId).session(session);
      if (!order) {
        throw new DeliveryCodQrError(404, "Order not found");
      }
      if (order.qcDoorstepOnlinePaid) {
        alreadySettled = true;
        updatedOrder = order;
        return;
      }

      // Guard against replaying a payment that already belongs to another order
      const conflictingPayment = await Payment.findOne({
        razorpayPaymentId,
        order: { $ne: order._id },
      }).session(session);
      if (conflictingPayment) {
        throw new DeliveryCodQrError(409, "This UPI payment is already linked to a different order.");
      }

      let paymentDoc = await Payment.findOne({ order: order._id, razorpayPaymentId }).session(session);
      if (!paymentDoc) {
        const [created] = await Payment.create(
          [
            {
              order: order._id,
              customer: order.customer,
              paymentMethod: "Online",
              paymentGateway: "Razorpay",
              razorpayPaymentId,
              amount: paidValue,
              currency: "INR",
              status: "Completed",
              paidAt: new Date(),
              notes: `Delivery doorstep UPI QR (${qrCodeId})`,
              gatewayResponse: {
                success: true,
                message: "Collected at doorstep via Razorpay UPI QR",
                rawResponse: { qrCodeId, razorpayPaymentId, amountPaid: paidValue },
              },
            },
          ],
          { session },
        );
        paymentDoc = created;
      }

      const currentPending = Number(order.codAmountPending ?? order.total ?? 0);
      const nextPending = Math.max(0, round2(currentPending - paidValue));

      order.qcDoorstepOnlinePaid = true;
      order.qcDoorstepOnlinePaidAt = new Date();
      order.qcDoorstepOnlinePaymentId = razorpayPaymentId;
      order.qcDoorstepOnlineAmountPaid = paidValue;
      order.doorstepQrCodeId = qrCodeId;
      order.doorstepQrAmount = paidValue;
      order.onlineAmountPaid = round2(Number(order.onlineAmountPaid || 0) + paidValue);
      order.codAmountPending = nextPending;
      if (!order.paymentId) {
        order.paymentId = razorpayPaymentId;
      }

      // Pure QC COD orders have zero remaining cash to collect, so switch to Online Paid.
      // MIXED orders must keep paymentMethod = "COD" for the remaining Shiprocket courier COD share.
      if (order.orderType !== "MIXED" && nextPending <= 0.01) {
        order.paymentMethod = "Online";
        order.paymentStatus = "Paid";
      } else if (nextPending <= 0.01 && order.paymentStatus !== "Refunded") {
        order.paymentStatus = "Paid";
      }

      await order.save({ session });
      updatedOrder = order;
    });
  } finally {
    await session.endSession();
  }

  if (!alreadySettled && io && updatedOrder) {
    const orderIdStr = String(updatedOrder._id);
    const riderId = updatedOrder.deliveryBoy?.toString();
    const payload = {
      orderId: orderIdStr,
      orderNumber: updatedOrder.orderNumber,
      qrCodeId,
      paymentId: razorpayPaymentId,
      amountPaid: paidValue,
      qcDoorstepOnlinePaid: true,
      codAmountPending: updatedOrder.codAmountPending,
      paymentMethod: updatedOrder.paymentMethod,
      paymentStatus: updatedOrder.paymentStatus,
    };
    io.to(`order-${orderIdStr}`).emit("order-updated", payload);
    if (riderId) {
      io.to(`delivery-${riderId}`).emit("delivery-cod-qr-paid", payload);
    }
  }

  return {
    alreadySettled,
    order: updatedOrder,
    amountPaid: paidValue,
    paymentId: razorpayPaymentId,
  };
}

/**
 * Create (or reuse an existing active/paid) Razorpay single-use UPI QR for a COD delivery.
 */
export async function createDeliveryCodQr(
  orderId: string,
  deliveryBoyId: string,
  io?: SocketIOServer,
) {
  const { order, qcCtx } = await loadAuthorizedRiderOrder(orderId, deliveryBoyId);

  if (order.qcDoorstepOnlinePaid) {
    return {
      alreadyPaid: true,
      qrCodeId: order.doorstepQrCodeId || "",
      imageUrl: "",
      amount: Number(order.qcDoorstepOnlineAmountPaid || 0),
      paymentId: order.qcDoorstepOnlinePaymentId,
      closeBy: new Date().toISOString(),
    };
  }

  if (String(order.paymentMethod || "").toUpperCase() !== "COD") {
    throw new DeliveryCodQrError(400, "This order is already prepaid online.");
  }

  if (qcCtx.displayStatus !== "Picked up" && qcCtx.displayStatus !== "Out for Delivery") {
    throw new DeliveryCodQrError(400, "Order must be picked up before collecting payment.");
  }

  const amount = round2(qcCtx.assignedQcCodAmount);
  if (!Number.isFinite(amount) || amount < 1 || amount > MAX_DOORSTEP_UPI_AMOUNT) {
    throw new DeliveryCodQrError(
      400,
      amount < 1
        ? "There is no cash amount due for online QR collection on this order."
        : `UPI QR amount cannot exceed ₹${MAX_DOORSTEP_UPI_AMOUNT}.`,
    );
  }

  // Reuse an existing active or already-paid QR for the same amount
  if (order.doorstepQrCodeId) {
    try {
      const existing = await fetchQrPaymentState(order.doorstepQrCodeId, String(order._id));
      if (existing.paid && existing.paymentId) {
        if (toPaise(existing.amountPaid) === toPaise(amount)) {
          await finalizeDeliveryCodQrPayment(
            String(order._id),
            existing.qrCodeId,
            existing.paymentId,
            existing.amountPaid,
            io,
          );
          return {
            alreadyPaid: true,
            qrCodeId: existing.qrCodeId,
            imageUrl: existing.imageUrl,
            amount: existing.amountPaid,
            paymentId: existing.paymentId,
            closeBy: existing.closeBy || new Date().toISOString(),
          };
        }
      } else if (
        existing.qrStatus === "active" &&
        toPaise(existing.fixedAmount) === toPaise(amount)
      ) {
        return {
          alreadyPaid: false,
          qrCodeId: existing.qrCodeId,
          imageUrl: existing.imageUrl,
          amount,
          closeBy: existing.closeBy || new Date(Date.now() + QR_LIFETIME_SECONDS * 1000).toISOString(),
        };
      }
    } catch {
      // Old QR lookup failed or invalid; fall through and generate a fresh QR.
    }
  }

  const settings: any = await AppSettings.findOne().select("businessName appName").lean();
  const businessName = String(settings?.businessName || settings?.appName || "Olovely").slice(0, 40);
  const closeBy = Math.floor(Date.now() / 1000) + QR_LIFETIME_SECONDS;

  try {
    const qr = await getClient().create({
      type: "upi_qr",
      name: businessName,
      usage: "single_use",
      fixed_amount: true,
      payment_amount: toPaise(amount),
      description: `Order #${order.orderNumber} ₹${amount.toFixed(2)}`,
      close_by: closeBy,
      notes: {
        source: "DELIVERY_COD_QR",
        orderId: String(order._id),
        orderNumber: String(order.orderNumber),
        deliveryBoyId: String(deliveryBoyId),
      },
    });

    const qrCodeId = String(qr.id);
    order.doorstepQrCodeId = qrCodeId;
    order.doorstepQrAmount = amount;
    await order.save();

    return {
      alreadyPaid: false,
      qrCodeId,
      imageUrl: String(qr.image_url || ""),
      amount,
      closeBy: new Date(closeBy * 1000).toISOString(),
    };
  } catch (error: any) {
    if (error instanceof DeliveryCodQrError) throw error;
    throw new DeliveryCodQrError(502, `Could not generate payment QR: ${razorpayMessage(error)}`);
  }
}

/**
 * Poll Razorpay status for the doorstep QR and finalize the order when payment is captured.
 */
export async function getDeliveryCodQrStatus(
  orderId: string,
  qrCodeId: string,
  deliveryBoyId: string,
  io?: SocketIOServer,
) {
  const { order, qcCtx } = await loadAuthorizedRiderOrder(orderId, deliveryBoyId);

  if (order.qcDoorstepOnlinePaid) {
    return {
      qrCodeId: order.doorstepQrCodeId || qrCodeId,
      qrStatus: "closed",
      closeReason: "paid",
      paymentsReceived: true,
      paid: true,
      settled: true,
      paymentId: order.qcDoorstepOnlinePaymentId,
      amountPaid: Number(order.qcDoorstepOnlineAmountPaid || 0),
    };
  }

  if (order.paymentStatus === "Paid" || String(order.paymentMethod || "").toUpperCase() !== "COD") {
    await closeOrphanedDoorstepQr(qrCodeId);
    if (order.doorstepQrCodeId === qrCodeId) {
      await Order.updateOne(
        { _id: order._id, doorstepQrCodeId: qrCodeId },
        { $unset: { doorstepQrCodeId: 1, doorstepQrAmount: 1 } },
      );
    }
    return {
      qrCodeId,
      qrStatus: "closed",
      closeReason: "paid_via_order_checkout",
      paymentsReceived: true,
      paid: true,
      settled: true,
      paidViaCustomerCheckout: true,
      paymentId: order.paymentId,
      amountPaid: round2(Number(order.onlineAmountPaid || order.total || 0)),
    };
  }

  const state = await fetchQrPaymentState(qrCodeId, String(order._id));
  const expectedAmount = round2(Number(order.doorstepQrAmount || qcCtx.assignedQcCodAmount));

  if (state.paid && state.paymentId) {
    if (state.capturedPayments > 1) {
      throw new DeliveryCodQrError(
        409,
        "Multiple payments were detected on this QR. Please check Razorpay dashboard.",
      );
    }
    if (toPaise(state.amountPaid) !== toPaise(expectedAmount)) {
      throw new DeliveryCodQrError(
        409,
        `Captured ₹${state.amountPaid} does not match expected ₹${expectedAmount}.`,
      );
    }

    await finalizeDeliveryCodQrPayment(
      String(order._id),
      qrCodeId,
      state.paymentId,
      state.amountPaid,
      io,
    );

    return {
      ...state,
      settled: true,
    };
  }

  return {
    ...state,
    settled: false,
  };
}

/**
 * Close an unpaid QR when rider switches back to Cash.
 * Refuses to switch if payment has already arrived or is pending capture.
 */
export async function closeDeliveryCodQr(
  orderId: string,
  qrCodeId: string,
  deliveryBoyId: string,
  io?: SocketIOServer,
) {
  const { order } = await loadAuthorizedRiderOrder(orderId, deliveryBoyId);

  if (order.qcDoorstepOnlinePaid) {
    return {
      closed: false,
      alreadyPaid: true,
      paymentId: order.qcDoorstepOnlinePaymentId,
      amountPaid: Number(order.qcDoorstepOnlineAmountPaid || 0),
    };
  }

  if (order.paymentStatus === "Paid" || String(order.paymentMethod || "").toUpperCase() !== "COD") {
    await closeOrphanedDoorstepQr(qrCodeId);
    if (order.doorstepQrCodeId === qrCodeId) {
      order.doorstepQrCodeId = undefined;
      order.doorstepQrAmount = undefined;
      await order.save();
    }
    return {
      closed: true,
      alreadyPaid: true,
      paidViaCustomerCheckout: true,
      paymentId: order.paymentId,
      amountPaid: round2(Number(order.onlineAmountPaid || order.total || 0)),
    };
  }

  const status = await getDeliveryCodQrStatus(orderId, qrCodeId, deliveryBoyId, io);
  if (status.paid) {
    return {
      closed: false,
      alreadyPaid: true,
      paymentId: status.paymentId,
      amountPaid: status.amountPaid,
    };
  }
  if (status.closeReason === "paid" || status.paymentsReceived) {
    throw new DeliveryCodQrError(
      409,
      "Customer payment is currently settling with UPI. Please wait a few seconds instead of collecting cash.",
    );
  }

  try {
    await getClient().close(qrCodeId);
  } catch (error: any) {
    const message = razorpayMessage(error);
    if (!/closed/i.test(message)) {
      throw new DeliveryCodQrError(502, `Could not close payment QR: ${message}`);
    }
  }

  if (order.doorstepQrCodeId === qrCodeId) {
    order.doorstepQrCodeId = undefined;
    order.doorstepQrAmount = undefined;
    await order.save();
  }

  return { closed: true, alreadyPaid: false };
}

/**
 * Guard invoked before Cash delivery OTP steps:
 *  - If an open QR was actually paid in Razorpay, finalize it as Online Paid.
 *  - If a UPI payment is currently settling (`close_reason === 'paid'` / pending capture),
 *    throw 409 so the rider waits instead of completing as Cash.
 *  - If `closeIfUnpaid` is true (at OTP verification in Cash mode), close any active unpaid
 *    QR at Razorpay so the customer cannot scan an old QR screenshot after paying cash.
 */
export async function reconcilePendingDoorstepQrBeforeOtp(
  orderId: string,
  deliveryBoyId: string,
  options: { closeIfUnpaid?: boolean } = {},
  io?: SocketIOServer,
): Promise<{ paidOnline: boolean }> {
  const order: any = await Order.findById(orderId).select("doorstepQrCodeId qcDoorstepOnlinePaid");
  if (!order || order.qcDoorstepOnlinePaid) {
    return { paidOnline: Boolean(order?.qcDoorstepOnlinePaid) };
  }
  if (!order.doorstepQrCodeId) {
    return { paidOnline: false };
  }

  const qrId = String(order.doorstepQrCodeId);
  let status: any;
  try {
    status = await getDeliveryCodQrStatus(orderId, qrId, deliveryBoyId, io);
  } catch (err: any) {
    if (err instanceof DeliveryCodQrError && err.statusCode === 409) throw err;
    // If Razorpay is unconfigured or transient lookup fails while rider delivers in Cash,
    // allow cash OTP to proceed only if Razorpay is not configured (503).
    if (err instanceof DeliveryCodQrError && err.statusCode === 503) {
      return { paidOnline: false };
    }
    throw err;
  }

  if (status.paid) {
    return { paidOnline: true };
  }
  if (status.closeReason === "paid" || status.paymentsReceived) {
    throw new DeliveryCodQrError(
      409,
      "Customer UPI payment is settling. Wait a few seconds and refresh instead of collecting cash.",
    );
  }

  if (options.closeIfUnpaid) {
    try {
      await getClient().close(qrId);
    } catch {
      // Best-effort close on cash completion
    }
    await Order.updateOne(
      { _id: orderId, doorstepQrCodeId: qrId, qcDoorstepOnlinePaid: { $ne: true } },
      { $unset: { doorstepQrCodeId: 1, doorstepQrAmount: 1 } },
    );
  }
  return { paidOnline: false };
}

/** Best-effort close of a superseded Razorpay doorstep QR (e.g. after customer completes Pay Now). */
export async function closeOrphanedDoorstepQr(qrCodeId: string): Promise<void> {
  if (!QR_ID_PATTERN.test(String(qrCodeId || ""))) return;
  try {
    await getClient().close(qrCodeId);
  } catch {
    // Ignore if already closed/expired or Razorpay unavailable
  }
}

/**
 * Reconcile any active doorstep QR before creating a customer "Pay now" Razorpay order
 * so the customer cannot pay twice after already scanning the rider's QR.
 */
export async function reconcileDoorstepQrForCustomerCheckout(
  orderId: string,
  io?: SocketIOServer,
): Promise<{ alreadyPaidViaQr: boolean }> {
  const order: any = await Order.findById(orderId).select("doorstepQrCodeId qcDoorstepOnlinePaid");
  if (!order || order.qcDoorstepOnlinePaid) {
    return { alreadyPaidViaQr: Boolean(order?.qcDoorstepOnlinePaid) };
  }
  if (!order.doorstepQrCodeId) {
    return { alreadyPaidViaQr: false };
  }
  const qrId = String(order.doorstepQrCodeId);
  let state: any;
  try {
    state = await fetchQrPaymentState(qrId, String(order._id));
  } catch (err: any) {
    if (err instanceof DeliveryCodQrError && err.statusCode === 503) {
      return { alreadyPaidViaQr: false };
    }
    throw err;
  }
  if (state.paid && state.paymentId) {
    await finalizeDeliveryCodQrPayment(String(order._id), qrId, state.paymentId, state.amountPaid, io);
    return { alreadyPaidViaQr: true };
  }
  if (state.closeReason === "paid" || state.paymentsReceived) {
    throw new DeliveryCodQrError(
      409,
      "Your UPI QR payment is currently confirming. Please refresh in a few seconds instead of paying again.",
    );
  }
  return { alreadyPaidViaQr: false };
}
