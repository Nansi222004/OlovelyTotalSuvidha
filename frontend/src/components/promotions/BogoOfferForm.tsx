import { useEffect, useMemo, useRef, useState } from "react";
import {
  bogoLabel,
  type PromotionInput,
  type PromotionOffer,
} from "../../services/api/promotionService";

export interface PickerOption {
  id: string;
  name: string;
  image?: string;
}

interface Props {
  /** Admin offers are platform-funded; seller offers are seller-funded. */
  mode: "admin" | "seller";
  /** When set, the form edits this offer. */
  initial?: PromotionOffer | null;
  searchProducts: (query: string) => Promise<PickerOption[]>;
  loadCategories: () => Promise<PickerOption[]>;
  onSubmit: (input: PromotionInput) => Promise<void>;
  onCancel?: () => void;
  submitting?: boolean;
}

const today = () => new Date().toISOString().split("T")[0];
const dateOnly = (v?: string) => (v ? new Date(v).toISOString().split("T")[0] : "");
const optionsFrom = (list: any[] | undefined): PickerOption[] =>
  (list || []).map((v: any) =>
    typeof v === "string"
      ? { id: v, name: v }
      : { id: v._id, name: v.productName || v.name || v._id, image: v.mainImage },
  );

const inputCls =
  "w-full px-3 py-2 border border-neutral-300 rounded focus:ring-2 focus:ring-teal-500 focus:border-teal-500 outline-none bg-white text-sm";
const labelCls = "block text-sm font-medium text-neutral-700 mb-1.5";

