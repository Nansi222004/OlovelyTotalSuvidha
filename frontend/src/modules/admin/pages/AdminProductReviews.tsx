import { useEffect, useState } from 'react';
import {
  getAdminReviews,
  getAdminReviewStats,
  updateAdminReviewStatus,
  type AdminReview,
  type AdminReviewStats,
  type ReviewStatus,
} from '../../../services/api/admin/adminReviewService';
import { getAllSellers, type Seller } from '../../../services/api/sellerService';
import StarRating from '../../../components/ui/StarRating';
import { useToast } from '../../../context/ToastContext';

const PAGE_SIZE = 10;

export default function AdminProductReviews() {
  const { showToast } = useToast();
  const [reviews, setReviews] = useState<AdminReview[]>([]);
  const [stats, setStats] = useState<AdminReviewStats | null>(null);
  const [sellers, setSellers] = useState<Seller[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  // Filters
  const [sellerId, setSellerId] = useState('');
  const [status, setStatus] = useState<ReviewStatus | 'All'>('All');
  const [rating, setRating] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [productSearch, setProductSearch] = useState('');

  // Debounce product search
  useEffect(() => {
    const t = setTimeout(() => {
      setProductSearch(searchInput.trim());
      setPage(1);
    }, 400);
    return () => clearTimeout(t);
  }, [searchInput]);

  useEffect(() => {
    getAllSellers()
      .then((res) => {
        if (res.success && Array.isArray(res.data)) setSellers(res.data);
      })
      .catch(() => setSellers([]));
  }, []);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setLoading(true);
      setError('');
      const scope = {
        ...(sellerId ? { sellerId } : {}),
        ...(productSearch ? { productSearch } : {}),
      };
      try {
        const [listRes, statsRes] = await Promise.all([
          getAdminReviews({
            page,
            limit: PAGE_SIZE,
            status,
            ...(rating ? { rating: Number(rating) } : {}),
            ...scope,
          }),
          getAdminReviewStats(scope),
        ]);
        if (cancelled) return;
        if (listRes.success) {
          setReviews(listRes.data || []);
          setPages(listRes.pagination?.pages || 1);
          setTotal(listRes.pagination?.total ?? (listRes.data || []).length);
        } else {
          setError(listRes.message || 'Failed to load reviews');
        }
        if (statsRes.success) setStats(statsRes.data);
      } catch (err: any) {
        if (!cancelled) setError(err.response?.data?.message || err.message || 'Failed to load reviews');
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    load();
    return () => {
      cancelled = true;
    };
  }, [page, sellerId, status, rating, productSearch, reloadKey]);

  const handleToggle = async (review: AdminReview) => {
    const next = review.status === 'Rejected' ? 'Approved' : 'Rejected';
    setUpdatingId(review._id);
    try {
      const res = await updateAdminReviewStatus(review._id, next);
      if (res.success) {
        showToast(res.message || (next === 'Rejected' ? 'Review hidden' : 'Review restored'), 'success');
        setReloadKey((k) => k + 1);
      } else {
        showToast(res.message || 'Failed to update review', 'error');
      }
    } catch (err: any) {
      showToast(err.response?.data?.message || 'Failed to update review', 'error');
    } finally {
      setUpdatingId(null);
    }
  };

  const resetToFirstPage = <T,>(setter: (v: T) => void) => (v: T) => {
    setter(v);
    setPage(1);
  };

  const formatDate = (d: string) =>
    d
      ? new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
      : '—';

  const sellerLabel = (review: AdminReview) => {
    const s = review.product?.seller;
    if (!s) return '—';
    if (s.isPlatform) return 'Admin (Platform)';
    return s.storeName || s.sellerName || 'Seller';
  };

  const startIndex = (page - 1) * PAGE_SIZE;

  return (
    <div className="p-4 sm:p-6">
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-neutral-900">Product Reviews</h1>
        <p className="text-neutral-600 mt-1">
          Customer ratings and reviews across all products — Admin and seller products
        </p>
      </div>

      {/* Stats */}
      {stats && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
          <div className="bg-white rounded-xl border border-neutral-200 p-4 shadow-sm">
            <p className="text-xs font-semibold text-neutral-500 uppercase mb-2">Average Rating</p>
            <div className="flex items-center gap-2">
              <span className="text-2xl font-bold text-neutral-900">{stats.avgRating.toFixed(1)}</span>
              <StarRating rating={stats.avgRating} showCount={false} size="md" />
            </div>
          </div>
          <div className="bg-white rounded-xl border border-neutral-200 p-4 shadow-sm">
            <p className="text-xs font-semibold text-neutral-500 uppercase mb-2">Published Reviews</p>
            <p className="text-2xl font-bold text-neutral-900">{stats.totalReviews}</p>
            <p className="text-xs text-neutral-500 mt-1">{stats.hiddenReviews} hidden</p>
          </div>
          <div className="bg-white rounded-xl border border-neutral-200 p-4 shadow-sm sm:col-span-2">
            <p className="text-xs font-semibold text-neutral-500 uppercase mb-2">Rating Breakdown</p>
            <div className="space-y-1.5">
              {[5, 4, 3, 2, 1].map((star) => {
                const count = stats.breakdown?.[star] || 0;
                const pct = stats.totalReviews > 0 ? Math.round((count / stats.totalReviews) * 100) : 0;
                return (
                  <div key={star} className="flex items-center gap-2 text-sm">
                    <span className="w-8 text-neutral-600">{star}★</span>
                    <div className="flex-1 h-2 bg-neutral-100 rounded-full overflow-hidden">
                      <div className="h-full bg-yellow-400 rounded-full" style={{ width: `${pct}%` }} />
                    </div>
                    <span className="w-10 text-right text-neutral-500 text-xs">{count}</span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Filters */}
      <div className="bg-white rounded-xl border border-neutral-200 p-4 shadow-sm mb-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <input
          type="text"
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          placeholder="Search product name..."
          className="px-3 py-2 border border-neutral-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-teal-500"
        />
        <select
          value={sellerId}
          onChange={(e) => resetToFirstPage(setSellerId)(e.target.value)}
          className="px-3 py-2 border border-neutral-300 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-teal-500"
        >
          <option value="">All Sellers</option>
          <option value="platform">Admin (Platform) products</option>
          {sellers
            .filter((s: any) => !s.isPlatform)
            .map((s) => (
              <option key={s._id} value={s._id}>
                {s.storeName || s.sellerName}
              </option>
            ))}
        </select>
        <select
          value={rating}
          onChange={(e) => resetToFirstPage(setRating)(e.target.value)}
          className="px-3 py-2 border border-neutral-300 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-teal-500"
        >
          <option value="">All Ratings</option>
          {[5, 4, 3, 2, 1].map((r) => (
            <option key={r} value={r}>
              {r} star{r > 1 ? 's' : ''}
            </option>
          ))}
        </select>
        <select
          value={status}
          onChange={(e) => resetToFirstPage(setStatus)(e.target.value as ReviewStatus | 'All')}
          className="px-3 py-2 border border-neutral-300 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-teal-500"
        >
          <option value="All">All Statuses</option>
          <option value="Approved">Published</option>
          <option value="Rejected">Hidden</option>
        </select>
      </div>

      <div className="bg-white rounded-xl shadow-sm border border-neutral-200 overflow-hidden">
        {loading ? (
          <div className="p-12 text-center text-neutral-500">Loading...</div>
        ) : error ? (
          <div className="p-12 text-center text-red-600">{error}</div>
        ) : reviews.length === 0 ? (
          <div className="p-12 text-center text-neutral-500">No reviews found.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="bg-neutral-50 border-b border-neutral-200">
                <tr>
                  {['Product', 'Seller', 'Customer', 'Rating', 'Review', 'Date', 'Status', 'Action'].map((h) => (
                    <th key={h} className="text-left py-3 px-4 text-xs font-semibold text-neutral-600 uppercase">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100">
                {reviews.map((review) => {
                  const hidden = review.status === 'Rejected';
                  return (
                    <tr key={review._id} className={hidden ? 'bg-neutral-50/70' : 'hover:bg-neutral-50/50'}>
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-3">
                          <div className="w-10 h-10 rounded bg-neutral-100 overflow-hidden flex-shrink-0">
                            {review.product?.mainImage ? (
                              <img
                                src={review.product.mainImage}
                                alt={review.product.productName}
                                className="w-full h-full object-cover"
                              />
                            ) : (
                              <div className="w-full h-full flex items-center justify-center text-neutral-400 text-xs">—</div>
                            )}
                          </div>
                          <span className="text-sm font-medium text-neutral-900 line-clamp-2">
                            {review.product?.productName || 'Deleted product'}
                          </span>
                        </div>
                      </td>
                      <td className="py-3 px-4 text-sm text-neutral-700 whitespace-nowrap">{sellerLabel(review)}</td>
                      <td className="py-3 px-4 text-sm text-neutral-700">
                        {review.customer?.name || 'Customer'}
                        {review.order?.orderNumber && (
                          <div className="text-xs text-neutral-500">#{review.order.orderNumber}</div>
                        )}
                      </td>
                      <td className="py-3 px-4">
                        <StarRating rating={review.rating} showCount={false} size="sm" />
                      </td>
                      <td className="py-3 px-4 max-w-xs">
                        {review.title && <p className="text-sm font-medium text-neutral-800">{review.title}</p>}
                        <p className="text-sm text-neutral-600 line-clamp-3">{review.comment || '—'}</p>
                      </td>
                      <td className="py-3 px-4 text-sm text-neutral-600 whitespace-nowrap">{formatDate(review.createdAt)}</td>
                      <td className="py-3 px-4">
                        <span
                          className={`inline-flex px-2 py-0.5 rounded-full text-xs font-semibold ${
                            hidden ? 'bg-red-100 text-red-700' : 'bg-green-100 text-green-700'
                          }`}
                        >
                          {hidden ? 'Hidden' : review.status === 'Pending' ? 'Pending' : 'Published'}
                        </span>
                      </td>
                      <td className="py-3 px-4">
                        <button
                          type="button"
                          disabled={updatingId === review._id}
                          onClick={() => handleToggle(review)}
                          className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors disabled:opacity-50 ${
                            hidden
                              ? 'border-teal-600 text-teal-700 hover:bg-teal-50'
                              : 'border-red-500 text-red-600 hover:bg-red-50'
                          }`}
                        >
                          {updatingId === review._id ? 'Saving...' : hidden ? 'Restore' : 'Hide'}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        <div className="flex flex-col sm:flex-row items-center justify-between gap-3 px-4 py-3 border-t border-neutral-200">
          <p className="text-sm text-neutral-600">
            Showing {reviews.length === 0 ? 0 : startIndex + 1} to {startIndex + reviews.length} of {total} reviews
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={page <= 1 || loading}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="px-3 py-1.5 text-sm border border-neutral-300 rounded-lg disabled:opacity-40 hover:bg-neutral-50"
            >
              Previous
            </button>
            <span className="text-sm text-neutral-700">
              Page {page} of {pages}
            </span>
            <button
              type="button"
              disabled={page >= pages || loading}
              onClick={() => setPage((p) => Math.min(pages, p + 1))}
              className="px-3 py-1.5 text-sm border border-neutral-300 rounded-lg disabled:opacity-40 hover:bg-neutral-50"
            >
              Next
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
