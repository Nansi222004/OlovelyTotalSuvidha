/**
 * Buy X Get Y on returns and cancellations.
 *
 * Refund rule (claw back the free benefit): after units leave an order, the offer is
 * re-evaluated on the units the customer keeps, using the offer exactly as it was at checkout
 * (order.appliedPromotions snapshot). The refund is what the customer paid before minus what the
 * kept units cost now, never negative and never more than the leaving units' price.
 *
 * Seller-funded offers: the seller's payout per line follows the same re-evaluation, so a
 * seller's commission records are moved to their new target (Pending: amounts updated; OnHold:
 * onHoldBalance adjusted; Paid: wallet credited/debited idempotently).
 */
import mongoose from "mongoose";
import Commission from "../models/Commission";
import Return from "../models/Return";
import OrderItem from "../models/OrderItem";
import { BogoLine, computeBogo, computePromotionAwareRefund, round2 } from "./bogoEngine";
import { promotionsFromSnapshot } from "./promotionService";
import { itemSellerCommission } from "./financeMath";
import { creditWallet, debitWallet } from "./walletManagementService";

export const orderHasPromotions = (order: any): boolean =>
  Array.isArray(order?.appliedPromotions) && order.appliedPromotions.length > 0;

export const orderHasSellerFundedPromotions = (order: any): boolean =>
  orderHasPromotions(order) && order.appliedPromotions.some((a: any) => a.fundedBy === "SELLER");

/** Coupon-code part of order.discount (older orders stored only the combined value). */
export const couponPartOfDiscount = (order: any): number =>
  order?.couponDiscount != null
    ? Math.max(0, Number(order.couponDiscount) || 0)
    : Math.max(0, round2((Number(order?.discount) || 0) - (Number(order?.promotionDiscount) || 0)));

/** Order items → engine lines (server snapshot prices and categories). */
export const orderItemsToBogoLines = (items: any[]): BogoLine[] =>
  items.map((i) => ({
    lineId: String(i._id),
    productId: String(i.product?._id ?? i.product),
    categoryId: i.promotion?.categoryId || undefined,
    subcategoryId: i.promotion?.subcategoryId || undefined,
    sellerId: i.seller ? String(i.seller?._id ?? i.seller) : undefined,
    unitPrice: Number(i.unitPrice) || 0,
    quantity: Number(i.quantity) || 0,
    isWholesale: Boolean(i.isWholesale),
  }));

/**
 * Units of each line already gone before the current event: fully cancelled items plus
 * financially completed returns. `excludeItemIds` are the items being cancelled right now.
 */
export const unitsGoneBefore = async (
  orderId: any,
  items: any[],
  session?: mongoose.ClientSession | null,
  excludeItemIds: Set<string> = new Set(),
): Promise<Record<string, number>> => {
  const qtyById = new Map(items.map((i) => [String(i._id), Number(i.quantity) || 0]));
  const gone: Record<string, number> = {};
  for (const i of items) {
    const id = String(i._id);
    if (excludeItemIds.has(id)) continue;
    if (String(i.status) === "Cancelled") gone[id] = qtyById.get(id) || 0;
  }
  const returns = await Return.find({ order: orderId, financialSettlementStatus: "Completed" })
    .select("orderItem quantity")
    .session(session || null);
  for (const r of returns as any[]) {
    const id = String(r.orderItem);
    if (!qtyById.has(id) || excludeItemIds.has(id) || gone[id] === qtyById.get(id)) continue;
    gone[id] = Math.min(qtyById.get(id) || 0, (gone[id] || 0) + (Number(r.quantity) || 0));
  }
  return gone;
};

/** Customer refund for units leaving a promotion order (claw-back rule). */
export const promotionAwareRefundForOrder = (
  order: any,
  items: any[],
  goneBefore: Record<string, number>,
  leaving: Record<string, number>,
) =>
  computePromotionAwareRefund({
    promotions: promotionsFromSnapshot(order.appliedPromotions),
    lines: orderItemsToBogoLines(items),
    goneBefore,
    leaving,
    couponDiscount: couponPartOfDiscount(order),
  });

const addGone = (a: Record<string, number>, b: Record<string, number>) => {
  const out: Record<string, number> = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = (out[k] || 0) + (Number(v) || 0);
  return out;
};

export interface SellerReconcileResult {
  adjustedCommissions: number;
  /** Sum of seller net changes (negative = taken back from sellers). */
  netDelta: number;
  shortfall: number;
}