function ProductPicker({
  label,
  hint,
  value,
  onChange,
  search,
}: {
  label: string;
  hint: string;
  value: PickerOption[];
  onChange: (v: PickerOption[]) => void;
  search: (q: string) => Promise<PickerOption[]>;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<PickerOption[]>([]);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!open) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(async () => {
      setBusy(true);
      try {
        setResults(await search(query.trim()));
      } catch {
        setResults([]);
      } finally {
        setBusy(false);
      }
    }, 300);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [query, open, search]);

  const selected = new Set(value.map((v) => v.id));
  return (
    <div className="relative">
      <label className={labelCls}>{label}</label>
      {value.length > 0 && (
        <div className="flex flex-wrap gap-1.5 mb-2">
          {value.map((p) => (
            <span key={p.id} className="inline-flex items-center gap-1 bg-teal-50 text-teal-800 border border-teal-200 rounded-full pl-2.5 pr-1 py-0.5 text-xs">
              {p.name}
              <button type="button" className="w-4 h-4 rounded-full hover:bg-teal-200" aria-label={`Remove ${p.name}`} onClick={() => onChange(value.filter((x) => x.id !== p.id))}>
                ×
              </button>
            </span>
          ))}
        </div>
      )}
      <input
        className={inputCls}
        placeholder="Search products by name…"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
      />
      <p className="text-xs text-neutral-500 mt-1">{hint}</p>
      {open && (
        <div className="absolute z-20 left-0 right-0 mt-1 max-h-56 overflow-y-auto bg-white border border-neutral-200 rounded shadow-lg">
          {busy ? (
            <div className="p-3 text-xs text-neutral-500">Searching…</div>
          ) : results.length === 0 ? (
            <div className="p-3 text-xs text-neutral-500">No products found</div>
          ) : (
            results.map((r) => (
              <button
                type="button"
                key={r.id}
                disabled={selected.has(r.id)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onChange([...value, r])}
                className="w-full flex items-center gap-2 px-3 py-2 text-left text-sm hover:bg-neutral-50 disabled:opacity-40">
                {r.image ? <img src={r.image} alt="" className="w-7 h-7 rounded object-cover" /> : <span className="w-7 h-7 rounded bg-neutral-100" />}
                <span className="truncate">{r.name}</span>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}

function CategoryPicker({
  label,
  hint,
  value,
  onChange,
  options,
}: {
  label: string;
  hint: string;
  value: PickerOption[];
  onChange: (v: PickerOption[]) => void;
  options: PickerOption[];
}) {
  const selected = new Set(value.map((v) => v.id));
  return (
    <div>
      <label className={labelCls}>{label}</label>
      {value.length > 0 && (
        <div className="flex flex-wrap gap-1.5 mb-2">
          {value.map((c) => (
            <span key={c.id} className="inline-flex items-center gap-1 bg-indigo-50 text-indigo-800 border border-indigo-200 rounded-full pl-2.5 pr-1 py-0.5 text-xs">
              {c.name}
              <button type="button" className="w-4 h-4 rounded-full hover:bg-indigo-200" aria-label={`Remove ${c.name}`} onClick={() => onChange(value.filter((x) => x.id !== c.id))}>
                ×
              </button>
            </span>
          ))}
        </div>
      )}
      <select
        className={inputCls}
        value=""
        onChange={(e) => {
          const opt = options.find((o) => o.id === e.target.value);
          if (opt && !selected.has(opt.id)) onChange([...value, opt]);
        }}>
        <option value="">Add a category…</option>
        {options.map((o) => (
          <option key={o.id} value={o.id} disabled={selected.has(o.id)}>
            {o.name}
          </option>
        ))}
      </select>
      <p className="text-xs text-neutral-500 mt-1">{hint}</p>
    </div>
  );
}

export default function BogoOfferForm({ mode, initial, searchProducts, loadCategories, onSubmit, onCancel, submitting }: Props) {
  const [title, setTitle] = useState(initial?.title || "");
  const [description, setDescription] = useState(initial?.description || "");
  const [buyQuantity, setBuyQuantity] = useState(String(initial?.bogo?.buyQuantity ?? 1));
  const [rewardMode, setRewardMode] = useState<"units" | "weight">(
    Number(initial?.bogo?.freeWeightGrams) >= 50 ? "weight" : "units",
  );
  const [getQuantity, setGetQuantity] = useState(String(initial?.bogo?.getQuantity ?? 1));
  const [freeWeightGrams, setFreeWeightGrams] = useState(
    String(Number(initial?.bogo?.freeWeightGrams) >= 50 ? initial?.bogo?.freeWeightGrams : 50),
  );
  const [freePct, setFreePct] = useState(String(initial?.bogo?.freeDiscountPercent ?? 100));
  const [buyProducts, setBuyProducts] = useState<PickerOption[]>(optionsFrom(initial?.bogo?.buyProductIds as any[]));
  const [getProducts, setGetProducts] = useState<PickerOption[]>(optionsFrom(initial?.bogo?.getProductIds as any[]));
  const [buyCategories, setBuyCategories] = useState<PickerOption[]>(optionsFrom(initial?.bogo?.buyCategoryIds as any[]));
  const [getCategories, setGetCategories] = useState<PickerOption[]>(optionsFrom(initial?.bogo?.getCategoryIds as any[]));
  const [sameProductOnly, setSameProductOnly] = useState(Boolean(initial?.bogo?.sameProductOnly));
  const [minimumPurchase, setMinimumPurchase] = useState(initial?.minimumPurchase != null ? String(initial.minimumPurchase) : "");
  const [maximumDiscount, setMaximumDiscount] = useState(initial?.maximumDiscount != null ? String(initial.maximumDiscount) : "");
  const [startDate, setStartDate] = useState(dateOnly(initial?.startDate) || today());
  const [endDate, setEndDate] = useState(dateOnly(initial?.endDate));
  const [usageLimit, setUsageLimit] = useState(initial?.usageLimit != null ? String(initial.usageLimit) : "");
  const [usageLimitPerUser, setUsageLimitPerUser] = useState(initial?.usageLimitPerUser != null ? String(initial.usageLimitPerUser) : "");
  const [priority, setPriority] = useState(String(initial?.priority ?? 100));
  const [isActive, setIsActive] = useState(initial ? initial.isActive : true);
  const [categories, setCategories] = useState<PickerOption[]>([]);
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    loadCategories()
      .then((list) => {
        if (!alive) return;
        setCategories(list);
        // Show names for ids loaded from an existing offer
        const byId = new Map(list.map((c) => [c.id, c]));
        const fill = (v: PickerOption[]) => v.map((c) => byId.get(c.id) || c);
        setBuyCategories(fill);
        setGetCategories(fill);
      })
      .catch(() => setCategories([]));
    return () => {
      alive = false;
    };
  }, [loadCategories]);

  // Initial ids from an existing offer come back populated by the API; keep them in sync on edit
  useEffect(() => {
    if (!initial) return;
    setBuyProducts(optionsFrom(initial.bogo?.buyProductIds as any[]));
    setGetProducts(optionsFrom(initial.bogo?.getProductIds as any[]));
  }, [initial]);

  const preview = useMemo(() => {
    const b = Number(buyQuantity);
    const g = Number(getQuantity);
    const w = Number(freeWeightGrams);
    const p = Number(freePct);
    if (rewardMode === "weight") {
      return b > 0 && w >= 50 && p > 0 ? bogoLabel(b, 1, p, w) : "";
    }
    return b > 0 && g > 0 && p > 0 ? bogoLabel(b, g, p) : "";
  }, [buyQuantity, getQuantity, freeWeightGrams, freePct, rewardMode]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    const b = Number(buyQuantity);
    const g = Number(getQuantity);
    const w = Number(freeWeightGrams);
    const p = Number(freePct);
    if (!title.trim()) return setError("Please enter an offer title");
    if (!Number.isInteger(b) || b < 1 || b > 100) return setError("Buy quantity must be a whole number from 1 to 100");
    if (rewardMode === "weight") {
      if (!Number.isInteger(w) || w < 50 || w > 100000) {
        return setError("Free weight must be a whole number from 50g to 100000g (100kg)");
      }
    } else if (!Number.isInteger(g) || g < 1 || g > 100) {
      return setError("Get quantity must be a whole number from 1 to 100");
    }
    if (!Number.isInteger(p) || p < 1 || p > 100) return setError("Free item discount must be a whole number from 1 to 100");
    if (!startDate || !endDate) return setError("Please choose the start and end dates");
    if (endDate < startDate) return setError("End date must be on or after the start date");
    try {
      await onSubmit({
        title: title.trim(),
        description: description.trim() || undefined,
        buyQuantity: b,
        getQuantity: rewardMode === "weight" ? 1 : g,
        freeWeightGrams: rewardMode === "weight" ? w : undefined,
        freeDiscountPercent: p,
        buyProductIds: buyProducts.map((x) => x.id),
        getProductIds: sameProductOnly ? [] : getProducts.map((x) => x.id),
        buyCategoryIds: buyCategories.map((x) => x.id),
        getCategoryIds: sameProductOnly ? [] : getCategories.map((x) => x.id),
        sameProductOnly,
        priority: priority === "" ? undefined : Number(priority),
        minimumPurchase: minimumPurchase === "" ? "" : Number(minimumPurchase),
        maximumDiscount: maximumDiscount === "" ? "" : Number(maximumDiscount),
        startDate,
        endDate,
        usageLimit: usageLimit === "" ? "" : Number(usageLimit),
        usageLimitPerUser: usageLimitPerUser === "" ? "" : Number(usageLimitPerUser),
        isActive,
      });
    } catch (err: any) {
      setError(err?.response?.data?.message || err?.message || "Could not save the offer");
    }
  };

  return (
    <form onSubmit={submit} className="space-y-5">
      {error && <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-lg text-sm">{error}</div>}

      <div className="rounded-lg bg-amber-50 border border-amber-200 px-4 py-3 text-sm text-amber-900">
        Applied automatically in the cart (no code). The cheapest eligible item is the free one.{" "}
        {mode === "seller"
          ? "This offer is funded by you: the free-item discount is deducted from your payout, and it only applies to your own products."
          : "Admin offers are funded by the platform: sellers are paid on the full price."}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <label className={labelCls}>Offer title <span className="text-red-500">*</span></label>
          <input className={inputCls} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} placeholder="e.g. Summer haircare deal" />
        </div>
        <div>
          <label className={labelCls}>Description</label>
          <input className={inputCls} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} placeholder="Shown to customers (optional)" />
        </div>
      </div>

      <div>
        <label className={labelCls}>Free reward type</label>
        <div className="inline-flex rounded-lg border border-neutral-300 bg-neutral-50 p-1 gap-1">
          <button
            type="button"
            onClick={() => setRewardMode("units")}
            className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors ${
              rewardMode === "units" ? "bg-teal-600 text-white shadow-xs" : "text-neutral-700 hover:bg-neutral-100"
            }`}>
            Free Items (Units)
          </button>
          <button
            type="button"
            onClick={() => setRewardMode("weight")}
            className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors ${
              rewardMode === "weight" ? "bg-teal-600 text-white shadow-xs" : "text-neutral-700 hover:bg-neutral-100"
            }`}>
            Free Weight (50g+)
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div>
          <label className={labelCls}>Buy quantity (X) <span className="text-red-500">*</span></label>
          <input type="number" min={1} max={100} step={1} className={inputCls} value={buyQuantity} onChange={(e) => setBuyQuantity(e.target.value)} />
        </div>
        {rewardMode === "weight" ? (
          <div>
            <label className={labelCls}>Free weight in grams (50g+) <span className="text-red-500">*</span></label>
            <input
              type="number"
              min={50}
              max={100000}
              step={1}
              className={inputCls}
              value={freeWeightGrams}
              onChange={(e) => setFreeWeightGrams(e.target.value)}
              placeholder="e.g. 50, 100, 250, 500"
            />
            <div className="flex flex-wrap gap-1.5 mt-1.5">
              {[50, 100, 250, 500, 1000].map((g) => (
                <button
                  key={g}
                  type="button"
                  onClick={() => setFreeWeightGrams(String(g))}
                  className={`px-2 py-0.5 rounded text-[11px] font-medium border transition-colors ${
                    Number(freeWeightGrams) === g
                      ? "bg-teal-50 border-teal-500 text-teal-800"
                      : "bg-white border-neutral-300 text-neutral-600 hover:bg-neutral-50"
                  }`}>
                  {g >= 1000 ? `${g / 1000}kg` : `${g}g`}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div>
            <label className={labelCls}>Get quantity (Y) <span className="text-red-500">*</span></label>
            <input type="number" min={1} max={100} step={1} className={inputCls} value={getQuantity} onChange={(e) => setGetQuantity(e.target.value)} />
          </div>
        )}
        <div>
          <label className={labelCls}>Discount on free items (%)</label>
          <input type="number" min={1} max={100} step={1} className={inputCls} value={freePct} onChange={(e) => setFreePct(e.target.value)} />
          <p className="text-xs text-neutral-500 mt-1">100 = fully free</p>
        </div>
      </div>
      {preview && (
        <div className="text-sm">
          Customers will see: <span className="inline-block ml-1 px-2 py-0.5 rounded bg-rose-600 text-white text-xs font-bold tracking-wide">{preview}</span>
        </div>
      )}

      <label className="flex items-start gap-2 text-sm text-neutral-700">
        <input type="checkbox" className="mt-0.5" checked={sameProductOnly} onChange={(e) => setSameProductOnly(e.target.checked)} />
        <span>
          Same product only
          <span className="block text-xs text-neutral-500">Free item/weight comes from the same product as the bought item (hides Get product & category selection).</span>
        </span>
      </label>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <ProductPicker
          label="Buy products"
          hint={mode === "seller" ? "Leave empty (and no categories) for all your products." : "Leave empty (and no categories) for all products."}
          value={buyProducts}
          onChange={setBuyProducts}
          search={searchProducts}
        />
        <CategoryPicker label="Buy categories" hint="Products in these categories count as buy items." value={buyCategories} onChange={setBuyCategories} options={categories} />
        {!sameProductOnly && (
          <>
            <ProductPicker
              label="Get (free) products"
              hint="Leave empty (and no categories) to give the free item from the buy items."
              value={getProducts}
              onChange={setGetProducts}
              search={searchProducts}
            />
            <CategoryPicker label="Get (free) categories" hint="Products in these categories can be the free item." value={getCategories} onChange={setGetCategories} options={categories} />
          </>
        )}
      </div>

      {/* Minimum purchase / Maximum discount are not shown (kept unchanged when an existing offer is edited). */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          <label className={labelCls}>Total uses</label>
          <input type="number" min={0} step={1} className={inputCls} value={usageLimit} onChange={(e) => setUsageLimit(e.target.value)} placeholder="Unlimited" />
        </div>
        <div>
          <label className={labelCls}>Uses per customer</label>
          <input type="number" min={0} step={1} className={inputCls} value={usageLimitPerUser} onChange={(e) => setUsageLimitPerUser(e.target.value)} placeholder="Unlimited" />
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4">
        <div>
          <label className={labelCls}>Start date <span className="text-red-500">*</span></label>
          <input type="date" className={inputCls} value={startDate} onChange={(e) => setStartDate(e.target.value)} />
        </div>
        <div>
          <label className={labelCls}>End date <span className="text-red-500">*</span></label>
          <input type="date" className={inputCls} value={endDate} min={startDate} onChange={(e) => setEndDate(e.target.value)} />
        </div>
        <div>
          <label className={labelCls}>Priority</label>
          <input type="number" min={0} max={10000} step={1} className={inputCls} value={priority} onChange={(e) => setPriority(e.target.value)} />
          <p className="text-xs text-neutral-500 mt-1">Lower applies first when offers overlap</p>
        </div>
        <div>
          <label className={labelCls}>Status</label>
          <select className={inputCls} value={isActive ? "1" : "0"} onChange={(e) => setIsActive(e.target.value === "1")}>
            <option value="1">Active</option>
            <option value="0">Inactive (draft)</option>
          </select>
        </div>
      </div>

      <div className="flex flex-col sm:flex-row gap-3">
        <button
          type="submit"
          disabled={submitting}
          className={`flex-1 px-6 py-3 rounded font-medium text-white transition-colors ${submitting ? "bg-neutral-400 cursor-not-allowed" : "bg-green-600 hover:bg-green-700"}`}>
          {submitting ? "Saving…" : initial ? "Save offer" : "Create offer"}
        </button>
        {onCancel && (
          <button type="button" onClick={onCancel} className="px-6 py-3 rounded font-medium border border-neutral-300 text-neutral-700 hover:bg-neutral-50">
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}

