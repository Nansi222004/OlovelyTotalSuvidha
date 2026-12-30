import api from "./config";

/**
 * Buy X Get Y offers. They are Coupon documents with discountType "BuyXGetY" and apply
 * automatically at cart/checkout (no code). Admin offers are platform-funded; seller offers are
 * seller-funded and only apply to that seller's products. The backend is the source of truth
 * for every amount; the client only displays what the API returns.
 */

type RefOrId = string | { _id: string; productName?: string; name?: string; mainImage?: string };

export interface BogoConfig {
  buyQuantity: number;
  getQuantity: number;
  freeWeightGrams?: number;
  freeDiscountPercent: number;
  buyProductIds: RefOrId[];
  getProductIds: RefOrId[];
  buyCategoryIds: RefOrId[];
  getCategoryIds: RefOrId[];
  sameProductOnly: boolean;
}

export interface PromotionOffer {
  _id: string;
  code: string;
  title?: string;
  description?: string;
  discountType: "BuyXGetY";
  bogo: BogoConfig;
  priority?: number;
  ownerType?: "Admin" | "Seller";
  seller?: string | { _id: string; storeName?: string; sellerName?: string };
  fundedBy?: "PLATFORM" | "SELLER";
  minimumPurchase?: number;
  maximumDiscount?: number;
  startDate: string;
  endDate: string;
  isActive: boolean;
  usageLimit?: number;
  usageCount: number;
  usageLimitPerUser?: number;
  stats?: { orders: number; discount: number; freeUnits: number };
  createdAt?: string;
}

export interface PromotionInput {
  title: string;
  description?: string;
  buyQuantity: number;
  getQuantity: number;
  freeWeightGrams?: number;
  freeDiscountPercent: number;
  buyProductIds: string[];
  getProductIds: string[];
  buyCategoryIds: string[];
  getCategoryIds: string[];
  sameProductOnly: boolean;
  priority?: number;
  minimumPurchase?: number | "";
  maximumDiscount?: number | "";
  startDate: string;
  endDate: string;
  usageLimit?: number | "";
  usageLimitPerUser?: number | "";
  isActive: boolean;
}

/** Public (customer) view of a live offer, for badges. */
export interface ActivePromotion {
  id: string;
  title?: string;
  description?: string;
  label: string;
  ownerType: "Admin" | "Seller";
  sellerId?: string | null;
  buyQuantity: number;
  getQuantity: number;
  freeWeightGrams?: number;
  freeDiscountPercent: number;
  buyProductIds: string[];
  buyCategoryIds: string[];
  getProductIds: string[];
  getCategoryIds: string[];
  sameProductOnly: boolean;
  minimumPurchase: number;
  endDate: string;
}

/** Cart response block (computed by the backend). */
export interface CartPromotions {
  totalDiscount: number;
  platformFundedDiscount: number;
  sellerFundedDiscount: number;
  applied: {
    promotionId: string;
    title?: string;
    label: string;
    cycles: number;
    freeUnits: number;
    freeWeightGrams?: number;
    discount: number;
    freeItems: { lineId: string; productId: string; quantity: number; discount: number }[];
  }[];
  nudges: { promotionId: string; title?: string; label: string; qualifyingUnits: number; unitsNeeded: number; message: string }[];
}

interface ListResponse<T> {
  success: boolean;
  data: T;
  message?: string;
  pagination?: { page: number; limit: number; total: number; pages: number };
}

export const formatWeightLabel = (grams: number): string => {
  const g = Math.round(Number(grams) || 0);
  if (g >= 1000) {
    const kg = g / 1000;
    return Number.isInteger(kg) ? `${kg}kg` : `${Number(kg.toFixed(2))}kg`;
  }
  return `${g}g`;
};

export const bogoLabel = (buy: number, get: number, pct = 100, freeWeightGrams?: number) => {
  if (freeWeightGrams && Number(freeWeightGrams) >= 50) {
    const w = formatWeightLabel(Number(freeWeightGrams));
    return pct >= 100 ? `BUY ${buy} GET ${w} FREE` : `BUY ${buy} GET ${w} AT ${pct}% OFF`;
  }
  return pct >= 100 ? `BUY ${buy} GET ${get} FREE` : `BUY ${buy} GET ${get} AT ${pct}% OFF`;
};

export const refId = (v: RefOrId): string => (typeof v === "string" ? v : v?._id);

