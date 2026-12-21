import { useEffect, useState } from 'react';
import {
  getOrderShippingRecovery,
  refreshOrderShippingRecovery,
  type ShippingRecovery,
} from '../../../services/api/admin/adminOrderService';
import { useToast } from '../../../context/ToastContext';

const money = (n: number) => `₹${(Number(n) || 0).toFixed(2)}`;

/**
 * Admin order details: courier shipping cost recovery — what the customer paid for shipping +
 * COD charge versus what Shiprocket charges (freight + COD fee). Computed by the backend.
 */
export default function ShippingRecoveryCard({ orderId }: { orderId: string }) {
  const { showToast } = useToast();
  const [data, setData] = useState<ShippingRecovery | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    getOrderShippingRecovery(orderId)
      .then((res) => {
        if (!cancelled && res?.success) setData(res.data);
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [orderId]);

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      const res = await refreshOrderShippingRecovery(orderId);
      if (res?.success) {
        setData(res.data);
        showToast(res.message || 'Shiprocket charges refreshed', 'success');
      } else {
        showToast(res?.message || 'Could not refresh Shiprocket charges', 'error');
      }
    } catch (e: unknown) {
      const message = (e as { response?: { data?: { message?: string } } })?.response?.data?.message;
      showToast(message || 'Could not refresh Shiprocket charges', 'error');
    } finally {
      setRefreshing(false);
    }
  };

  // Only orders with courier (Shiprocket) shipments
  if (loading || !data || data.shipments.length === 0) return null;

  const diff = data.difference;
  const anyBooked = data.shipments.some((s) => s.booked);

  return (
    <div className="bg-white rounded-xl shadow-sm border border-indigo-100 p-6 space-y-4">
      <div className="flex items-center justify-between border-b pb-2">
        <h2 className="text-base font-bold text-neutral-900 flex items-center gap-2">
          <span>🚚</span> Shipping Cost Recovery
        </h2>
        {anyBooked && (
          <button
            type="button"
            onClick={handleRefresh}
            disabled={refreshing}
            className="text-xs font-semibold text-indigo-700 hover:text-indigo-900 disabled:opacity-50"
          >
            {refreshing ? 'Refreshing…' : 'Refresh Shiprocket charges'}
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
        <div className="bg-neutral-50 p-3 rounded-lg border border-neutral-200 space-y-1.5">
          <p className="font-bold text-neutral-600 uppercase tracking-wider mb-1">Collected from customer</p>
          <div className="flex justify-between text-neutral-700">
            <span>Product subtotal:</span>
            <span className="font-semibold">{money(data.productSubtotal)}</span>
          </div>
          <div className="flex justify-between text-neutral-700">
            <span>Courier shipping:</span>
            <span className="font-semibold">{money(data.courierShippingCollected)}</span>
          </div>
          <div className="flex justify-between text-neutral-700">
            <span>COD charge:</span>
            <span className="font-semibold">{money(data.codChargeCollected)}</span>
          </div>
          <div className="border-t border-neutral-300 pt-1 flex justify-between font-bold text-neutral-900">
            <span>Shipping-related collected:</span>
            <span>{money(data.totalCollected)}</span>
          </div>
        </div>

        <div className="bg-neutral-50 p-3 rounded-lg border border-neutral-200 space-y-1.5">
          <p className="font-bold text-neutral-600 uppercase tracking-wider mb-1">Charged by Shiprocket</p>
          <div className="flex justify-between text-neutral-700">
            <span>Freight:</span>
            <span className="font-semibold">{data.chargesPending && data.carrierFreight === 0 ? '—' : money(data.carrierFreight)}</span>
          </div>
          <div className="flex justify-between text-neutral-700">
            <span>COD fee:</span>
            <span className="font-semibold">{data.chargesPending && data.carrierCodFee === 0 ? '—' : money(data.carrierCodFee)}</span>
          </div>
          <div className="border-t border-neutral-300 pt-1 flex justify-between font-bold text-neutral-900">
            <span>Total shipping cost:</span>
            <span>{data.chargesPending && data.totalShippingCost === 0 ? '—' : money(data.totalShippingCost)}</span>
          </div>
          {data.chargesPending && (
            <p className="text-[11px] text-amber-700">
              Shiprocket charges not available yet for {data.shipments.filter((s) => s.booked && !s.carrierChargesAvailable).length} shipment(s). Use “Refresh Shiprocket charges”.
            </p>
          )}
          {!anyBooked && <p className="text-[11px] text-neutral-500">Not booked with Shiprocket yet.</p>}
        </div>
      </div>

      {diff !== null && (
        <div className={`p-3 rounded-lg border text-xs ${diff < 0 ? 'bg-red-50 border-red-200' : 'bg-emerald-50 border-emerald-200'}`}>
          <div className="flex justify-between font-bold">
            <span className={diff < 0 ? 'text-red-800' : 'text-emerald-800'}>
              {diff < 0 ? 'Shipping loss (platform pays):' : 'Shipping surplus:'}
            </span>
            <span className={diff < 0 ? 'text-red-800' : 'text-emerald-800'}>
              {diff < 0 ? '−' : '+'}{money(Math.abs(diff))}
            </span>
          </div>
          {data.recoveryPercent !== null && (
            <p className={`mt-1 ${diff < 0 ? 'text-red-700' : 'text-emerald-700'}`}>
              Cost recovery: {data.recoveryPercent.toFixed(0)}% of Shiprocket's charges were paid by the customer.
            </p>
          )}
        </div>
      )}

      {data.shipments.length > 1 && (
        <div className="text-[11px] text-neutral-600 space-y-1">
          {data.shipments.map((s) => (
            <div key={s.groupId} className="flex justify-between">
              <span>{s.courierName || 'Shipment'}{s.awbNumber ? ` · AWB ${s.awbNumber}` : ''}</span>
              <span>
                collected {money(s.shippingCollected)} · cost {s.carrierChargesAvailable ? money(s.carrierTotal) : '—'}
              </span>
            </div>
          ))}
        </div>
      )}

      <p className="text-[11px] text-neutral-500">
        Shiprocket's figures are what it reported at booking. The final invoice can change if Shiprocket re-weighs the parcel
        (weight discrepancy) or the shipment returns (RTO).
      </p>
    </div>
  );
}
