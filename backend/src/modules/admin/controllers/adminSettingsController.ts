import { Request, Response } from "express";
import { asyncHandler } from "../../../utils/asyncHandler";
import AppSettings from "../../../models/AppSettings";
import Seller from "../../../models/Seller";
import {
  getCommerceChannels,
  validateChannelsState,
  invalidateCommerceChannelCache,
} from "../../../services/commerceChannelService";
import { cache } from "../../../utils/cache";
import { GSTIN_PATTERN, normalizeStateCode, validateStateIdentity } from "../../../utils/indianStates";
import { validatePlatformQuickCommerceFulfillment } from "../../../services/productServiceabilityService";
import { validateCourierChargeSettings } from "../../../services/cartChargesService";

/**
 * Get app settings
 */
export const getAppSettings = asyncHandler(
  async (_req: Request, res: Response) => {
    let settings = await AppSettings.findOne();

    // Create default settings if none exist
    if (!settings) {
      settings = await AppSettings.create({
        appName: "Olovely Total Suvidha",
        appLogo: "/assets/olovelylogo_transparent.png",
        estimatedDeliveryTime: "12-15 mins",
        commerceChannels: {
          quickCommerceEnabled: true,
          ecommerceEnabled: true,
        },
      });
    }

    return res.status(200).json({
      success: true,
      message: "App settings fetched successfully",
      data: settings,
    });
  }
);

/**
 * Update app settings
 */