const toBody = (input: PromotionInput) => ({
  discountType: "BuyXGetY",
  title: input.title,
  description: input.description,
  priority: input.priority,
  minimumPurchase: input.minimumPurchase,
  maximumDiscount: input.maximumDiscount,
  startDate: input.startDate,
  endDate: input.endDate,
  usageLimit: input.usageLimit,
  usageLimitPerUser: input.usageLimitPerUser,
  isActive: input.isActive,
  bogo: {
    buyQuantity: input.buyQuantity,
    getQuantity: input.getQuantity,
    ...(input.freeWeightGrams ? { freeWeightGrams: input.freeWeightGrams } : { freeWeightGrams: null }),
    freeDiscountPercent: input.freeDiscountPercent,
    buyProductIds: input.buyProductIds,
    getProductIds: input.getProductIds,
    buyCategoryIds: input.buyCategoryIds,
    getCategoryIds: input.getCategoryIds,
    sameProductOnly: input.sameProductOnly,
  },
});

// ── Admin (platform-funded; also moderates seller offers) ─────────────────────
export const adminListOffers = async (params: { page?: number; limit?: number; ownerType?: "Admin" | "Seller"; search?: string } = {}) => {
  const res = await api.get<ListResponse<PromotionOffer[]>>("/admin/coupons", {
    params: { ...params, discountType: "BuyXGetY" },
  });
  return res.data;
};
export const adminCreateOffer = async (input: PromotionInput) =>
  (await api.post<ListResponse<PromotionOffer>>("/admin/coupons", toBody(input))).data;
export const adminUpdateOffer = async (id: string, input: PromotionInput) =>
  (await api.put<ListResponse<PromotionOffer>>(`/admin/coupons/${id}`, toBody(input))).data;
export const adminSetOfferActive = async (id: string, isActive: boolean) =>
  (await api.put<ListResponse<PromotionOffer>>(`/admin/coupons/${id}`, { isActive })).data;
export const adminDeleteOffer = async (id: string) =>
  (await api.delete<ListResponse<void>>(`/admin/coupons/${id}`)).data;

// ── Seller (seller-funded, own products only) ────────────────────────────────
export const sellerListOffers = async (params: { page?: number; limit?: number } = {}) =>
  (await api.get<ListResponse<PromotionOffer[]>>("/seller/promotions", { params })).data;
export const sellerCreateOffer = async (input: PromotionInput) =>
  (await api.post<ListResponse<PromotionOffer>>("/seller/promotions", toBody(input))).data;
export const sellerUpdateOffer = async (id: string, input: PromotionInput) =>
  (await api.put<ListResponse<PromotionOffer>>(`/seller/promotions/${id}`, toBody(input))).data;
export const sellerSetOfferActive = async (id: string, isActive: boolean) =>
  (await api.put<ListResponse<PromotionOffer>>(`/seller/promotions/${id}`, { isActive })).data;
export const sellerDeleteOffer = async (id: string) =>
  (await api.delete<ListResponse<void>>(`/seller/promotions/${id}`)).data;

// ── Customer ─────────────────────────────────────────────────────────────────
let activeCache: { at: number; data: ActivePromotion[] } | null = null;
let activeInflight: Promise<ActivePromotion[]> | null = null;
/** Live offers for badges; cached briefly so product grids make one request. */
export const getActivePromotions = async (): Promise<ActivePromotion[]> => {
  if (activeCache && Date.now() - activeCache.at < 60_000) return activeCache.data;
  if (activeInflight) return activeInflight;
  activeInflight = api
    .get<ListResponse<ActivePromotion[]>>("/customer/coupons/promotions/active")
    .then((res) => {
      const data = Array.isArray(res.data?.data) ? res.data.data : [];
      activeCache = { at: Date.now(), data };
      return data;
    })
    .catch(() => [] as ActivePromotion[])
    .finally(() => {
      activeInflight = null;
    });
  return activeInflight;
};

/**
 * Offers a product could take part in (badge display only; the cart/checkout amounts always
 * come from the backend). Matches the backend eligibility: product/category lists, seller scope.
 */
export const offersForProduct = (
  offers: ActivePromotion[],
  product: { id?: string; _id?: string; categoryId?: string; category?: any; subcategory?: any; sellerId?: string; seller?: any },
): ActivePromotion[] => {
  const pid = String(product._id || product.id || "");
  if (!pid) return [];
  const idOf = (v: any) => (v ? String(v._id ?? v.id ?? v) : "");
  const cats = [product.categoryId, idOf(product.category), idOf(product.subcategory)].filter(Boolean) as string[];
  const sellerId = product.sellerId || idOf(product.seller);
  const matches = (productIds: string[], categoryIds: string[]) =>
    (productIds.length === 0 && categoryIds.length === 0) ||
    productIds.includes(pid) ||
    cats.some((c) => categoryIds.includes(c));
  return offers.filter((o) => {
    if (o.ownerType === "Seller" && (!sellerId || String(o.sellerId) !== String(sellerId))) return false;
    const buy = matches(o.buyProductIds, o.buyCategoryIds);
    const getListEmpty = o.getProductIds.length === 0 && o.getCategoryIds.length === 0;
    const get = getListEmpty ? buy : matches(o.getProductIds, o.getCategoryIds);
    return o.sameProductOnly ? buy && get : buy || get;
  });
};
