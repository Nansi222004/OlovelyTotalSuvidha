/**
 * Trip distance of a quick-commerce order: the ROAD distance from the pickup point (seller /
 * warehouse) to the customer, measured at checkout and stored as Order.deliveryDistanceKm.
 * It is the distance the delivery charge and the partner's pay are based on (same number the
 * admin order page shows). Not the live "km from customer" GPS distance in the rider app.
 */
export function orderTripDistanceKm(order: any): number | null {
  const raw = order?.deliveryDistanceKm;
  if (raw === null || raw === undefined || raw === "") return null;
  const km = Number(raw);
  return Number.isFinite(km) && km >= 0 ? Math.round(km * 100) / 100 : null;
}

/** "3.21 km" (2 decimals, like the admin order page), or null when no distance was recorded. */
export function formatTripDistance(km: number | null | undefined): string | null {
  return km === null || km === undefined || !Number.isFinite(Number(km)) ? null : `${Number(km).toFixed(2)} km`;
}
