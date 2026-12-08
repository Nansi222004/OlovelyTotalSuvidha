import { useMemo } from "react";
import { useActivePromotions } from "../../hooks/useActivePromotions";
import { offersForProduct } from "../../services/api/promotionService";

interface Props {
  product: any;
  /** "card" = compact pill on product cards; "detail" = pill + description on the product page. */
  variant?: "card" | "detail";
  className?: string;
}

/**
 * "BUY 1 GET 1 FREE"-style badge for products that take part in a live automatic offer.
 * Display only: the cart and checkout amounts always come from the backend.
 */
export default function ProductOfferBadge({ product, variant = "card", className = "" }: Props) {
  const offers = useActivePromotions();
  const matching = useMemo(
    () =>
      product
        ? offersForProduct(offers, {
            id: product.id,
            _id: product._id,
            categoryId: product.categoryId,
            category: product.category,
            subcategory: product.subcategory || product.subcategoryId,
            sellerId: product.sellerId,
            seller: product.seller,
          })
        : [],
    [offers, product],
  );
  if (matching.length === 0) return null;
  const first = matching[0];

  if (variant === "card") {
    return (
      <div className={`bg-rose-600 text-white text-[9px] font-black px-1.5 py-0.5 rounded shadow-2xs uppercase tracking-tight ${className}`}>
        {first.label}
      </div>
    );
  }
  return (
    <div className={`space-y-1.5 ${className}`}>
      {matching.slice(0, 3).map((o) => (
        <div key={o.id} className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2">
          <span className="mt-0.5 inline-block rounded bg-rose-600 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white whitespace-nowrap">
            {o.label}
          </span>
          <div className="min-w-0 text-xs text-rose-900">
            <div className="font-semibold">{o.title || "Offer"}</div>
            <div className="text-rose-800/80">
              {o.description ||
                `Add ${o.buyQuantity + o.getQuantity} eligible items to your cart; the cheapest ${o.getQuantity === 1 ? "one is" : `${o.getQuantity} are`} ${o.freeDiscountPercent >= 100 ? "free" : `${o.freeDiscountPercent}% off`}. Applied automatically.`}
              {o.minimumPurchase > 0 ? ` Min. order ₹${o.minimumPurchase}.` : ""}
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}
