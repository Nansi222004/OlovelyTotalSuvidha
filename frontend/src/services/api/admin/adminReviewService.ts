import api from "../config";
import { ApiResponse } from "./types";

export type ReviewStatus = "Approved" | "Rejected" | "Pending";

export interface AdminReview {
  _id: string;
  rating: number;
  title?: string;
  comment?: string;
  images?: string[];
  status: ReviewStatus;
  isVerifiedPurchase?: boolean;
  createdAt: string;
  customer?: { _id: string; name?: string; phone?: string } | null;
  order?: { _id: string; orderNumber?: string } | null;
  product?: {
    _id: string;
    productName?: string;
    mainImage?: string;
    rating?: number;
    reviewsCount?: number;
    seller?: { _id: string; storeName?: string; sellerName?: string; isPlatform?: boolean } | null;
  } | null;
}

export interface AdminReviewStats {
  avgRating: number;
  totalReviews: number;
  hiddenReviews: number;
  breakdown: Record<number, number>;
}

export interface AdminReviewFilters {
  page?: number;
  limit?: number;
  status?: ReviewStatus | "All";
  rating?: number;
  /** Seller _id, or "platform" for admin-owned products */
  sellerId?: string;
  productSearch?: string;
}

export const getAdminReviews = async (
  params?: AdminReviewFilters
): Promise<ApiResponse<AdminReview[]>> => {
  const response = await api.get<ApiResponse<AdminReview[]>>("/admin/reviews", { params });
  return response.data;
};

export const getAdminReviewStats = async (
  params?: Pick<AdminReviewFilters, "sellerId" | "productSearch">
): Promise<ApiResponse<AdminReviewStats>> => {
  const response = await api.get<ApiResponse<AdminReviewStats>>("/admin/reviews/stats", { params });
  return response.data;
};

/** "Rejected" hides the review from customers and rating averages; "Approved" restores it. */
export const updateAdminReviewStatus = async (
  id: string,
  status: "Approved" | "Rejected"
): Promise<ApiResponse<{ review: AdminReview; productRating: { rating: number; reviewsCount: number } }>> => {
  const response = await api.patch(`/admin/reviews/${id}/status`, { status });
  return response.data;
};
