import { Router } from "express";
import { getCoupons, validateCoupon, getActivePromotions } from "../modules/customer/controllers/customerCouponController";
import { authenticate } from "../middleware/auth";

const router = Router();

// Publicly visible coupons
router.get("/", getCoupons);

// Live automatic Buy X Get Y offers (public: product badges)
router.get("/promotions/active", getActivePromotions);

// Protect validation as it might require user context
router.post("/validate", authenticate, validateCoupon);

export default router;
