import { Router } from "express";
import * as sellerAuthController from "../modules/seller/controllers/sellerAuthController";
import { otpRateLimiter, loginRateLimiter } from "../middleware/rateLimiter";
import { authenticate, requireUserType } from "../middleware/auth";

const router = Router();

// Send OTP route
router.post("/send-otp", otpRateLimiter, sellerAuthController.sendOTP);

// Verify OTP and login route
router.post("/verify-otp", loginRateLimiter, sellerAuthController.verifyOTP);

// Register route
router.post("/register", sellerAuthController.register);

// Profile routes (protected, seller only)
router.get("/profile", authenticate, requireUserType("Seller"), sellerAuthController.getProfile);
router.put("/profile", authenticate, requireUserType("Seller"), sellerAuthController.updateProfile);
router.put("/toggle-shop-status", authenticate, requireUserType("Seller"), sellerAuthController.toggleShopStatus);

// Self-service delete seller account (protected, seller only)
router.delete("/account", authenticate, requireUserType("Seller"), sellerAuthController.deleteAccount);

// Logout route (revokes active JWT via tokenVersion)
router.post("/logout", authenticate, requireUserType("Seller"), sellerAuthController.logout);

export default router;
