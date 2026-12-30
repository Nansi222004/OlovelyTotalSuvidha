import { Router } from "express";
import { authenticate, authorize, requireUserType } from "../middleware/auth";

// Dashboard Controllers
import * as dashboardController from "../modules/admin/controllers/adminDashboardController";

// Product Controllers
import * as productController from "../modules/admin/controllers/adminProductController";

// Order Controllers
import * as orderController from "../modules/admin/controllers/adminOrderController";

// Return Controllers
import * as returnController from "../modules/admin/controllers/adminReturnController";

// Customer Controllers
import * as customerController from "../modules/admin/controllers/adminCustomerController";

// Delivery Controllers
import * as deliveryController from "../modules/admin/controllers/adminDeliveryController";

// Settings Controllers
import * as settingsController from "../modules/admin/controllers/adminSettingsController";

// Coupon Controllers
import * as couponController from "../modules/admin/controllers/adminCouponController";

// Notification Controllers
import * as notificationController from "../modules/admin/controllers/adminNotificationController";

// Wallet Controllers
import * as walletController from "../modules/admin/controllers/adminWalletController";
import * as withdrawalController from "../modules/admin/controllers/adminWithdrawalController";



// Tax Controllers
import * as taxController from "../modules/admin/controllers/adminTaxController";
import * as reviewController from "../modules/admin/controllers/adminReviewController";

// Cash Collection Controllers
import * as cashCollectionController from "../modules/admin/controllers/adminCashCollectionController";
import * as courierCodController from "../modules/admin/controllers/adminCourierCodController";
import * as courierShipmentController from "../modules/admin/controllers/adminCourierShipmentController";

// FAQ Controllers
import * as faqController from "../modules/admin/controllers/adminFAQController";

// Support Ticket Controllers
import * as supportController from "../modules/admin/controllers/adminSupportController";

// Role Controllers - Manage Roles functionality removed
// import * as roleController from "../modules/admin/controllers/adminRoleController";

import * as policyController from "../modules/admin/controllers/adminPolicyController";
import * as sellerController from "../modules/admin/controllers/adminSellerController";

// Profile Controllers
import * as profileController from "../modules/admin/controllers/adminProfileController";

// Shop Controllers (Shop by Store)
import {
  createShop,
  getAllShops,
  getShopById,
  updateShop,
  deleteShop,
} from "../modules/admin/controllers/adminShopController";

// System User Controllers
import * as systemUserController from "../modules/admin/controllers/adminSystemUserController";

// Home Section Controllers
import * as homeSectionController from "../modules/admin/controllers/adminHomeSectionController";

// Bestseller Card Controllers
import * as bestsellerCardController from "../modules/admin/controllers/adminBestsellerCardController";

// Lowest Prices Controllers
import * as lowestPricesController from "../modules/admin/controllers/adminLowestPricesController";

// PromoStrip Controllers
import * as promoStripController from "../modules/admin/controllers/adminPromoStripController";

const router = Router();

// All routes require admin authentication
router.use(authenticate);
router.use(requireUserType("Admin"));

// ==================== Profile Routes ====================
router.get("/profile", profileController.getProfile);
router.put("/profile", profileController.updateProfile);

// ==================== Dashboard Routes ====================
router.get("/dashboard/stats", dashboardController.getDashboardStatsController);
router.get(
  "/dashboard/analytics",
  dashboardController.getSalesAnalyticsController
);
router.get(
  "/dashboard/top-sellers",
  dashboardController.getTopSellersController
);
router.get(
  "/dashboard/recent-orders",
  dashboardController.getRecentOrdersController
);
router.get(
  "/dashboard/sales-by-location",
  dashboardController.getSalesByLocationController
);
router.get(
  "/dashboard/today-sales",
  dashboardController.getTodaySalesController
);
router.get(
  "/dashboard/order-analytics",
  dashboardController.getOrderAnalyticsController
);

// ==================== Category Routes ====================
router.post("/categories", productController.createCategory);
router.get("/categories", productController.getCategories);
router.post("/categories/bulk-delete", productController.bulkDeleteCategories);
router.put("/categories/reorder", productController.updateCategoryOrder);
router.put("/categories/:id", productController.updateCategory);
router.delete("/categories/:id", productController.deleteCategory);
router.patch("/categories/:id/status", productController.toggleCategoryStatus);

