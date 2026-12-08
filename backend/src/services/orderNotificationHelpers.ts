import AppSettings from "../models/AppSettings";
import Delivery from "../models/Delivery";
import OrderItem from "../models/OrderItem";
import { computeDistanceRiderPay } from "./riderPayService";
import { isQcItem } from "./sellerSettlementService";

const DEFAULT_RIDER_RATE = 5;
const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;

/**
 * Subtotal of the quick-commerce items the rider actually carries: excludes courier items of a
 * MIXED order, cancelled items and Buy X Get Y free units. Same base as the credited earning
 * (commissionService.computeRiderCommission → deliveryOrderScopingHelper.assignedQcSubtotal).
 */
async function qcSubtotalForEstimate(order: any): Promise<number> {
  try {
    let items: any[] = Array.isArray(order?.items) ? order.items : [];
    const populated = items.length > 0 && items.every((i) => i && typeof i === "object" && i.total != null);
    if (!populated && order?._id) items = await OrderItem.find({ order: order._id }).lean();
    if (items.length === 0) return Number(order?.subtotal || 0);
    return round2(
      items
        .filter((i) => isQcItem(i) && String(i.status || "") !== "Cancelled")
        .reduce((sum, i) => {
          const total = Number(i.total) || 0;
          const promo = Math.max(0, Number(i?.promotion?.promoDiscount) || 0);
          return sum + Math.max(0, total - promo);
        }, 0),
    );
  } catch (error) {
    console.error("Rider estimate: QC subtotal lookup failed; using order subtotal:", error);
    return Number(order?.subtotal || 0);
  }
}

/** The rider's own commission rate (same rule as commissionService.getDeliveryBoyCommissionRate). */
async function riderRate(riderId?: string): Promise<number> {
  if (!riderId) return DEFAULT_RIDER_RATE;
  try {
    const rider: any = await Delivery.findById(riderId).select("commissionRate").lean();
    const rate = rider?.commissionRate;
    return rate !== undefined && rate !== null && Number.isFinite(Number(rate)) ? Number(rate) : DEFAULT_RIDER_RATE;
  } catch {
    return DEFAULT_RIDER_RATE;
  }
}

/**
 * Estimated rider earning shown on new-order / assignment popups. Mirrors the amount actually
 * credited on delivery: distance pay when configured and a distance was recorded, otherwise the
 * rider's own rate × the quick-commerce subtotal. Without a specific rider (broadcast to many
 * riders) the default rate is used.
 */
export async function calculateEstimatedDeliveryBoyEarning(order: any, riderId?: string): Promise<number> {
  try {
    // @ts-ignore - getSettings is a static method
    const settings = await AppSettings.getSettings();
    const distancePay = computeDistanceRiderPay(settings?.deliveryConfig, order.deliveryDistanceKm);
    if (distancePay !== null) return distancePay;
  } catch (error) {
    console.error("Error reading delivery settings for rider estimate:", error);
  }
  const [base, rate] = await Promise.all([qcSubtotalForEstimate(order), riderRate(riderId)]);
  return round2((base * rate) / 100);
}
