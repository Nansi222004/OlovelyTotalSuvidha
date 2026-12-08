import { useCallback, useMemo } from "react";
import BogoOffersManager, { type OffersApi } from "../../../components/promotions/BogoOffersManager";
import type { PickerOption } from "../../../components/promotions/BogoOfferForm";
import {
  sellerCreateOffer,
  sellerDeleteOffer,
  sellerListOffers,
  sellerSetOfferActive,
  sellerUpdateOffer,
} from "../../../services/api/promotionService";
import { getProducts } from "../../../services/api/productService";
import { getCategories } from "../../../services/api/categoryService";

/**
 * Seller Buy X Get Y offers. Seller-funded: the free-item discount is deducted from the
 * seller's payout, and offers only ever apply to the seller's own products.
 */
export default function SellerPromotions() {
  // The products endpoint only returns this seller's products
  const searchProducts = useCallback(async (q: string): Promise<PickerOption[]> => {
    const res = await getProducts({ search: q || undefined, limit: 20 });
    return (res.data || []).map((p: any) => ({ id: p._id, name: p.productName, image: p.mainImage }));
  }, []);

  const loadCategories = useCallback(async (): Promise<PickerOption[]> => {
    const res = await getCategories({ includeSubcategories: true });
    const flat: PickerOption[] = [];
    const walk = (list: any[], prefix = "") =>
      (list || []).forEach((c: any) => {
        flat.push({ id: c._id, name: prefix + c.name });
        const kids = c.subcategories || c.children;
        if (Array.isArray(kids) && kids.length) walk(kids, `${prefix}${c.name} › `);
      });
    walk(res.data || []);
    return flat;
  }, []);

  const api: OffersApi = useMemo(
    () => ({
      list: (params) => sellerListOffers(params),
      create: sellerCreateOffer,
      update: sellerUpdateOffer,
      setActive: sellerSetOfferActive,
      remove: sellerDeleteOffer,
    }),
    [],
  );

  return (
    <div className="p-4 sm:p-6">
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-neutral-900">Offers: Buy X Get Y</h1>
        <p className="text-neutral-600 mt-1">
          Run automatic offers on your products, e.g. "Buy 1 Get 1 Free". Customers get them in the cart without a code.
        </p>
      </div>

      <div className="bg-white rounded-xl border border-neutral-200 shadow-sm">
        <BogoOffersManager mode="seller" api={api} searchProducts={searchProducts} loadCategories={loadCategories} allowCreate />
      </div>
    </div>
  );
}