// ==================== SubCategory Routes ====================
router.post("/subcategories", productController.createSubCategory);
router.get("/subcategories", productController.getSubCategories);
router.put("/subcategories/:id", productController.updateSubCategory);
router.delete("/subcategories/:id", productController.deleteSubCategory);

// ==================== Brand Routes ====================
router.post("/brands", productController.createBrand);
router.get("/brands", productController.getBrands);
router.put("/brands/:id", productController.updateBrand);
router.delete("/brands/:id", productController.deleteBrand);

// ==================== Product Routes ====================
router.post("/products", productController.createProduct);
router.get("/products", productController.getProducts);
router.get("/products/barcode/generate", productController.generateCandidateBarcode);
router.post("/products/barcode/generate", productController.generateCandidateBarcode);
// Product order functionality removed
// router.put("/products/order", productController.updateProductOrder);
router.post("/products/bulk-import", productController.bulkImportProducts);
router.put("/products/bulk-update", productController.bulkUpdateProducts);
router.get("/products/:id", productController.getProductById);
router.post("/products/:id/barcode/generate", productController.generateProductBarcode);
router.put("/products/:id", productController.updateProduct);
router.delete("/products/:id", productController.deleteProduct);
// Product approval no longer needed - products show directly in list
// router.patch("/products/:id/approve", productController.approveProductRequest);

// ==================== Order Routes ====================
router.get("/orders", orderController.getAllOrders);
router.get("/orders/status/:status", orderController.getOrdersByStatus);
router.get("/settlement", orderController.getSettlementOrders);
router.get("/orders/pending-alerts", orderController.getPendingOrderAlerts);
router.get("/orders/:id", orderController.getOrderById);
router.get("/orders/:id/shipping-label", orderController.getAdminOrderShippingLabel);
router.get("/orders/:id/cod-breakdown", orderController.getOrderCODBreakdown);
router.get("/orders/:id/earning-breakdown", orderController.getOrderEarningBreakdown);
router.get("/orders/:id/shipping-recovery", orderController.getOrderShippingRecovery);
router.post("/orders/:id/shipping-recovery/refresh", orderController.refreshOrderShippingRecovery);
router.patch("/orders/:id/mark-cod-paid", orderController.markOrderCODPaid);
router.patch("/orders/:id/status", orderController.updateOrderStatus);
router.get(
  "/orders/:id/available-delivery-partners",
  orderController.getAvailableDeliveryPartners
);
router.patch("/orders/:id/assign-delivery", orderController.assignDeliveryBoy);
router.get("/orders/export/csv", orderController.exportOrders);

// ==================== Return Request Routes ====================
router.get("/return-requests", orderController.getReturnRequests);
router.get("/return-requests/:id", orderController.getReturnRequestById);
router.put("/return-requests/:id", orderController.processReturnRequest);
// Legacy route support if needed, but frontend uses /return-requests
router.patch("/returns/:id/process", orderController.processReturnRequest);

// Return management routes (extended lifecycle, DP assignment)
router.get("/returns", returnController.getAdminReturns);
router.get("/returns/:id/detail", returnController.getAdminReturnById);
router.post("/return-requests/:id/assign-delivery", returnController.assignDeliveryPartnerToReturn);
router.get("/delivery/available-for-return", returnController.getAvailableDeliveryPartnersForReturn);

// ==================== Customer Routes ====================
// ==================== Product Reviews Routes ====================
router.get("/reviews/stats", reviewController.getReviewStats);
router.get("/reviews", reviewController.getAllReviews);
router.patch("/reviews/:id/status", reviewController.updateReviewStatus);

router.get("/customers", customerController.getAllCustomers);
router.get("/customers/:id", customerController.getCustomerById);
router.patch("/customers/:id/status", customerController.updateCustomerStatus);
router.get("/customers/:id/orders", customerController.getCustomerOrders);

// ==================== Delivery Routes ====================
router.post("/delivery", deliveryController.createDeliveryBoy);
router.get("/delivery", deliveryController.getAllDeliveryBoys);
router.get("/delivery/:id", deliveryController.getDeliveryBoyById);
router.put("/delivery/:id", deliveryController.updateDeliveryBoy);
router.patch("/delivery/:id/status", deliveryController.updateDeliveryStatus);
router.patch(
  "/delivery/:id/availability",
  deliveryController.updateDeliveryBoyAvailability
);
router.delete("/delivery/:id", deliveryController.deleteDeliveryBoy);
router.get(
  "/delivery/:id/assignments",
  deliveryController.getDeliveryAssignments
);
router.post("/delivery/:id/collect-cash", deliveryController.collectCash);
router.get(
  "/delivery/:id/cash-collections",
  deliveryController.getDeliveryBoyCashCollections
);

