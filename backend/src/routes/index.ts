import { Router } from "express";
import adminAuthRoutes from "./adminAuthRoutes";
import sellerAuthRoutes from "./sellerAuthRoutes";
import dashboardRoutes from "./dashboardRoutes";
import customerAuthRoutes from "./customerAuthRoutes";
import deliveryRoutes from "./deliveryRoutes";
import deliveryAuthRoutes from "./deliveryAuthRoutes";

// ... (other imports)
import { authenticate, requireUserType } from "../middleware/auth";
import customerRoutes from "./customerRoutes";
import sellerRoutes from "./sellerRoutes";
import uploadRoutes from "./uploadRoutes";
import productRoutes from "./productRoutes";
import headerCategoryRoutes from "./headerCategoryRoutes";
import categoryRoutes from "./categoryRoutes";
import orderRoutes from "./orderRoutes";
import returnRoutes from "./returnRoutes";
import reportRoutes from "./reportRoutes";
import walletRoutes from "./walletRoutes";
import taxRoutes from "./taxRoutes";
import customerProductRoutes from "./customerProductRoutes";
import customerCategoryRoutes from "./customerCategoryRoutes";
import customerSearchRoutes from "./customerSearchRoutes";
import customerCouponRoutes from "./customerCouponRoutes";
import customerAddressRoutes from "./customerAddressRoutes";
import customerHomeRoutes from "./customerHomeRoutes";
import customerCartRoutes from "./customerCartRoutes";
import wishlistRoutes from "./wishlistRoutes";
import productReviewRoutes from "./productReviewRoutes";
import sellerReviewRoutes from "./sellerReviewRoutes";
import sellerPromotionRoutes from "./sellerPromotionRoutes";
import adminRoutes from "./adminRoutes";
import customerTrackingRoutes from "../modules/customer/routes/trackingRoutes";
import deliveryTrackingRoutes from "../modules/delivery/routes/trackingRoutes";
import fcmTokenRoutes from "./fcmTokenRoutes";
import paymentRoutes from "./paymentRoutes";
import sellerWalletRoutes from "./sellerWalletRoutes";
import deliveryWalletRoutes from "./deliveryWalletRoutes";
import adminWithdrawalRoutes from "./adminWithdrawalRoutes";
import adminTranslationRoutes from "./adminTranslationRoutes";
import sellerNotificationRoutes from "./sellerNotificationRoutes";
import customerNotificationRoutes from "./customerNotificationRoutes";
import migrationRoutes from "./migrationRoutes";
import languageRoutes from "./languageRoutes";
import adminLanguageRoutes from "./adminLanguageRoutes";
import shippingRoutes from "./shippingRoutes";
import adminInventoryRoutes from "./adminInventoryRoutes";
import adminBannerRoutes from "./adminBannerRoutes";
import customerBannerRoutes from "./customerBannerRoutes";

import {
  createOrder,
  getMyOrders,
  getOrderById,
  cancelOrder,
  switchOrderToCod,
  requestCustomerReturn,
  updateOrderNotes,
  refreshDeliveryOtp,
} from "../modules/customer/controllers/customerOrderController";

const router = Router();

// Health check route
router.get("/health", (_req, res) => {
  res.json({
    status: "OK",
    message: "API is healthy",
    timestamp: new Date().toISOString(),
  });
});

// Public global commerce channels availability endpoint
router.get("/config/commerce-channels", async (_req, res) => {
  try {
    const { getCommerceChannels } = await import("../services/commerceChannelService");
    const channels = await getCommerceChannels();
    return res.status(200).json({
      success: true,
      data: channels,
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      message: err.message || "Failed to fetch commerce channels",
    });
  }
});

// Public Language routes (languages list & UI translations)
router.use("/languages", languageRoutes);

// Authentication routes
router.use("/auth/admin", adminAuthRoutes);
router.use("/auth/seller", sellerAuthRoutes);
router.use("/auth/customer", customerAuthRoutes);
router.use("/auth/delivery", deliveryAuthRoutes);

// FCM Token routes (protected - requires authentication)
router.use("/fcm-tokens", authenticate, fcmTokenRoutes);

// Admin language management routes
router.use("/admin/languages", adminLanguageRoutes);

// Public Delivery Policy & Help endpoints (accessible without authentication)
router.get("/delivery/policy", async (req, res) => {
  try {
    const { default: Policy } = await import("../models/Policy");
    const docType = (req.query.type || req.query.docType || "").toString().toLowerCase();
    let query: any = { type: "delivery", isActive: true };
    if (docType === "privacy") {
      query.title = { $regex: /privacy/i };
    } else if (docType === "terms") {
      query.title = { $regex: /terms|condition/i };
    }

    let policy = await Policy.findOne(query).sort({ createdAt: -1 });
    if (!policy && docType) {
      policy = await Policy.findOne({ type: "delivery", isActive: true }).sort({ createdAt: -1 });
    }

    return res.status(200).json({
      success: true,
      data: policy,
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      message: err.message,
    });
  }
});

router.get("/delivery/help", async (req, res, next) => {
  try {
    const { getHelpSupport } = await import("../modules/delivery/controllers/deliveryDashboardController");
    return getHelpSupport(req, res, next);
  } catch (err) {
    return next(err);
  }
});

