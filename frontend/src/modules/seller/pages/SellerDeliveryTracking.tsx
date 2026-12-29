import { useState, useEffect } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  getOrders,
  getSellerCourierShipments,
  retrySellerCourierShipment,
  syncSellerCourierShipment,
  type Order,
  type GetOrdersParams,
  type SellerCourierShipmentRow,
  type SellerCourierStage,
  type SellerNotBookedReason,
} from "../../../services/api/orderService";
import { useToast } from "../../../context/ToastContext";
import { useSellerChannel } from "../../../context/SellerChannelContext";
import SellerRiderTrackingModal from "../components/SellerRiderTrackingModal";

type SortField = "orderId" | "status" | "customerName" | "deliveryBoyName";
type SortDirection = "asc" | "desc";
type CourierTab = SellerCourierStage | "all";

const COURIER_TABS: { key: CourierTab; label: string; hint: string }[] = [
  { key: "awaiting_pickup", label: "Awaiting pickup", hint: "Booked with Shiprocket; courier pickup is scheduled." },
  { key: "in_transit", label: "In transit", hint: "Picked up by the courier and on the way (includes NDR / action required)." },
  {
    key: "not_booked",
    label: "Not booked yet",
    hint: "No courier booked yet. Shiprocket books automatically once accepted and paid (or COD).",
  },
  { key: "delivered", label: "Delivered", hint: "Delivered by the courier." },
  { key: "rto", label: "RTO", hint: "Returned to origin by the courier." },
  { key: "cancelled", label: "Cancelled", hint: "Booking cancelled; no pickup." },
  { key: "test", label: "Test (mock)", hint: "Test shipping provider (MockCourier) — not a real courier." },
  { key: "all", label: "All", hint: "Every courier booking." },
];

const STAGE_BADGE: Record<SellerCourierStage, string> = {
  awaiting_pickup: "bg-amber-50 text-amber-800 border-amber-200",
  in_transit: "bg-blue-50 text-blue-800 border-blue-200",
  not_booked: "bg-neutral-100 text-neutral-700 border-neutral-300",
  delivered: "bg-emerald-50 text-emerald-800 border-emerald-200",
  rto: "bg-purple-50 text-purple-800 border-purple-200",
  cancelled: "bg-red-50 text-red-700 border-red-200",
  test: "bg-neutral-50 text-neutral-500 border-dashed border-neutral-300",
};

const STAGE_LABEL: Record<SellerCourierStage, string> = {
  awaiting_pickup: "Awaiting pickup",
  in_transit: "In transit",
  not_booked: "Not booked yet",
  delivered: "Delivered",
  rto: "RTO",
  cancelled: "Cancelled",
  test: "Test (mock)",
};

const NOT_BOOKED_REASON: Record<SellerNotBookedReason, { text: string; className: string }> = {
  awaiting_payment: { text: "Waiting for online payment", className: "text-neutral-500" },
  awaiting_seller: { text: "Waiting for acceptance", className: "text-neutral-500" },
  booking_failed: { text: "⚠️ Booking failed", className: "text-red-700 font-semibold" },
  accepted_not_booked: {
    text: "⚠️ Accepted but no courier booked — check order",
    className: "text-amber-700 font-semibold",
  },
};

