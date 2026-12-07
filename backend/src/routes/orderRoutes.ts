import { Router } from "express";
import {
  getOrders,
  getOrderById,
  getOrderCODBreakdown,
  getOrderEarningBreakdownSeller,
  getSettlementOrders,
  markOrderCODPaidSeller,
  updateOrderStatus,
  getPendingOrderAlerts,
  getAvailableDeliveryPartners,
  assignDeliveryBoySeller,
  getShippingLabel,
  getSellerOrderTracking,
  getSellerCourierShipments,
  retrySellerCourierShipment,
  syncSellerCourierShipment,
} from "../modules/seller/controllers/orderController";
import { authenticate, requireUserType, requireApprovedUser } from "../middleware/auth";

const router = Router();

// All routes require authentication, seller user type, and operational approval
router.use(authenticate);
router.use(requireUserType("Seller"));
router.use(requireApprovedUser);

// Get seller's orders with filters
router.get("/", getOrders);
// Pending actionable order alerts (must be before /:id)
router.get("/pending-alerts", getPendingOrderAlerts);
// Settlement page (must be before /:id)
router.get("/settlement", getSettlementOrders);
// Seller courier (Shiprocket) shipments list (must be before /:id)
router.get("/courier-shipments", getSellerCourierShipments);

// Live rider tracking for a seller's Quick Commerce order
router.get("/:id/tracking", getSellerOrderTracking);
// Retry or sync Shiprocket shipment for a seller's order
router.post("/:id/retry-shipment", retrySellerCourierShipment);
router.post("/:id/sync-shipment", syncSellerCourierShipment);
// Shipping label endpoint for 4x6 thermal QC labels or official courier labels
router.get("/:id/shipping-label", getShippingLabel);

// Available delivery partners for manual seller assignment (must be before /:id)
router.get("/:id/available-delivery-partners", getAvailableDeliveryPartners);
// Manual seller delivery assignment
router.patch("/:id/assign-delivery", assignDeliveryBoySeller);
router.post("/:id/assign-delivery", assignDeliveryBoySeller);

// COD breakdown (admin commission, your earning, Self Assign note)
router.get("/:id/cod-breakdown", getOrderCODBreakdown);
// Earning breakdown for any order (COD or Online): your earning, delivery (Self / delivery partner)
router.get("/:id/earning-breakdown", getOrderEarningBreakdownSeller);

// Seller marks COD as paid to admin (order leaves pending settlement list)
router.patch("/:id/mark-cod-paid", markOrderCODPaidSeller);

// Update order status (support both PATCH and PUT)
router.patch("/:id/status", updateOrderStatus);
router.put("/:id/status", updateOrderStatus);

// Get order by ID (must be after specific sub-routes)
router.get("/:id", getOrderById);

export default router;