// Public Seller FAQs (the /seller/faq page is reachable before login)
router.get("/seller/faqs", async (_req, res) => {
  try {
    const { default: FAQ, activeFaqQuery } = await import("../models/FAQ");
    const faqs = await FAQ.find(activeFaqQuery("seller"))
      .select("question answer category translations order")
      .sort({ order: 1, createdAt: -1 });
    return res.status(200).json({ success: true, data: faqs });
  } catch (err: any) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// Public Seller Policy endpoint (accessible without authentication)
router.get("/seller/policy", async (_req, res) => {
  try {
    const { default: Policy } = await import("../models/Policy");
    const policy = await Policy.findOne({ type: "seller", isActive: true }).sort({ createdAt: -1 });
    return res.status(200).json({
      success: true,
      data: policy,
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      message: err.message,
    });
  }
});

// Delivery routes (protected)
router.use(
  "/delivery",
  authenticate,
  requireUserType("Delivery"),
  deliveryRoutes
);
router.use(
  "/delivery",
  authenticate,
  requireUserType("Delivery"),
  deliveryTrackingRoutes
);

// Seller notifications
router.use("/seller", sellerNotificationRoutes);

// Customer notifications
router.use("/customer", customerNotificationRoutes);

// Customer routes - Specific routes MUST be registered before general /customer route
// to prevent Express from matching the broader route first
router.use("/customer/search", customerSearchRoutes);
router.use("/customer/products", customerProductRoutes);
router.use("/customer/categories", customerCategoryRoutes);

// Tracking routes (must be before general /customer/orders/:id route)
router.use("/customer", customerTrackingRoutes);

// Customer orders route - direct registration to avoid module loading issue
console.log("🔥 REGISTERING CUSTOMER ORDER ROUTES");
router.post(
  "/customer/orders",
  (_req, _res, next) => {
    console.log("✅ POST /customer/orders ROUTE MATCHED!");
    next();
  },
  authenticate,
  requireUserType("Customer"),
  createOrder
);
router.get("/customer/orders", authenticate, requireUserType("Customer"), getMyOrders);
router.get("/customer/orders/:id", authenticate, requireUserType("Customer"), getOrderById);
router.post("/customer/orders/:id/cancel", authenticate, requireUserType("Customer"), cancelOrder);
router.post("/customer/orders/:id/switch-to-cod", authenticate, requireUserType("Customer"), switchOrderToCod);
router.post("/customer/orders/:id/return", authenticate, requireUserType("Customer"), requestCustomerReturn);
router.patch("/customer/orders/:id/notes", authenticate, requireUserType("Customer"), updateOrderNotes);
router.post("/customer/orders/:id/refresh-otp", authenticate, requireUserType("Customer"), refreshDeliveryOtp);

router.use("/customer/coupons", customerCouponRoutes);
router.use("/customer/addresses", customerAddressRoutes);
router.use("/customer/home", customerHomeRoutes);
router.use("/customer/cart", customerCartRoutes);
router.use("/customer/wishlist", wishlistRoutes);
router.use("/customer/reviews", productReviewRoutes);
// Customer Banners (public — no auth required)
router.use("/customer/banners", customerBannerRoutes);
// General customer route (must be last to avoid intercepting specific routes)
router.use("/customer", customerRoutes);

// Seller dashboard routes
router.use("/seller/dashboard", dashboardRoutes);

// Seller review routes (protected, seller only)
router.use("/seller/reviews", sellerReviewRoutes);

// Seller Buy X Get Y offers (protected, seller only, seller-funded)
router.use("/seller/promotions", sellerPromotionRoutes);

// Seller management routes (protected, admin only)
router.use("/sellers", sellerRoutes);

// Admin routes (protected, admin only)
router.use("/admin", adminRoutes);
router.use("/admin", migrationRoutes);
// Admin Inventory Management routes
router.use("/admin/inventory", adminInventoryRoutes);
// Admin Banner Management routes
router.use("/admin/banners", adminBannerRoutes);

// Upload routes (protected)
router.use("/upload", uploadRoutes);

// Product routes (protected, seller only)
router.use("/products", productRoutes);

// Category routes (protected, seller/admin)
router.use("/categories", categoryRoutes);

// Header Category Routes
router.use("/header-categories", headerCategoryRoutes);

// Order routes (protected, seller only)
router.use("/orders", orderRoutes);
router.use("/seller/orders", orderRoutes);

// Return routes (protected, seller only)
router.use("/returns", returnRoutes);

// Report routes (protected, seller only)
router.use("/seller/reports", reportRoutes);

// Wallet routes (protected, seller only)
router.use("/seller/wallet", walletRoutes);

// Tax routes (protected, seller/admin)
router.use("/seller/taxes", taxRoutes);

// Payment routes (Razorpay integration)
router.use("/payment", paymentRoutes);

// Seller wallet routes (protected, seller only)
router.use("/seller/wallet-new", authenticate, requireUserType("Seller"), sellerWalletRoutes);

// Delivery wallet routes (protected, delivery only)
router.use("/delivery/wallet", authenticate, requireUserType("Delivery"), deliveryWalletRoutes);

// Admin withdrawal management routes (protected, admin only)
router.use("/admin/withdrawals", authenticate, requireUserType("Admin"), adminWithdrawalRoutes);

// Admin translation routes (protected, admin only)
router.use("/admin/translation", adminTranslationRoutes);

// Shipping & Webhook routes
router.use("/shipping", shippingRoutes);

// Add more routes here
// router.use('/users', userRoutes);

export default router;
