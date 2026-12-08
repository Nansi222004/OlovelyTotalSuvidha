import { Request, Response } from 'express';
import mongoose from 'mongoose';
import Coupon from '../../../models/Coupon';
import { asyncHandler } from '../../../utils/asyncHandler';
import { buildPromotionPayload, getPromotionStats } from '../../../services/promotionValidation';

/**
 * Seller Buy X Get Y offers. Seller-funded: the free-unit discount is deducted from the
 * seller's payout, and an offer only ever applies to this seller's own products.
 */

const ownOffer = (sellerId: string, id: string) =>
    Coupon.findOne({ _id: id, discountType: 'BuyXGetY', ownerType: 'Seller', seller: sellerId });

export const getSellerPromotions = asyncHandler(async (req: Request, res: Response) => {
    const sellerId = (req as any).user.userId;
    const page = Math.max(1, parseInt(req.query.page as string) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string) || 10));
    const filter: any = { discountType: 'BuyXGetY', ownerType: 'Seller', seller: sellerId };
    if (req.query.isActive === 'true' || req.query.isActive === 'false') filter.isActive = req.query.isActive === 'true';

    const [offers, total] = await Promise.all([
        Coupon.find(filter)
            .populate('bogo.buyProductIds bogo.getProductIds', 'productName mainImage')
            .populate('bogo.buyCategoryIds bogo.getCategoryIds', 'name')
            .sort({ createdAt: -1 })
            .skip((page - 1) * limit)
            .limit(limit),
        Coupon.countDocuments(filter),
    ]);
    const stats = await getPromotionStats(offers.map((o) => o._id));

    return res.status(200).json({
        success: true,
        data: offers.map((o) => ({ ...o.toObject(), stats: stats.get(String(o._id)) || { orders: 0, discount: 0, freeUnits: 0 } })),
        pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
});

export const createSellerPromotion = asyncHandler(async (req: Request, res: Response) => {
    const sellerId = (req as any).user.userId;
    const built = await buildPromotionPayload(req.body, { ownerType: 'Seller', sellerId });
    if (!built.ok) {
        return res.status(400).json({ success: false, message: built.message });
    }
    // createdBy is the seller (Coupon.createdBy references Admin for admin-created coupons)
    const offer = await Coupon.create({ ...built.data, createdBy: sellerId });
    return res.status(201).json({ success: true, message: 'Offer created successfully', data: offer });
});

export const updateSellerPromotion = asyncHandler(async (req: Request, res: Response) => {
    const sellerId = (req as any).user.userId;
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
        return res.status(400).json({ success: false, message: 'Invalid offer ID' });
    }
    const offer = await ownOffer(sellerId, id);
    if (!offer) {
        return res.status(404).json({ success: false, message: 'Offer not found' });
    }
    // Quick on/off toggle
    const keys = Object.keys(req.body || {});
    if (keys.length === 1 && keys[0] === 'isActive') {
        if (typeof req.body.isActive !== 'boolean') {
            return res.status(400).json({ success: false, message: 'isActive must be true or false' });
        }
        offer.isActive = req.body.isActive;
    } else {
        const built = await buildPromotionPayload(req.body, { ownerType: 'Seller', sellerId }, offer);
        if (!built.ok) {
            return res.status(400).json({ success: false, message: built.message });
        }
        offer.set(built.data!);
    }
    await offer.save();
    return res.status(200).json({ success: true, message: 'Offer updated successfully', data: offer });
});

export const deleteSellerPromotion = asyncHandler(async (req: Request, res: Response) => {
    const sellerId = (req as any).user.userId;
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
        return res.status(400).json({ success: false, message: 'Invalid offer ID' });
    }
    // Orders keep their own snapshot of the offer, so deleting never changes past orders.
    const deleted = await Coupon.findOneAndDelete({ _id: id, discountType: 'BuyXGetY', ownerType: 'Seller', seller: sellerId });
    if (!deleted) {
        return res.status(404).json({ success: false, message: 'Offer not found' });
    }
    return res.status(200).json({ success: true, message: 'Offer deleted successfully' });
});
