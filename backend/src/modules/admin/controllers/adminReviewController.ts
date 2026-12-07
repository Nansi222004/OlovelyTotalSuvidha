import { Request, Response } from 'express';
import mongoose from 'mongoose';
import Review from '../../../models/Review';
import Product from '../../../models/Product';
import Seller from '../../../models/Seller';
import { asyncHandler } from '../../../utils/asyncHandler';

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Recompute a product's public rating/reviewsCount from its Approved reviews only. */
async function recomputeProductRating(productId: mongoose.Types.ObjectId) {
    const stats = await Review.aggregate([
        { $match: { product: productId, status: 'Approved' } },
        { $group: { _id: null, avgRating: { $avg: '$rating' }, count: { $sum: 1 } } },
    ]);
    const rating = stats.length > 0 ? Math.round(stats[0].avgRating * 10) / 10 : 0;
    const reviewsCount = stats.length > 0 ? stats[0].count : 0;
    await Product.findByIdAndUpdate(productId, { rating, reviewsCount });
    return { rating, reviewsCount };
}

/**
 * Resolve the product scope for the filters.
 * sellerId: a seller _id, or "platform" for admin-owned products (isPlatform seller).
 * Returns null when no product filter applies (all products).
 */
async function resolveProductIds(query: Request['query']): Promise<mongoose.Types.ObjectId[] | null> {
    const sellerId = String(query.sellerId || '').trim();
    const productSearch = String(query.productSearch || '').trim();
    const productId = String(query.productId || '').trim();
    if (!sellerId && !productSearch && !productId) return null;

    const productQuery: any = {};
    if (productId) {
        if (!mongoose.Types.ObjectId.isValid(productId)) return [];
        productQuery._id = new mongoose.Types.ObjectId(productId);
    }
    if (sellerId === 'platform') {
        const platformSellers = await Seller.find({ isPlatform: true }).select('_id').lean();
        productQuery.seller = { $in: platformSellers.map((s: any) => s._id) };
    } else if (sellerId) {
        if (!mongoose.Types.ObjectId.isValid(sellerId)) return [];
        productQuery.seller = new mongoose.Types.ObjectId(sellerId);
    }
    if (productSearch) {
        productQuery.productName = { $regex: escapeRegex(productSearch), $options: 'i' };
    }
    const products = await Product.find(productQuery).select('_id').lean();
    return products.map((p: any) => p._id);
}

/**
 * GET /admin/reviews
 * Query: page, limit, status (Approved|Rejected|Pending|All), rating (1-5),
 *        sellerId (id | "platform"), productSearch, productId
 */
export const getAllReviews = asyncHandler(async (req: Request, res: Response) => {
    const page = Math.max(1, parseInt(req.query.page as string) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string) || 10));
    const status = String(req.query.status || 'All');
    const rating = parseInt(req.query.rating as string);

    const filter: any = {};
    if (['Approved', 'Rejected', 'Pending'].includes(status)) filter.status = status;
    if (rating >= 1 && rating <= 5) filter.rating = rating;

    const productIds = await resolveProductIds(req.query);
    if (productIds !== null) filter.product = { $in: productIds };

    const [reviews, total] = await Promise.all([
        Review.find(filter)
            .populate('customer', 'name phone')
            .populate({
                path: 'product',
                select: 'productName mainImage rating reviewsCount seller',
                populate: { path: 'seller', select: 'storeName sellerName isPlatform' },
            })
            .populate('order', 'orderNumber')
            .sort({ createdAt: -1 })
            .skip((page - 1) * limit)
            .limit(limit)
            .lean(),
        Review.countDocuments(filter),
    ]);

    return res.status(200).json({
        success: true,
        message: 'Reviews fetched successfully',
        data: reviews,
        pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) },
    });
});

/**
 * GET /admin/reviews/stats
 * Same product filters as the list; counts Approved (published) reviews for the
 * rating summary plus how many reviews are currently hidden.
 */
export const getReviewStats = asyncHandler(async (req: Request, res: Response) => {
    const productIds = await resolveProductIds(req.query);
    const scope: any = productIds !== null ? { product: { $in: productIds } } : {};

    const [summary, breakdownRows, hiddenCount] = await Promise.all([
        Review.aggregate([
            { $match: { ...scope, status: 'Approved' } },
            { $group: { _id: null, avgRating: { $avg: '$rating' }, count: { $sum: 1 } } },
        ]),
        Review.aggregate([
            { $match: { ...scope, status: 'Approved' } },
            { $group: { _id: '$rating', count: { $sum: 1 } } },
        ]),
        Review.countDocuments({ ...scope, status: 'Rejected' }),
    ]);

    const breakdown: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    breakdownRows.forEach((row: { _id: number; count: number }) => {
        if (row._id >= 1 && row._id <= 5) breakdown[row._id] = row.count;
    });

    return res.status(200).json({
        success: true,
        data: {
            avgRating: summary.length > 0 ? Math.round(summary[0].avgRating * 10) / 10 : 0,
            totalReviews: summary.length > 0 ? summary[0].count : 0,
            hiddenReviews: hiddenCount,
            breakdown,
        },
    });
});

/**
 * PATCH /admin/reviews/:id/status  { status: "Approved" | "Rejected" }
 * "Rejected" hides the review from the product page and rating averages; "Approved" restores it.
 */
export const updateReviewStatus = asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params;
    const { status } = req.body || {};

    if (!mongoose.Types.ObjectId.isValid(id)) {
        return res.status(400).json({ success: false, message: 'Invalid review ID' });
    }
    if (!['Approved', 'Rejected'].includes(status)) {
        return res.status(400).json({ success: false, message: 'Status must be Approved or Rejected' });
    }

    const review = await Review.findByIdAndUpdate(id, { status }, { new: true, runValidators: true });
    if (!review) {
        return res.status(404).json({ success: false, message: 'Review not found' });
    }

    const productRating = await recomputeProductRating(review.product as mongoose.Types.ObjectId);

    return res.status(200).json({
        success: true,
        message: status === 'Rejected' ? 'Review hidden from customers' : 'Review restored',
        data: { review, productRating },
    });
});
