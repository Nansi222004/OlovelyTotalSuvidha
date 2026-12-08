import { Router } from 'express';
import {
  getSellerPromotions,
  createSellerPromotion,
  updateSellerPromotion,
  deleteSellerPromotion,
} from '../modules/seller/controllers/sellerPromotionController';
import { authenticate, requireUserType, requireApprovedUser } from '../middleware/auth';

const router = Router();

router.use(authenticate);
router.use(requireUserType('Seller'));
router.use(requireApprovedUser);

router.get('/', getSellerPromotions);
router.post('/', createSellerPromotion);
router.put('/:id', updateSellerPromotion);
router.delete('/:id', deleteSellerPromotion);

export default router;
