import { useCallback, useEffect, useState } from "react";
import BogoOfferForm, { type PickerOption } from "./BogoOfferForm";
import BogoOffersTable from "./BogoOffersTable";
import ConfirmationModal from "../ConfirmationModal";
import { useToast } from "../../context/ToastContext";
import type { PromotionInput, PromotionOffer } from "../../services/api/promotionService";

export interface OffersApi {
  list: (params: { page: number; limit: number }) => Promise<{ success: boolean; data: PromotionOffer[]; pagination?: { total: number; pages: number } }>;
  create: (input: PromotionInput) => Promise<{ success: boolean; message?: string }>;
  update: (id: string, input: PromotionInput) => Promise<{ success: boolean; message?: string }>;
  setActive: (id: string, isActive: boolean) => Promise<{ success: boolean; message?: string }>;
  remove: (id: string) => Promise<{ success: boolean; message?: string }>;
}

interface Props {
  mode: "admin" | "seller";
  api: OffersApi;
  searchProducts: (q: string) => Promise<PickerOption[]>;
  loadCategories: () => Promise<PickerOption[]>;
  /** Show the built-in "New offer" button + form (seller page). Admin creates from the coupon form. */
  allowCreate?: boolean;
  /** Bump to reload the list (e.g. after an offer was created elsewhere on the page). */
  refreshKey?: number;
}

const PAGE_SIZE = 10;

export default function BogoOffersManager({ mode, api, searchProducts, loadCategories, allowCreate, refreshKey = 0 }: Props) {
  const { showToast } = useToast();
  const [offers, setOffers] = useState<PromotionOffer[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [editing, setEditing] = useState<PromotionOffer | null>(null);
  const [creating, setCreating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState<PromotionOffer | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.list({ page, limit: PAGE_SIZE });
      if (res.success) {
        setOffers(res.data || []);
        setTotal(res.pagination?.total ?? (res.data || []).length);
      } else {
        setError("Failed to load offers");
      }
    } catch (e: any) {
      setError(e?.response?.data?.message || "Failed to load offers. Please try again.");
    } finally {
      setLoading(false);
    }
  }, [api, page]);

  useEffect(() => {
    load();
  }, [load, refreshKey]);

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const save = async (input: PromotionInput) => {
    setSaving(true);
    try {
      const res = editing ? await api.update(editing._id, input) : await api.create(input);
      if (!res.success) throw new Error(res.message || "Could not save the offer");
      showToast(editing ? "Offer updated" : "Offer created", "success");
      setEditing(null);
      setCreating(false);
      await load();
    } finally {
      setSaving(false);
    }
  };

  const toggle = async (o: PromotionOffer) => {
    try {
      const res = await api.setActive(o._id, !o.isActive);
      if (!res.success) throw new Error(res.message);
      showToast(o.isActive ? "Offer deactivated" : "Offer activated", "success");
      await load();
    } catch (e: any) {
      showToast(e?.response?.data?.message || e?.message || "Could not update the offer", "error");
    }
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    try {
      const res = await api.remove(deleting._id);
      if (!res.success) throw new Error(res.message);
      showToast("Offer deleted", "success");
      setDeleting(null);
      if (offers.length === 1 && page > 1) setPage(page - 1);
      else await load();
    } catch (e: any) {
      showToast(e?.response?.data?.message || e?.message || "Could not delete the offer", "error");
      setDeleting(null);
    }
  };

  const showForm = creating || Boolean(editing);

  return (
    <div>
      {allowCreate && !showForm && (
        <div className="p-4 border-b border-neutral-200 flex justify-end">
          <button onClick={() => setCreating(true)} className="px-4 py-2 rounded bg-teal-600 hover:bg-teal-700 text-white text-sm font-medium">
            + New Buy X Get Y offer
          </button>
        </div>
      )}
      {showForm && (
        <div className="p-6 border-b border-neutral-200 bg-neutral-50/50">
          <h3 className="text-base font-semibold text-neutral-800 mb-4">{editing ? `Edit offer: ${editing.title || editing.code}` : "New Buy X Get Y offer"}</h3>
          <BogoOfferForm
            key={editing?._id || "new"}
            mode={mode}
            initial={editing}
            searchProducts={searchProducts}
            loadCategories={loadCategories}
            onSubmit={save}
            submitting={saving}
            onCancel={() => {
              setEditing(null);
              setCreating(false);
            }}
          />
        </div>
      )}

      <BogoOffersTable
        offers={offers}
        loading={loading}
        error={error}
        mode={mode}
        onToggle={toggle}
        onEdit={(o) => {
          setCreating(false);
          setEditing(o);
          window.scrollTo({ top: 0, behavior: "smooth" });
        }}
        onDelete={setDeleting}
      />

      <div className="px-6 py-3 border-t border-neutral-200 flex flex-col sm:flex-row items-center justify-between gap-3">
        <div className="text-xs sm:text-sm text-neutral-700">
          Showing {total === 0 ? 0 : (page - 1) * PAGE_SIZE + 1} to {Math.min(page * PAGE_SIZE, total)} of {total} offers
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            disabled={page <= 1}
            className={`px-3 py-1.5 border border-teal-600 rounded text-sm ${page <= 1 ? "text-neutral-400 cursor-not-allowed bg-neutral-50" : "text-teal-600 hover:bg-teal-50"}`}>
            Prev
          </button>
          <span className="px-3 py-1.5 border border-teal-600 bg-teal-600 text-white rounded font-medium text-sm">{page}</span>
          <button
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            disabled={page >= totalPages}
            className={`px-3 py-1.5 border border-teal-600 rounded text-sm ${page >= totalPages ? "text-neutral-400 cursor-not-allowed bg-neutral-50" : "text-teal-600 hover:bg-teal-50"}`}>
            Next
          </button>
        </div>
      </div>

      <ConfirmationModal
        isOpen={!!deleting}
        title="Delete offer"
        message={`Delete "${deleting?.title || deleting?.code}"? Past orders keep their own copy of the offer and are not affected.`}
        confirmText="Delete"
        variant="danger"
        onConfirm={confirmDelete}
        onCancel={() => setDeleting(null)}
      />
    </div>
  );
}