// ==================== Settings Routes ====================
router.get("/settings", settingsController.getAppSettings);
router.put("/settings", settingsController.updateAppSettings);

// ==================== Coupon Routes ====================
router.post("/coupons", couponController.createCoupon);
router.get("/coupons", couponController.getCoupons);
router.get("/coupons/:id", couponController.getCouponById);
router.put("/coupons/:id", couponController.updateCoupon);
router.delete("/coupons/:id", couponController.deleteCoupon);
router.post("/coupons/validate", couponController.validateCoupon);

// ==================== Notification Routes ====================
router.post("/notifications", notificationController.createNotification);
router.get("/notifications", notificationController.getNotifications);
router.get("/notifications/:id", notificationController.getNotificationById);
router.put("/notifications/:id", notificationController.updateNotification);
router.delete("/notifications/:id", notificationController.deleteNotification);
router.post("/notifications/:id/send", notificationController.sendNotification);
router.patch("/notifications/:id/read", notificationController.markAsRead);
router.patch(
  "/notifications/read-all",
  notificationController.markMultipleAsRead
);
router.patch(
  "/notifications/mark-read",
  notificationController.markMultipleAsRead
); // Legacy support

// ==================== Wallet & Withdrawal Routes ====================
router.get("/financial/dashboard", walletController.getFinancialDashboard);
router.get("/wallet/earnings", walletController.getAdminEarnings);
router.get("/wallet/commissions", walletController.getAdminCommissions);
router.get("/wallet/transactions", walletController.getWalletTransactions);
router.get("/wallet/summary", walletController.getWalletSummary);
router.post("/wallet/transfer", walletController.createManualTransfer);
router.get("/wallet/withdrawals", withdrawalController.getAllWithdrawals);
router.post("/wallet/withdrawal/process", walletController.processWithdrawalWrapper);

// Direct withdrawal routes (if used elsewhere)
router.put("/withdrawals/:id/approve", withdrawalController.approveWithdrawal);
router.put("/withdrawals/:id/reject", withdrawalController.rejectWithdrawal);
router.put("/withdrawals/:id/complete", withdrawalController.completeWithdrawal);



// ==================== Tax Routes ====================
router.get("/taxes", taxController.getTaxes);
router.get("/taxes/:id", taxController.getTaxById);
router.post("/taxes", taxController.createTax);
router.put("/taxes/:id", taxController.updateTax);
router.patch("/taxes/:id/status", taxController.updateTaxStatus);
router.delete("/taxes/:id", taxController.deleteTax);

// ==================== Courier (Shiprocket) COD Settlement (B-4) ====================
router.get("/courier-cod/summary", courierCodController.getSummary);
router.get("/courier-cod/settlements", courierCodController.getSettlements);
router.post("/courier-cod/settlements/:orderId/cancel", courierCodController.cancelSettlement);
router.get("/courier-cod/remittances", courierCodController.getRemittances);
router.post("/courier-cod/remittances", courierCodController.createRemittance);

// ==================== Courier (Shiprocket) Shipments ====================
router.get("/courier-shipments", courierShipmentController.getCourierShipments);
router.post("/courier-shipments/:orderId/:groupId/cancel-sync", courierShipmentController.cancelOrSyncCourierShipment);

// ==================== Cash Collection Routes ====================
router.get("/cash-collections", cashCollectionController.getCashCollections);
router.get(
  "/cash-collections/:id",
  cashCollectionController.getCashCollectionById
);
router.post("/cash-collections", cashCollectionController.createCashCollection);
router.put(
  "/cash-collections/:id",
  cashCollectionController.updateCashCollection
);
router.patch(
  "/cash-collections/:id/confirm",
  cashCollectionController.confirmCashCollection
);
router.delete(
  "/cash-collections/:id",
  cashCollectionController.deleteCashCollection
);

// ==================== FAQ Routes ====================
router.get("/faqs", faqController.getFAQs);
// Must be registered before "/faqs/:id", otherwise "order" is taken as an FAQ id.
router.put("/faqs/order", faqController.updateFAQOrder);
router.get("/faqs/:id", faqController.getFAQById);
router.post("/faqs", faqController.createFAQ);
router.put("/faqs/:id", faqController.updateFAQ);
router.patch("/faqs/:id/status", faqController.updateFAQStatus);
router.delete("/faqs/:id", faqController.deleteFAQ);