const inr = (n?: number) =>
  `₹${(Number(n) || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const fmtDateTime = (d?: string) =>
  d
    ? new Date(d).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })
    : "—";

export default function SellerDeliveryTracking() {
  const navigate = useNavigate();
  const { activeChannel } = useSellerChannel();
  const isEcommerce = activeChannel === "ECOMMERCE";

  // Quick Commerce live rider tracking state
  const [trackingOrderId, setTrackingOrderId] = useState<string | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [qcLoading, setQcLoading] = useState(true);
  const [qcError, setQcError] = useState<string>("");
  const [qcSearch, setQcSearch] = useState("");
  const [debouncedQcSearch, setDebouncedQcSearch] = useState("");
  const [qcPage, setQcPage] = useState(1);
  const [qcTotalPages, setQcTotalPages] = useState(1);
  const [qcTotalEntries, setQcTotalEntries] = useState(0);
  const [entriesPerPage] = useState("10");
  const [sortField, setSortField] = useState<SortField>("orderId");
  const [sortDirection, setSortDirection] = useState<SortDirection>("desc");

  // Ecommerce Shiprocket courier shipments state (mirrors AdminCourierShipments)
  const [courierTab, setCourierTab] = useState<CourierTab>("awaiting_pickup");
  const [courierRows, setCourierRows] = useState<SellerCourierShipmentRow[]>([]);
  const [courierCounts, setCourierCounts] = useState<Partial<Record<SellerCourierStage, number>>>({});
  const [courierWarnings, setCourierWarnings] = useState(0);
  const [courierPage, setCourierPage] = useState(1);
  const [courierPages, setCourierPages] = useState(1);
  const [courierTotal, setCourierTotal] = useState(0);
  const [courierSearchInput, setCourierSearchInput] = useState("");
  const [courierSearch, setCourierSearch] = useState("");
  const [courierLoading, setCourierLoading] = useState(true);
  const [courierError, setCourierError] = useState("");

  useEffect(() => {
    const t = setTimeout(() => {
      setCourierSearch(courierSearchInput.trim());
      setCourierPage(1);
    }, 350);
    return () => clearTimeout(t);
  }, [courierSearchInput]);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedQcSearch(qcSearch.trim());
      setQcPage(1);
    }, 350);
    return () => clearTimeout(t);
  }, [qcSearch]);

  // Fetch Quick Commerce active deliveries
  useEffect(() => {
    if (isEcommerce) return;
    const fetchTrackingOrders = async () => {
      setQcLoading(true);
      setQcError("");
      try {
        const params: GetOrdersParams = {
          page: qcPage,
          limit: parseInt(entriesPerPage),
          status: "Tracking",
          channel: activeChannel,
          sortBy: sortField,
          sortOrder: sortDirection,
        };
        if (debouncedQcSearch) params.search = debouncedQcSearch;

        const response = await getOrders(params);
        if (response.success && response.data) {
          setOrders(response.data);
          setQcTotalPages(Math.max(1, response.pagination?.pages || 1));
          setQcTotalEntries(response.pagination?.total ?? response.data.length);
        } else {
          setQcError(response.message || "Failed to fetch tracking data");
        }
      } catch (err: any) {
        setQcError(err.response?.data?.message || err.message || "Failed to fetch tracking data");
      } finally {
        setQcLoading(false);
      }
    };

    fetchTrackingOrders();
  }, [isEcommerce, activeChannel, debouncedQcSearch, qcPage, sortField, sortDirection, entriesPerPage]);

  useEffect(() => {
    setQcPage(1);
  }, [activeChannel]);

  // Fetch Ecommerce Shiprocket shipments
  const { showToast } = useToast();
  const [courierRefreshTick, setCourierRefreshTick] = useState(0);
  const [courierActionKey, setCourierActionKey] = useState<string | null>(null);

  const handleRetryBooking = async (row: SellerCourierShipmentRow) => {
    const key = `retry-${row.orderId}-${row.groupId}`;
    setCourierActionKey(key);
    try {
      const res = await retrySellerCourierShipment(row.orderId, row.groupId);
      if (res.success) {
        showToast(res.message || "Shiprocket booking retried", "success");
        setCourierRefreshTick((t) => t + 1);
      } else {
        showToast(res.message || "Failed to retry booking", "error");
      }
    } catch (err: any) {
      showToast(err.response?.data?.message || err.message || "Failed to retry booking", "error");
    } finally {
      setCourierActionKey(null);
    }
  };

  const handleSyncOrCancel = async (row: SellerCourierShipmentRow) => {
    const key = `sync-${row.orderId}-${row.groupId}`;
    setCourierActionKey(key);
    try {
      const res = await syncSellerCourierShipment(row.orderId, row.groupId);
      if (res.success) {
        showToast(res.message || "Shipment synced with Shiprocket", "success");
        setCourierRefreshTick((t) => t + 1);
      } else {
        showToast(res.message || "Failed to sync with Shiprocket", "error");
      }
    } catch (err: any) {
      showToast(err.response?.data?.message || err.message || "Failed to sync with Shiprocket", "error");
    } finally {
      setCourierActionKey(null);
    }
  };

  useEffect(() => {
    if (!isEcommerce) return;
    const fetchCourierShipments = async () => {
      setCourierLoading(true);
      setCourierError("");
      try {
        const res = await getSellerCourierShipments({
          stage: courierTab,
          page: courierPage,
          limit: 20,
          search: courierSearch || undefined,
        });
        if (res.success && res.data) {
          setCourierRows(res.data.rows);
          setCourierCounts(res.data.counts);
          setCourierWarnings(res.data.warnings);
          setCourierPages(res.data.pagination.pages);
          setCourierTotal(res.data.pagination.total);
        } else {
          setCourierError(res.message || "Failed to load courier shipments");
        }
      } catch (err: any) {
        setCourierError(err.response?.data?.message || err.message || "Failed to load courier shipments");
      } finally {
        setCourierLoading(false);
      }
    };

    fetchCourierShipments();
  }, [isEcommerce, courierTab, courierPage, courierSearch, courierRefreshTick]);

  const handleSort = (field: SortField) => {
    if (sortField === field) {
      setSortDirection(sortDirection === "asc" ? "desc" : "asc");
    } else {
      setSortField(field);
      setSortDirection("asc");
    }
    setQcPage(1);
  };

  if (isEcommerce) {
    const allCount = Object.values(courierCounts).reduce((s, n) => s + (n || 0), 0);
    const activeHint = COURIER_TABS.find((t) => t.key === courierTab)?.hint;

    return (
      <div className="p-4 sm:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-2xl font-bold text-neutral-900">Courier Shipments</h1>
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-blue-100 text-blue-800 border border-blue-200">
                <span>📦</span> Ecommerce
              </span>
            </div>
            <p className="text-sm text-neutral-600 mt-1">
              Track every Shiprocket booking for your orders. <strong>Awaiting pickup</strong> means a courier pickup is scheduled.
            </p>
          </div>
          <input
            className="border border-neutral-300 rounded-lg px-3 py-2 text-sm w-full sm:w-72"
            placeholder="Search order no., AWB, Shiprocket ID, customer"
            value={courierSearchInput}
            onChange={(e) => setCourierSearchInput(e.target.value)}
          />
        </div>

        {courierWarnings > 0 && (
          <div className="bg-red-50 border border-red-200 text-red-800 rounded-lg p-3 text-sm">
            ⚠️ <strong>{courierWarnings}</strong> shipment(s) are cancelled/rejected in the app while still live at Shiprocket — contact Admin or cancel in Shiprocket dashboard.
          </div>
        )}

        {courierError && (
          <div className="bg-red-50 border border-red-200 text-red-700 rounded-lg p-3 text-sm">
            {courierError}
          </div>
        )}

        <div className="flex flex-wrap gap-2">
          {COURIER_TABS.map((t) => {
            const n = t.key === "all" ? allCount : courierCounts[t.key as SellerCourierStage] || 0;
            const active = courierTab === t.key;
            return (
              <button
                key={t.key}
                onClick={() => {
                  setCourierTab(t.key);
                  setCourierPage(1);
                }}
                className={`px-3 py-1.5 rounded-lg text-sm font-medium border flex items-center gap-2 ${
                  active ? "bg-teal-600 text-white border-teal-600" : "bg-white text-neutral-700 border-neutral-300 hover:bg-neutral-50"
                }`}
              >
                {t.label}
                <span
                  className={`text-xs px-1.5 rounded-full ${
                    active
                      ? "bg-white/20"
                      : t.key === "awaiting_pickup" && n > 0
                        ? "bg-amber-100 text-amber-800"
                        : "bg-neutral-100 text-neutral-600"
                  }`}
                >
                  {n}
                </span>
              </button>
            );
          })}
        </div>
        {activeHint && <p className="text-xs text-neutral-500 -mt-2">{activeHint}</p>}

        <div className="bg-white border border-neutral-200 rounded-lg overflow-x-auto">
          {courierLoading ? (
            <div className="p-10 text-center text-neutral-500">Loading courier shipments…</div>
          ) : (
            <table className="w-full text-sm">
              <thead className="bg-neutral-50 text-xs uppercase text-neutral-600">
                <tr>
                  <th className="text-left p-3">Order</th>
                  <th className="text-left p-3">Customer</th>
                  <th className="text-left p-3">Courier / AWB</th>
                  <th className="text-left p-3">Shipment status</th>
                  <th className="text-right p-3">Amount</th>
                  <th className="text-right p-3">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {courierRows.map((r) => (
                  <tr key={`${r.orderId}-${r.groupId}`} className="align-top hover:bg-neutral-50/60">
                    <td className="p-3">
                      <Link to={`/seller/orders/${r.orderId}`} className="font-mono text-xs font-semibold text-teal-700 hover:underline">
                        {r.orderNumber}
                      </Link>
                      <div className="text-xs text-neutral-500 mt-0.5">{fmtDateTime(r.createdAt)}</div>
                      <div className="text-xs text-neutral-500">Order: {r.orderStatus}</div>
                    </td>
                    <td className="p-3">
                      <div className="text-neutral-800">{r.customerName || "—"}</div>
                      <div className="text-xs text-neutral-500">{r.customerPhone || ""}</div>
                    </td>
                    <td className="p-3">
                      <div className="text-neutral-800">{r.carrier || "—"}</div>
                      {r.awbNumber ? (
                        <a
                          href={r.trackingUrl || `https://shiprocket.co/tracking/${r.awbNumber}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="font-mono text-xs text-blue-700 hover:underline"
                        >
                          {r.awbNumber}
                        </a>
                      ) : (
                        <div className="text-xs text-neutral-400">No AWB</div>
                      )}
                      {r.externalOrderId && <div className="text-[11px] text-neutral-500">Shiprocket #{r.externalOrderId}</div>}
                    </td>
                    <td className="p-3">
                      <span className={`inline-block text-xs font-semibold px-2 py-0.5 rounded border ${STAGE_BADGE[r.stage]}`}>
                        {STAGE_LABEL[r.stage]}
                      </span>
                      {r.notBookedReason ? (
                        <div className={`text-[11px] mt-1 ${NOT_BOOKED_REASON[r.notBookedReason].className}`}>
                          {NOT_BOOKED_REASON[r.notBookedReason].text}
                        </div>
                      ) : (
                        r.carrierStatus && (
                          <div className="text-[11px] text-neutral-500 mt-1">Courier status: {r.carrierStatus}</div>
                        )
                      )}
                      {r.orderClosedButShipmentLive && (
                        <div className="text-[11px] font-semibold text-red-700 mt-1">
                          ⚠️ Order {r.orderStatus.toLowerCase()} — cancel in Shiprocket
                        </div>
                      )}
                      {r.courierCancelFailed && (
                        <div className="text-[11px] font-semibold text-red-700 mt-1 max-w-xs">
                          ⚠️ Could not cancel at Shiprocket ({fmtDateTime(r.cancelRequestFailedAt)})
                          {r.cancelRequestError && (
                            <span className="block font-normal text-red-600">{r.cancelRequestError}</span>
                          )}
                        </div>
                      )}
                      {r.lastError && <div className="text-[11px] text-red-600 mt-1 max-w-xs">{r.lastError}</div>}
                    </td>
                    <td className="p-3 text-right">
                      <div className="font-semibold">{inr(r.total)}</div>
                      <div className="text-xs text-neutral-500">
                        {r.paymentMethod}
                        {r.codAmount ? ` · COD ${inr(r.codAmount)}` : ""}
                      </div>
                    </td>
                    <td className="p-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center justify-end gap-2">
                        {r.stage === "not_booked" &&
                          (r.notBookedReason === "booking_failed" || r.notBookedReason === "accepted_not_booked") && (
                            <button
                              type="button"
                              onClick={() => handleRetryBooking(r)}
                              disabled={courierActionKey === `retry-${r.orderId}-${r.groupId}`}
                              className="px-2 py-1 rounded bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white text-[11px] font-semibold cursor-pointer"
                            >
                              {courierActionKey === `retry-${r.orderId}-${r.groupId}` ? "Retrying…" : "Retry Booking"}
                            </button>
                          )}
                        {(r.orderClosedButShipmentLive || r.courierCancelFailed) && (
                          <button
                            type="button"
                            onClick={() => handleSyncOrCancel(r)}
                            disabled={courierActionKey === `sync-${r.orderId}-${r.groupId}`}
                            className="px-2 py-1 rounded bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-[11px] font-semibold cursor-pointer"
                          >
                            {courierActionKey === `sync-${r.orderId}-${r.groupId}`
                              ? "Syncing…"
                              : "Cancel / Sync in Shiprocket"}
                          </button>
                        )}
                        <button
                          onClick={() => navigate(`/seller/orders/${r.orderId}`)}
                          className="text-teal-700 hover:text-teal-900 text-xs font-semibold cursor-pointer"
                        >
                          View Details
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
                {courierRows.length === 0 && (
                  <tr>
                    <td colSpan={6} className="p-10 text-center text-neutral-500">
                      Nothing in "{COURIER_TABS.find((t) => t.key === courierTab)?.label}".
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          )}
        </div>

        <div className="flex items-center justify-between text-xs text-neutral-600">
          <span>
            {courierTotal} shipment(s) · Page {courierPage} of {courierPages}
          </span>
          <div className="flex gap-2">
            <button
              disabled={courierPage <= 1}
              onClick={() => setCourierPage((p) => p - 1)}
              className="px-3 py-1 border rounded disabled:opacity-40"
            >
              Prev
            </button>
            <button
              disabled={courierPage >= courierPages}
              onClick={() => setCourierPage((p) => p + 1)}
              className="px-3 py-1 border rounded disabled:opacity-40"
            >
              Next
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Quick Commerce Live Delivery Tracking (with 🛵 Track Map Modal, matching Admin)
  return (
    <div className="p-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-6">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold text-gray-800">Delivery Tracking</h1>
            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
              <span>⚡</span> Quick Commerce
            </span>
          </div>
          <p className="text-sm text-gray-500 mt-1">
            Live rider assignment and GPS tracking for local express orders
          </p>
        </div>
      </div>

      <div className="bg-white rounded-lg shadow overflow-hidden">
        <div className="p-4 border-b border-gray-200 flex flex-wrap gap-4 justify-between items-center">
          <div className="relative">
            <input
              type="text"
              placeholder="Search by Order ID, Customer..."
              className="pl-10 pr-4 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500"
              value={qcSearch}
              onChange={(e) => setQcSearch(e.target.value)}
            />
            <svg
              className="absolute left-3 top-2.5 h-5 w-5 text-gray-400"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth="2"
                d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"
              />
            </svg>
          </div>
          {qcError && <p className="text-sm text-red-600">{qcError}</p>}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead className="bg-gray-50">
              <tr>
                <th
                  className="px-6 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider cursor-pointer hover:bg-gray-100"
                  onClick={() => handleSort("orderId")}>
                  Order ID {sortField === "orderId" && (sortDirection === "asc" ? "↑" : "↓")}
                </th>
                <th className="px-6 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">
                  Order Date & Time
                </th>
                <th
                  className="px-6 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider cursor-pointer hover:bg-gray-100"
                  onClick={() => handleSort("customerName")}>
                  Customer {sortField === "customerName" && (sortDirection === "asc" ? "↑" : "↓")}
                </th>
                <th className="px-6 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">
                  Customer Phone
                </th>
                <th
                  className="px-6 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider cursor-pointer hover:bg-gray-100"
                  onClick={() => handleSort("deliveryBoyName")}>
                  Delivery Boy {sortField === "deliveryBoyName" && (sortDirection === "asc" ? "↑" : "↓")}
                </th>
                <th className="px-6 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">
                  Delivery Boy Phone
                </th>
                <th
                  className="px-6 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider cursor-pointer hover:bg-gray-100"
                  onClick={() => handleSort("status")}>
                  Status {sortField === "status" && (sortDirection === "asc" ? "↑" : "↓")}
                </th>
                <th className="px-6 py-3 text-xs font-medium text-gray-500 uppercase tracking-wider">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-200">
              {qcLoading ? (
                <tr>
                  <td colSpan={8} className="px-6 py-10 text-center text-gray-500">
                    Loading tracking data...
                  </td>
                </tr>
              ) : orders.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-6 py-10 text-center text-gray-500">
                    No active local deliveries found.
                  </td>
                </tr>
              ) : (
                orders.map((order) => (
                  <tr key={order.id} className="hover:bg-gray-50">
                    <td className="px-6 py-4 whitespace-nowrap font-medium text-teal-700 font-mono">
                      #{order.orderId}
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                      {order.orderDate}
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-sm font-medium text-gray-900">
                      {order.customerName || "N/A"}
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                      {order.customerPhone || "N/A"}
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      <span className="font-medium text-gray-900 text-sm">
                        {order.deliveryBoyName || "Not Assigned"}
                      </span>
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                      {order.deliveryBoyPhone || "N/A"}
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      <span
                        className={`px-2.5 py-1 text-xs font-semibold rounded-full ${
                          order.status === "Delivered"
                            ? "bg-green-100 text-green-800"
                            : order.status === "On the way" || order.status === "Shipped"
                              ? "bg-blue-100 text-blue-800"
                              : order.status === "Out for Delivery"
                                ? "bg-purple-100 text-purple-800"
                                : "bg-yellow-100 text-yellow-800"
                        }`}>
                        {order.status}
                      </span>
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-sm font-medium">
                      <div className="flex items-center gap-3">
                        <button
                          onClick={() => setTrackingOrderId(order.id)}
                          className="px-2.5 py-1 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold cursor-pointer">
                          🛵 Track
                        </button>
                        <button
                          onClick={() => navigate(`/seller/orders/${order.id}`)}
                          className="text-teal-600 hover:text-teal-900 font-semibold">
                          View Details
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="p-4 border-t border-gray-200 flex justify-between items-center">
          <span className="text-sm text-gray-500">
            Showing {orders.length} of {qcTotalEntries} active deliveries · Page {qcPage} of {qcTotalPages}
          </span>
          <div className="flex gap-2">
            <button
              disabled={qcPage <= 1}
              onClick={() => setQcPage((prev) => Math.max(1, prev - 1))}
              className="px-3 py-1 border rounded disabled:opacity-50 hover:bg-gray-50 text-sm">
              Previous
            </button>
            <button
              disabled={qcPage >= qcTotalPages}
              onClick={() => setQcPage((prev) => Math.min(qcTotalPages, prev + 1))}
              className="px-3 py-1 border rounded disabled:opacity-50 hover:bg-gray-50 text-sm">
              Next
            </button>
          </div>
        </div>
      </div>

      {trackingOrderId && (
        <SellerRiderTrackingModal orderId={trackingOrderId} onClose={() => setTrackingOrderId(null)} />
      )}
    </div>
  );
}
