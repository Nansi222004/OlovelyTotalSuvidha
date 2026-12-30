import { Router } from "express";
import * as customerController from "../modules/customer/controllers/customerController";
import { authenticate, requireUserType } from "../middleware/auth";
import AppSettings from "../models/AppSettings";

const router = Router();

// Get public app settings (app name, logo, delivery time, etc.)
router.get("/app-settings", async (_req, res) => {
  try {
    let settings = await AppSettings.findOne().select("-platformQuickCommerceFulfillment");
    if (!settings) {
      settings = await AppSettings.create({
        appName: "Olovely Total Suvidha",
        appLogo: "/assets/olovelylogo_transparent.png",
        estimatedDeliveryTime: "12-15 mins",
      });
    }
    return res.status(200).json({
      success: true,
      data: settings,
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      message: err.message,
    });
  }
});

// Get customer profile (protected route)
router.get("/profile", authenticate, requireUserType("Customer"), customerController.getProfile);

// Update customer profile (protected route)
router.put("/profile", authenticate, requireUserType("Customer"), customerController.updateProfile);

// Self-service delete customer account (protected route, customer only)
router.delete("/account", authenticate, requireUserType("Customer"), customerController.deleteAccount);

// Update customer location (protected route)
router.post("/location", authenticate, requireUserType("Customer"), customerController.updateLocation);

// Update customer language preference (protected route)
router.put("/language", authenticate, requireUserType("Customer"), customerController.updateLanguagePreference);

import * as walletController from "../modules/customer/controllers/customerWalletController";
import * as supportController from "../modules/customer/controllers/customerSupportController";

// Customer Wallet routes (protected)
router.get("/wallet/balance", authenticate, requireUserType("Customer"), walletController.getCustomerWalletBalance);
router.get("/wallet/transactions", authenticate, requireUserType("Customer"), walletController.getCustomerWalletTransactions);

// Customer Support Contact route (optional authentication)
const optionalAuthenticate = (req: any, res: any, next: any) => {
  const token = req.headers.authorization?.split(" ")[1];
  if (!token) return next();
  return authenticate(req, res, next);
};

router.post("/support/contact", optionalAuthenticate, supportController.submitCustomerSupport);

// Customer Support Ticket routes (authenticated)
router.post("/support/tickets", authenticate, requireUserType("Customer"), supportController.createTicket);
router.get("/support/tickets", authenticate, requireUserType("Customer"), supportController.getMyTickets);
router.get("/support/tickets/:idOrNumber", authenticate, requireUserType("Customer"), supportController.getTicketDetail);
router.post("/support/tickets/:id/messages", authenticate, requireUserType("Customer"), supportController.sendCustomerMessage);
router.post("/support/tickets/:id/close", authenticate, requireUserType("Customer"), supportController.closeCustomerTicket);

import FAQ, { activeFaqQuery } from "../models/FAQ";
import Policy from "../models/Policy";
import {
  checkPincodeServiceability,
  getTracking,
} from "../modules/customer/controllers/customerShippingController";

// Customer Shipping routes
router.get("/shipping/serviceability", checkPincodeServiceability);
router.get("/shipping/tracking/:awbNumber", authenticate, requireUserType("Customer"), getTracking);
router.get("/shipping/track/:awbNumber", authenticate, requireUserType("Customer"), getTracking);

// Get active FAQs for customer app
router.get("/faqs", async (_req, res) => {
  try {
    // Only customer FAQs (seller/delivery FAQs have their own endpoints)
    const faqs = await FAQ.find(activeFaqQuery("customer")).sort({ order: 1, createdAt: -1 });
    return res.status(200).json({
      success: true,
      data: faqs,
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      message: err.message,
    });
  }
});

// Get active Customer App Policy
router.get("/policy", async (_req, res) => {
  try {
    const policy = await Policy.findOne({ type: "customer", isActive: true }).sort({ createdAt: -1 });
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

export default router;