export const updateAppSettings = asyncHandler(
  async (req: Request, res: Response) => {
    const updateData = req.body;
    updateData.updatedBy = (req as any).user?.userId;

    if (Object.prototype.hasOwnProperty.call(updateData, "globalCommissionRate")) {
      const rate = Number(updateData.globalCommissionRate);
      if (!Number.isFinite(rate) || rate < 0 || rate > 100) {
        return res.status(400).json({
          success: false,
          message: "Global Commission Rate must be a number between 0 and 100.",
        });
      }
      updateData.globalCommissionRate = rate;
    }

    let settings = await AppSettings.findOne();

    if (Object.prototype.hasOwnProperty.call(updateData, "platformQuickCommerceFulfillment")) {
      const incoming = updateData.platformQuickCommerceFulfillment;
      const validation = validatePlatformQuickCommerceFulfillment(incoming);
      if (!validation.valid) {
        return res.status(400).json({
          success: false,
          code: "PLATFORM_QC_FULFILLMENT_NOT_CONFIGURED",
          message: validation.message,
        });
      }
      updateData.platformQuickCommerceFulfillment = {
        warehouseName: String(incoming.warehouseName).trim(),
        warehouseAddress: String(incoming.warehouseAddress).trim(),
        city: String(incoming.city).trim(),
        state: String(incoming.state).trim(),
        pincode: String(incoming.pincode).trim(),
        latitude: Number(incoming.latitude),
        longitude: Number(incoming.longitude),
        serviceRadiusKm: Number(incoming.serviceRadiusKm),
      };
    }

    const billingKeys = [
      "businessName", "companyAddress", "companyCity", "companyState",
      "companyPincode", "gstin", "stateCode", "gstEnabled", "gstRate",
    ];
    const isBillingUpdate = billingKeys.some((key) => Object.prototype.hasOwnProperty.call(updateData, key));

    if (isBillingUpdate) {
      const current = settings?.toObject() || {};
      const effective = { ...current, ...updateData } as any;
      const businessName = String(effective.businessName || "").trim();
      const companyAddress = String(effective.companyAddress || "").trim();
      const companyState = String(effective.companyState || "").trim();
      const stateCode = normalizeStateCode(effective.stateCode);
      const gstin = String(effective.gstin || "").trim().toUpperCase();
      const stateIdentity = validateStateIdentity(companyState, stateCode);

      if (!businessName) {
        return res.status(400).json({ success: false, message: "Business name is required." });
      }
      if (!companyState || !stateCode || !stateIdentity.valid) {
        return res.status(400).json({
          success: false,
          message: "A valid business state and its matching GST state code are required.",
        });
      }
      if (effective.gstEnabled && (!companyAddress || !/^\d{6}$/.test(String(effective.companyPincode || "").trim()) || !gstin)) {
        return res.status(400).json({
          success: false,
          message: "GSTIN, registered business address, and a 6-digit pincode are required when GST billing is enabled.",
        });
      }
      if (gstin && (!GSTIN_PATTERN.test(gstin) || gstin.slice(0, 2) !== stateIdentity.code)) {
        return res.status(400).json({
          success: false,
          message: "GSTIN is invalid or its state prefix does not match the selected business state.",
        });
      }

      updateData.businessName = businessName;
      updateData.companyAddress = companyAddress;
      updateData.companyState = stateIdentity.name;
      updateData.stateCode = stateIdentity.code;
      updateData.gstin = gstin;
    }

    // ── COURIER SHIPPING & COD CHARGES ─────────────────────────────────────
    const normalizeCodChargeConfig = (incoming: any, current: any) => ({
      enabled: incoming.enabled !== undefined ? incoming.enabled === true : current.enabled === true,
      type: incoming.type ?? current.type ?? "FIXED",
      value: Number(incoming.value ?? current.value ?? 0),
      minCharge: Number(incoming.minCharge ?? current.minCharge ?? 0),
      maxCharge: Number(incoming.maxCharge ?? current.maxCharge ?? 0),
    });

    const courierChargeKeys = [
      "ecommerceShippingEnabled",
      "ecommerceShippingFee",
      "codChargeConfig",
      "quickCommerceCodChargeConfig",
      "codAvailability",
    ];
    if (courierChargeKeys.some((key) => Object.prototype.hasOwnProperty.call(updateData, key))) {
      if (updateData.codChargeConfig && typeof updateData.codChargeConfig === "object") {
        const current: any = (settings?.toObject() as any)?.codChargeConfig || {};
        updateData.codChargeConfig = normalizeCodChargeConfig(updateData.codChargeConfig, current);
      }
      if (updateData.quickCommerceCodChargeConfig && typeof updateData.quickCommerceCodChargeConfig === "object") {
        const current: any = (settings?.toObject() as any)?.quickCommerceCodChargeConfig || {};
        updateData.quickCommerceCodChargeConfig = normalizeCodChargeConfig(updateData.quickCommerceCodChargeConfig, current);
      }
      if (updateData.codAvailability && typeof updateData.codAvailability === "object") {
        const current: any = (settings?.toObject() as any)?.codAvailability || {};
        const incoming = updateData.codAvailability;
        updateData.codAvailability = {
          quickCommerce: incoming.quickCommerce !== undefined ? incoming.quickCommerce !== false : current.quickCommerce !== false,
          ecommerce: incoming.ecommerce !== undefined ? incoming.ecommerce !== false : current.ecommerce !== false,
        };
      }
      const effective = { ...(settings?.toObject() || {}), ...updateData } as any;
      const chargeError = validateCourierChargeSettings(effective);
      if (chargeError) {
        return res.status(400).json({ success: false, message: chargeError });
      }
      if (updateData.ecommerceShippingEnabled !== undefined) {
        updateData.ecommerceShippingEnabled = updateData.ecommerceShippingEnabled !== false;
      }
    }

    // ── COMMERCE CHANNELS INVARIANT VALIDATION ──────────────────────────────
    // Check if commerceChannels update is present in payload (nested or flat)
    const incomingChannels = updateData.commerceChannels || {
      quickCommerceEnabled: updateData.quickCommerceEnabled,
      ecommerceEnabled: updateData.ecommerceEnabled,
    };

    if (
      incomingChannels.quickCommerceEnabled !== undefined ||
      incomingChannels.ecommerceEnabled !== undefined
    ) {
      const currentChannels = {
        quickCommerceEnabled: settings?.commerceChannels?.quickCommerceEnabled !== false,
        ecommerceEnabled: settings?.commerceChannels?.ecommerceEnabled !== false,
      };

      const channelValidation = validateChannelsState(incomingChannels, currentChannels);
      if (!channelValidation.valid) {
        return res.status(400).json({
          success: false,
          message: channelValidation.error || "At least one commerce channel must remain enabled.",
        });
      }

      updateData.commerceChannels = channelValidation.finalState;
      delete updateData.quickCommerceEnabled;
      delete updateData.ecommerceEnabled;
    }

    if (!settings) {
      settings = await AppSettings.create(updateData);
    } else {
      settings = await AppSettings.findOneAndUpdate({ _id: settings._id }, updateData, {
        new: true,
        runValidators: true,
      });
    }

    // Sync GSTIN and business name to canonical platform seller if provided
    if (updateData.gstin !== undefined) {
      await Seller.findOneAndUpdate(
        { isPlatform: true },
        {
          taxNumber: updateData.gstin.trim(),
          taxName: "GSTIN",
          ...(updateData.businessName ? { storeName: updateData.businessName.trim() } : {}),
        }
      );
    }

    // Invalidate centralized channel cache and category cache immediately
    invalidateCommerceChannelCache();
    cache.clear();

    return res.status(200).json({
      success: true,
      message: "App settings updated successfully",
      data: settings,
    });
  }
);