// ==================== Support Ticket Routes ====================
router.get("/support/tickets", supportController.getAllTickets);
router.get("/support/tickets/:id", supportController.getTicketById);
router.post("/support/tickets/:id/messages", supportController.sendAdminMessage);
router.patch("/support/tickets/:id/status", supportController.updateTicketStatus);
router.patch("/support/tickets/:id/priority", supportController.updateTicketPriority);

// ==================== Role Routes ====================
// Manage Roles functionality removed from admin panel
// router.get("/roles/permissions", roleController.getPermissions);
// router.get("/roles", roleController.getRoles);
// router.get("/roles/:id", roleController.getRoleById);
// router.post("/roles", roleController.createRole);
// router.put("/roles/:id", roleController.updateRole);
// router.delete("/roles/:id", roleController.deleteRole);

// ==================== Policy Routes ====================
router.post("/policies", policyController.createPolicy);
router.get("/policies", policyController.getPolicies);
router.put("/policies/:id", policyController.updatePolicy);
router.delete("/policies/:id", policyController.deletePolicy);

// ==================== Seller Routes ====================
router.get("/sellers", sellerController.getAllSellers);

// ==================== Shop Management ====================
// Legacy routes (keep for backward compatibility)
router.post("/shop/create", createShop);
router.get("/shops", getAllShops);
router.get("/shop/:id", getShopById);
router.put("/shop/:id", updateShop);
router.delete("/shop/:id", deleteShop);

// Shop by Store routes (matching frontend API expectations)
router.post("/shop-by-stores", createShop);
router.get("/shop-by-stores", getAllShops);
router.get("/shop-by-stores/:id", getShopById);
router.put("/shop-by-stores/:id", updateShop);
router.delete("/shop-by-stores/:id", deleteShop);

// ==================== System User Routes ====================
router.get("/system-users", systemUserController.getAllSystemUsers);
router.get("/system-users/:id", systemUserController.getSystemUserById);
router.post("/system-users", authorize("Super Admin"), systemUserController.createSystemUser);
router.put("/system-users/:id", authorize("Super Admin"), systemUserController.updateSystemUser);
router.delete("/system-users/:id", authorize("Super Admin"), systemUserController.deleteSystemUser);

// ==================== Home Section Routes ====================
router.get("/home-sections", homeSectionController.getHomeSections);
router.get("/home-sections/:id", homeSectionController.getHomeSectionById);
router.post("/home-sections", homeSectionController.createHomeSection);
router.put("/home-sections/reorder", homeSectionController.reorderHomeSections);
router.put("/home-sections/:id", homeSectionController.updateHomeSection);
router.delete("/home-sections/:id", homeSectionController.deleteHomeSection);

// ==================== Bestseller Card Routes ====================
router.get("/bestseller-cards", bestsellerCardController.getBestsellerCards);
router.get("/bestseller-cards/:id", bestsellerCardController.getBestsellerCardById);
router.post("/bestseller-cards", bestsellerCardController.createBestsellerCard);
router.put("/bestseller-cards/reorder", bestsellerCardController.reorderBestsellerCards);
router.put("/bestseller-cards/:id", bestsellerCardController.updateBestsellerCard);
router.delete("/bestseller-cards/:id", bestsellerCardController.deleteBestsellerCard);

// ==================== Lowest Prices Product Routes ====================
router.get("/lowest-prices-products", lowestPricesController.getLowestPricesProducts);
router.get("/lowest-prices-products/:id", lowestPricesController.getLowestPricesProductById);
router.post("/lowest-prices-products", lowestPricesController.createLowestPricesProduct);
router.put("/lowest-prices-products/reorder", lowestPricesController.reorderLowestPricesProducts);
router.put("/lowest-prices-products/:id", lowestPricesController.updateLowestPricesProduct);
router.delete("/lowest-prices-products/:id", lowestPricesController.deleteLowestPricesProduct);

// ==================== PromoStrip Routes ====================
router.get("/promo-strips", promoStripController.getAllPromoStrips);
router.get("/promo-strips/:id", promoStripController.getPromoStripById);
router.post("/promo-strips", promoStripController.createPromoStrip);
router.put("/promo-strips/:id", promoStripController.updatePromoStrip);
router.delete("/promo-strips/:id", promoStripController.deletePromoStrip);

export default router;