/**
 * Moves every seller commission of a seller-funded promotion order to its target after units
 * leave. Target per line = kept units × unit price − seller-funded discount on the kept units,
 * with commission on its ex-GST value (B-3). Safe to call repeatedly with the same event key.
 */
export const reconcileSellerFundedCommissions = async (params: {
  order: any;
  items: any[];
  goneBefore: Record<string, number>;
  leaving: Record<string, number>;
  eventKey: string;
  session?: mongoose.ClientSession | null;
}): Promise<SellerReconcileResult> => {
  const { order, items, eventKey } = params;
  const session = params.session || undefined;
  const result: SellerReconcileResult = { adjustedCommissions: 0, netDelta: 0, shortfall: 0 };
  if (!orderHasSellerFundedPromotions(order)) return result;

  const goneAfter = addGone(params.goneBefore, params.leaving);
  const lines = orderItemsToBogoLines(items);
  const kept = lines
    .map((l) => ({ ...l, quantity: Math.max(0, l.quantity - (goneAfter[l.lineId] || 0)) }))
    .filter((l) => l.quantity > 0);
  const after = computeBogo(promotionsFromSnapshot(order.appliedPromotions), kept);

  for (const item of items) {
    const id = String(item._id);
    const keptQty = Math.max(0, (Number(item.quantity) || 0) - (goneAfter[id] || 0));
    const newSellerFunded = keptQty > 0 ? round2(after.lines[id]?.sellerFundedDiscount || 0) : 0;

    // Keep the item's current seller-funded share in step (commission creation reads it later)
    if (item.promotion && round2(item.promotion.sellerFundedDiscount || 0) !== newSellerFunded) {
      await OrderItem.updateOne(
        { _id: item._id },
        { $set: { "promotion.sellerFundedDiscount": newSellerFunded } },
        { session },
      );
      item.promotion.sellerFundedDiscount = newSellerFunded;
    }

    const comm: any = await Commission.findOne({ orderItem: item._id, type: "SELLER" }).session(session || null);
    if (!comm || comm.status === "Cancelled") continue;

    const rate = Number(comm.commissionRate) || 0;
    const taxRate = Number(item.taxRate) || 0;
    const targetTotal = round2(Math.max(0, keptQty * (Number(item.unitPrice) || 0) - newSellerFunded));
    const targetTax = taxRate > 0 ? round2((targetTotal * taxRate) / (100 + taxRate)) : 0;
    const targetCommission = itemSellerCommission({ total: targetTotal, taxAmount: targetTax, taxRate }, rate);
    const oldNet = round2((Number(comm.orderAmount) || 0) - (Number(comm.commissionAmount) || 0));
    const newNet = keptQty > 0 ? round2(targetTotal - targetCommission) : 0;
    const delta = round2(newNet - oldNet);
    const amountsChanged = keptQty === 0 || round2(comm.orderAmount) !== targetTotal || round2(comm.commissionAmount) !== targetCommission;
    if (!amountsChanged && Math.abs(delta) < 0.01) continue;

    const sellerId = String(comm.seller ?? item.seller);
    if (Math.abs(delta) >= 0.01) {
      if (comm.status === "OnHold") {
        const { default: Seller } = await import("../models/Seller");
        await Seller.findByIdAndUpdate(sellerId, { $inc: { onHoldBalance: delta } }, { session });
      } else if (comm.status === "Paid") {
        const reference = `BOGO_RECON_${comm._id}_${eventKey}`;
        const description = `Buy X Get Y adjustment for order #${order.orderNumber} (${item.productName})`;
        if (delta > 0) {
          const res = await creditWallet(sellerId, "SELLER", delta, description, String(order._id), String(comm._id), session, reference);
          if (!res.success) throw new Error(`Seller offer adjustment credit failed: ${res.message}`);
        } else {
          const res = await debitWallet(sellerId, "SELLER", -delta, description, String(order._id), session, reference);
          if (!res.success) {
            result.shortfall = round2(result.shortfall - delta);
            console.error(`[BOGO RECON SHORTFALL] Seller ${sellerId} could not be debited ₹${-delta} for order ${order._id}: ${res.message}`);
          }
        }
      }
      // Pending: nothing has moved yet, updating the record is enough
    }

    if (keptQty === 0) {
      comm.status = "Cancelled";
    } else {
      comm.orderAmount = targetTotal;
      comm.commissionAmount = targetCommission;
    }
    await comm.save({ session });
    result.adjustedCommissions += 1;
    result.netDelta = round2(result.netDelta + delta);
  }
  return result;
};
