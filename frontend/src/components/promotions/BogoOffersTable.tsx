import { bogoLabel, type PromotionOffer } from "../../services/api/promotionService";

interface Props {
  offers: PromotionOffer[];
  loading: boolean;
  error?: string | null;
  /** Admin sees the owner column; seller-owned offers are toggle-only for admin. */
  mode: "admin" | "seller";
  onToggle: (offer: PromotionOffer) => void;
  onEdit?: (offer: PromotionOffer) => void;
  onDelete: (offer: PromotionOffer) => void;
}

const fmtDate = (v?: string) => (v ? new Date(v).toLocaleDateString() : "—");
const money = (n?: number) => `₹${(Number(n) || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

const statusOf = (o: PromotionOffer): { text: string; cls: string } => {
  const now = new Date();
  const end = new Date(o.endDate);
  end.setHours(23, 59, 59, 999);
  if (!o.isActive) return { text: "Inactive", cls: "bg-gray-100 text-gray-700" };
  if (end < now) return { text: "Expired", cls: "bg-orange-100 text-orange-800" };
  if (new Date(o.startDate) > now) return { text: "Scheduled", cls: "bg-blue-100 text-blue-800" };
  if (o.usageLimit && o.usageCount >= o.usageLimit) return { text: "Limit reached", cls: "bg-orange-100 text-orange-800" };
  return { text: "Live", cls: "bg-teal-100 text-teal-800" };
};

const scopeText = (ids: any[] | undefined, cats: any[] | undefined) => {
  const p = (ids || []).map((x: any) => (typeof x === "string" ? "product" : x.productName)).filter(Boolean);
  const c = (cats || []).map((x: any) => (typeof x === "string" ? "category" : x.name)).filter(Boolean);
  const parts = [...p, ...c];
  if (parts.length === 0) return null;
  return parts.length > 2 ? `${parts.slice(0, 2).join(", ")} +${parts.length - 2}` : parts.join(", ");
};

export default function BogoOffersTable({ offers, loading, error, mode, onToggle, onEdit, onDelete }: Props) {
  const cols = mode === "admin" ? 9 : 8;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left border-collapse">
        <thead>
          <tr className="bg-neutral-50 text-xs font-bold text-neutral-800 border-b border-neutral-200">
            <th className="p-4">Offer</th>
            <th className="p-4">Rule</th>
            <th className="p-4">Applies to</th>
            {mode === "admin" && <th className="p-4">Owner / Funded by</th>}
            <th className="p-4">Validity</th>
            <th className="p-4">Uses</th>
            <th className="p-4">Orders / Discount given</th>
            <th className="p-4">Status</th>
            <th className="p-4">Action</th>
          </tr>
        </thead>
        <tbody>
          {loading ? (
            <tr><td colSpan={cols} className="p-8 text-center text-neutral-400">Loading offers...</td></tr>
          ) : error ? (
            <tr><td colSpan={cols} className="p-8 text-center text-red-600">{error}</td></tr>
          ) : offers.length === 0 ? (
            <tr><td colSpan={cols} className="p-8 text-center text-neutral-400">No Buy X Get Y offers yet.</td></tr>
          ) : (
            offers.map((o) => {
              const st = statusOf(o);
              const buyScope = scopeText(o.bogo?.buyProductIds, o.bogo?.buyCategoryIds);
              const getScope = scopeText(o.bogo?.getProductIds, o.bogo?.getCategoryIds);
              const sellerOwned = o.ownerType === "Seller";
              const canEdit = Boolean(onEdit) && (mode === "seller" || !sellerOwned);
              const sellerName = typeof o.seller === "object" && o.seller ? o.seller.storeName || o.seller.sellerName : "";
              return (
                <tr key={o._id} className="hover:bg-neutral-50 transition-colors text-sm text-neutral-700 border-b border-neutral-200 align-top">
                  <td className="p-4">
                    <div className="font-medium text-neutral-900">{o.title || "Untitled offer"}</div>
                    <div className="text-xs text-neutral-500">{o.code}</div>
                  </td>
                  <td className="p-4">
                    <span className="inline-block px-2 py-0.5 rounded bg-rose-600 text-white text-[11px] font-bold tracking-wide whitespace-nowrap">
                      {bogoLabel(o.bogo?.buyQuantity, o.bogo?.getQuantity, o.bogo?.freeDiscountPercent, o.bogo?.freeWeightGrams)}
                    </span>
                    {o.bogo?.sameProductOnly && <div className="text-xs text-neutral-500 mt-1">Same product only</div>}
                    {o.minimumPurchase ? <div className="text-xs text-neutral-500 mt-1">Min {money(o.minimumPurchase)}</div> : null}
                    {o.maximumDiscount ? <div className="text-xs text-neutral-500">Max {money(o.maximumDiscount)}</div> : null}
                  </td>
                  <td className="p-4 text-xs">
                    <div><span className="text-neutral-500">Buy:</span> {buyScope || (sellerOwned || mode === "seller" ? "All seller products" : "All products")}</div>
                    <div><span className="text-neutral-500">Free:</span> {getScope || "Same as buy items"}</div>
                  </td>
                  {mode === "admin" && (
                    <td className="p-4 text-xs">
                      {sellerOwned ? (
                        <>
                          <div className="font-medium">{sellerName || "Seller"}</div>
                          <div className="text-neutral-500">Seller-funded</div>
                        </>
                      ) : (
                        <>
                          <div className="font-medium">Admin</div>
                          <div className="text-neutral-500">Platform-funded</div>
                        </>
                      )}
                    </td>
                  )}
                  <td className="p-4 text-xs whitespace-nowrap">
                    {fmtDate(o.startDate)} – {fmtDate(o.endDate)}
                  </td>
                  <td className="p-4 text-xs whitespace-nowrap">
                    {o.usageCount || 0}{o.usageLimit ? ` / ${o.usageLimit}` : ""}
                    {o.usageLimitPerUser ? <div className="text-neutral-500">{o.usageLimitPerUser} per customer</div> : null}
                  </td>
                  <td className="p-4 text-xs whitespace-nowrap">
                    {o.stats ? (
                      <>
                        <div>{o.stats.orders} orders</div>
                        <div className="text-neutral-500">{money(o.stats.discount)} · {o.stats.freeUnits} free units</div>
                      </>
                    ) : "—"}
                  </td>
                  <td className="p-4">
                    <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${st.cls}`}>{st.text}</span>
                  </td>
                  <td className="p-4">
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => onToggle(o)}
                        className={`px-2.5 py-1.5 rounded text-xs font-medium border ${o.isActive ? "border-neutral-300 text-neutral-700 hover:bg-neutral-100" : "border-teal-600 text-teal-700 hover:bg-teal-50"}`}>
                        {o.isActive ? "Deactivate" : "Activate"}
                      </button>
                      {canEdit && (
                        <button onClick={() => onEdit!(o)} className="px-2.5 py-1.5 rounded text-xs font-medium border border-blue-600 text-blue-700 hover:bg-blue-50">
                          Edit
                        </button>
                      )}
                      <button onClick={() => onDelete(o)} className="px-2.5 py-1.5 rounded text-xs font-medium bg-red-600 hover:bg-red-700 text-white">
                        Delete
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );
}
