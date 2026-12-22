/**
 * Shipping cost recovery of one order (admin order details): what the customer paid for courier
 * shipping + COD charge versus what the carrier charges the platform (freight + carrier COD fee).
 *
 * Carrier charges come from `fulfillmentGroups[].thirdPartyOrderDetails.providerCharges`, read
 * back from the carrier after booking (shippingService.syncShipmentProviderCharges). Customer
 * charges are the order's own snapshots, so later settings changes never alter this view.
 */

const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
const isCourierGroup = (g: any) => g?.fulfillmentType === "COURIER_SHIPPING" || g?.fulfillmentType === "THIRD_PARTY_API";

export interface ShipmentRecoveryLine {
  groupId: string;
  status?: string;
  awbNumber?: string;
  courierName?: string;
  booked: boolean;
  shippingCollected: number;
  carrierChargesAvailable: boolean;
  carrierFreight: number;
  carrierCodFee: number;
  carrierTotal: number;
  zone?: string;
  appliedWeightKg?: number;
  fetchedAt?: Date;
}

export interface ShippingRecoverySummary {
  paymentMethod: string;
  productSubtotal: number;
  courierShippingCollected: number;
  codChargeCollected: number;
  /** courierShippingCollected + codChargeCollected */
  totalCollected: number;
  carrierFreight: number;
  carrierCodFee: number;
  /** carrierFreight + carrierCodFee */
  totalShippingCost: number;
  /** totalCollected − totalShippingCost (negative = loss on shipping). Null until every booked shipment has carrier charges. */
  difference: number | null;
  /** totalCollected / totalShippingCost × 100. Null when cost unknown or 0. */
  recoveryPercent: number | null;
  /** True when a booked shipment has no carrier charges yet (refresh later). */
  chargesPending: boolean;
  shipments: ShipmentRecoveryLine[];
}

export function computeShippingRecovery(order: any): ShippingRecoverySummary {
  const groups: any[] = (order?.fulfillmentGroups || []).filter(isCourierGroup);
  const shipments: ShipmentRecoveryLine[] = groups.map((g) => {
    const tpd = g.thirdPartyOrderDetails || {};
    const pc = tpd.providerCharges || {};
    const available = Number.isFinite(Number(pc.totalCharge)) && Number(pc.totalCharge) > 0;
    const carrierCodFee = available ? round2(Math.max(0, Number(pc.codCharge) || 0)) : 0;
    const carrierTotal = available ? round2(Number(pc.totalCharge)) : 0;
    const carrierFreight = available
      ? round2(Number.isFinite(Number(pc.freightCharge)) ? Number(pc.freightCharge) : carrierTotal - carrierCodFee)
      : 0;
    return {
      groupId: String(g.groupId),
      status: g.status,
      awbNumber: g.shippingDetails?.awbNumber,
      courierName: pc.courierName || g.shippingDetails?.carrier,
      booked: Boolean(tpd.externalOrderId),
      // A cancelled, never-delivered shipment's fee is returned to the customer.
      shippingCollected: g.status === "Cancelled" ? 0 : round2(Math.max(0, Number(g.shippingFee) || 0)),
      carrierChargesAvailable: available,
      carrierFreight,
      carrierCodFee,
      carrierTotal,
      zone: pc.zone,
      appliedWeightKg: pc.appliedWeightKg,
      fetchedAt: pc.fetchedAt,
    };
  });

  const courierShippingCollected = round2(shipments.reduce((s, l) => s + l.shippingCollected, 0));
  const hasActiveCourier = groups.some((g) => g.status !== "Cancelled");
  const rawEcomCod =
    order?.ecomCodCharge !== undefined && order?.ecomCodCharge !== null
      ? Number(order.ecomCodCharge)
      : Number(order?.codCharge);
  const codChargeCollected = hasActiveCourier ? round2(Math.max(0, rawEcomCod || 0)) : 0;
  const totalCollected = round2(courierShippingCollected + codChargeCollected);
  const carrierFreight = round2(shipments.reduce((s, l) => s + l.carrierFreight, 0));
  const carrierCodFee = round2(shipments.reduce((s, l) => s + l.carrierCodFee, 0));
  const totalShippingCost = round2(carrierFreight + carrierCodFee);
  const chargesPending = shipments.some((l) => l.booked && !l.carrierChargesAvailable);
  const anyBooked = shipments.some((l) => l.booked);
  const costKnown = anyBooked && !chargesPending;

  return {
    paymentMethod: String(order?.paymentMethod || ""),
    productSubtotal: round2(order?.subtotal),
    courierShippingCollected,
    codChargeCollected,
    totalCollected,
    carrierFreight,
    carrierCodFee,
    totalShippingCost,
    difference: costKnown ? round2(totalCollected - totalShippingCost) : null,
    recoveryPercent: costKnown && totalShippingCost > 0 ? round2((totalCollected / totalShippingCost) * 100) : null,
    chargesPending,
    shipments,
  };
}
