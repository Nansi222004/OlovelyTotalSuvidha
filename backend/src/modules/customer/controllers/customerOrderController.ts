import { Request, Response } from "express";
import Order from "../../../models/Order";
import Product from "../../../models/Product";
import OrderItem from "../../../models/OrderItem";
import Customer from "../../../models/Customer";
import Seller from "../../../models/Seller";
import Category from "../../../models/Category";
import { checkWholesaleEligibility, isProductTypeAllowedForCategory } from "../../../utils/categoryChannelHelper";
import mongoose from "mongoose";
import { calculateDistance } from "../../../utils/locationHelper";
import { notifySellersOfOrderUpdate } from "../../../services/sellerNotificationService";
import { sendOrderStatusNotification } from "../../../services/notificationService";
import { generateDeliveryOtp } from "../../../services/deliveryOtpService";
import AppSettings from "../../../models/AppSettings";
import { getRoadDistances } from "../../../services/mapService";
import { computeCustomerDistanceFee } from "../../../services/riderPayService";
import { Server as SocketIOServer } from "socket.io";
import { hasGatewayPaymentForOrder } from "../../../services/paymentService";
import { getOrderItemCommissionRate } from "../../../services/commissionService";
import DeliveryAssignment from "../../../models/DeliveryAssignment";
import { hasActiveLocalDeliveryFulfillment } from "../../../utils/fulfillmentStatus";
import Coupon from "../../../models/Coupon";
import Return from "../../../models/Return";
import { creditWallet, debitWallet } from "../../../services/walletManagementService";
import {
  commitCouponUsage,
  computeCouponDiscount,
  hasReachedPerUserCouponLimit,
  sanitizeTipAmount,
  ICouponLine,
} from "../../../services/couponService";
import { createEcommerceShipment, checkPincode, isCourierGroupPastPickup, requestCourierGroupCancellation } from "../../../services/shipping/shippingService";
import { IFulfillmentGroup } from "../../../models/Order";
import InventoryTransaction from "../../../models/InventoryTransaction";
import { mutateStock } from "../../../services/inventoryService";
import { BogoLine, round2 } from "../../../services/bogoEngine";
import {
  evaluatePromotionsForLines,
  buildAppliedPromotionSnapshots,
  reservePromotionUsage,
  releaseUnpersistedReservation,
  releasePromotionUsageSafely,
} from "../../../services/promotionService";
import { resolveAvailableStock } from "../../../utils/stockHelper";
import {
  evaluateFirstOrderFreeShipping,
  atomicallyClaimFirstOrderFreeShipping,
  releaseFirstOrderFreeShippingClaim,
} from "../../../services/shipping/shippingPromotionService";
import { getCommerceChannels } from "../../../services/commerceChannelService";
import { resolveProductTaxRate } from "../../../services/productTaxService";
import { resolveInventoryOwner, isSellerShopClosed, shopClosedMessage } from "../../../utils/inventoryHelper";
import { evaluateSmallCart, evaluateCourierShipping, evaluateChannelCodCharges, evaluateCodAvailability } from "../../../services/cartChargesService";
import {
  evaluatePlatformQuickCommerce,
  evaluateSellerQuickCommerce,
  PLATFORM_QC_NOT_CONFIGURED,
} from "../../../services/productServiceabilityService";
import { buildExchangeReplacement, ReturnLogisticsError } from "../../../services/returnShippingService";
import { buildForwardShipmentOrderId, buildReplacementShipmentOrderId } from "../../../services/shipping/shiprocketOrderIds";

// Create a new order
export const createOrder = async (req: Request, res: Response) => {
  let session: mongoose.ClientSession | null = null;
  let claimedFirstOrderPromo = false;
  // Buy X Get Y uses reserved for this checkout; given back if the order is not persisted.
  let reservedPromotions: { promotionId: any }[] = [];
  const userId = req.user!.userId;
  // Stock is deducted via mutateStock outside the checkout transaction. If the order is then
  // rejected/aborted, that stock must be put back or it is silently lost.
  const deductedStock: { productId: string; variationId: string | null; quantity: number; orderItemId: string }[] = [];
  let orderRefForCompensation = "";
  let debitedWalletAmount = 0;
  let debitedOrderId = "";
  const compensateDeductedStock = async () => {
    while (deductedStock.length > 0) {
      const d = deductedStock.pop()!;
      try {
        await mutateStock({
          productId: d.productId,
          variationId: d.variationId,
          quantity: +d.quantity,
          type: 'RETURN',
          referenceType: 'RETURN',
          referenceId: orderRefForCompensation,
          orderItemId: d.orderItemId,
          performedByRole: 'SYSTEM',
          note: 'Checkout aborted - stock compensation',
        });
      } catch (compErr: any) {
        console.error(`[ORDER] Stock compensation failed for product ${d.productId}:`, compErr?.message || compErr);
      }
    }
  };
  try {
    // Only start session if we are on a replica set (required for transactions)
    // For simplicity in local dev, we check and fallback if it fails
    try {
      session = await mongoose.startSession();
      session.startTransaction();
    } catch (txError) {
      console.warn(
        "MongoDB Transactions not supported or failed to start. Proceeding without transaction.",
      );
      session = null;
    }

    const { items, address, paymentMethod, fees, deliveryOption, deliveryOptions, deliverySelections, couponCode, tipAmount, useWallet, fulfillmentType } = req.body || {};


    // Log incoming request for debugging (development mode only)
    if (process.env.NODE_ENV !== "production") {
      console.log("DEBUG: Order creation request:", {
        userId,
        itemsCount: items?.length,
        hasAddress: !!address,
        paymentMethod,
        deliveryOption,
      });
    }

    if (!items || items.length === 0) {
      if (session) await session.abortTransaction();
      return res.status(400).json({
        success: false,
        message: "Order must have at least one item",
      });
    }

    if (!address) {
      if (session) await session.abortTransaction();
      return res.status(400).json({
        success: false,
        message: "Delivery address is required",
      });
    }

    // Validate required address fields
    if (
      !address.city ||
      (typeof address.city === "string" && address.city.trim() === "")
    ) {
      if (session) await session.abortTransaction();
      return res.status(400).json({
        success: false,
        message: "City is required in delivery address",
        details: {
          receivedCity: address.city,
          addressObject: address,
        },
      });
    }

    if (
      !address.pincode ||
      (typeof address.pincode === "string" && address.pincode.trim() === "")
    ) {
      if (session) await session.abortTransaction();
      return res.status(400).json({
        success: false,
        message: "Pincode is required in delivery address",
        details: {
          receivedPincode: address.pincode,
          addressObject: address,
        },
      });
    }

    // Fetch customer details
    const customer = await Customer.findById(userId);
    if (!customer) {
      if (session) await session.abortTransaction();
      return res.status(401).json({
        success: false,
        code: "CUSTOMER_DELETED",
        message: "Customer account is no longer available. Please log in again.",
      });
    }

    // Inspect items to detect commerce channels (Quick Commerce vs Ecommerce)
    const productIds = items
      .map((i: any) => i.product?.id || i.product?._id || (typeof i.product === 'string' ? i.product : null))
      .filter(Boolean);
    const orderedProducts = await Product.find({ _id: { $in: productIds } }).select('productType seller productName');
    const productMap = new Map(orderedProducts.map((p) => [p._id.toString(), p]));

    const hasQC = items.some((i: any) => {
      const pid = (i.product?.id || i.product?._id || i.product)?.toString();
      const p = productMap.get(pid);
      return !p || p.productType !== 'ECOMMERCE';
    });
    const hasEcom = items.some((i: any) => {
      const pid = (i.product?.id || i.product?._id || i.product)?.toString();
      const p = productMap.get(pid);
      return p && p.productType === 'ECOMMERCE';
    });

    let determinedOrderType: 'QUICK_COMMERCE' | 'ECOMMERCE' | 'MIXED' = 'QUICK_COMMERCE';
    if (hasQC && hasEcom) {
      determinedOrderType = 'MIXED';
    } else if (hasEcom) {
      determinedOrderType = 'ECOMMERCE';
    } else {
      determinedOrderType = 'QUICK_COMMERCE';
    }

    // ── GLOBAL COMMERCE CHANNEL AVAILABILITY ENFORCEMENT ───────────────────────
    const channelSettings = await getCommerceChannels({ bypassCache: true });
    if (hasQC && !channelSettings.quickCommerceEnabled) {
      if (session) await session.abortTransaction();
      return res.status(400).json({
        success: false,
        message: "Quick Commerce is currently unavailable. Please try again later.",
      });
    }
    if (hasEcom && !channelSettings.ecommerceEnabled) {
      if (session) await session.abortTransaction();
      return res.status(400).json({
        success: false,
        message: "E-Commerce is currently unavailable. Please try again later.",
      });
    }

    // ── AUTHORITATIVE DELIVERY OPTION VALIDATION (Section 6) ───────────────────
    const requestedDeliveryOption = typeof deliveryOption === 'string' ? deliveryOption.trim() : undefined;
    const requestedQcOption = deliverySelections?.quickCommerce || deliverySelections?.LOCAL_DELIVERY || deliveryOptions?.quickCommerce || requestedDeliveryOption;
    const requestedEcomOption = deliverySelections?.ecommerce || deliverySelections?.COURIER_SHIPPING || deliveryOptions?.ecommerce || requestedDeliveryOption;

    // Check malicious/invalid Instant delivery on Courier Shipping / Ecommerce
    const isEcomInstant =
      (determinedOrderType === 'ECOMMERCE' && requestedDeliveryOption?.toUpperCase() === 'INSTANT') ||
      (fulfillmentType === 'COURIER_SHIPPING' && requestedDeliveryOption?.toUpperCase() === 'INSTANT') ||
      deliverySelections?.ecommerce?.toUpperCase() === 'INSTANT' ||
      deliverySelections?.COURIER_SHIPPING?.toUpperCase() === 'INSTANT' ||
      deliveryOptions?.ecommerce?.toUpperCase() === 'INSTANT';

    if (isEcomInstant) {
      if (session) await session.abortTransaction();
      return res.status(400).json({
        success: false,
        message: "Instant Delivery is not available for courier shipping orders",
      });
    }

    // Check malicious/invalid Courier delivery on Quick Commerce / Local Delivery
    const isQcCourier =
      (determinedOrderType === 'QUICK_COMMERCE' && requestedDeliveryOption?.toUpperCase() === 'COURIER') ||
      (fulfillmentType === 'LOCAL_DELIVERY' && requestedDeliveryOption?.toUpperCase() === 'COURIER') ||
      deliverySelections?.quickCommerce?.toUpperCase() === 'COURIER' ||
      deliverySelections?.LOCAL_DELIVERY?.toUpperCase() === 'COURIER' ||
      deliveryOptions?.quickCommerce?.toUpperCase() === 'COURIER';

    if (isQcCourier) {
      if (session) await session.abortTransaction();
      return res.status(400).json({
        success: false,
        message: "Courier delivery is not available for local delivery orders",
      });
    }

    // Resolve authoritative delivery options per channel
    // Normalize legacy QC delivery selections to Instant; Quick Commerce items authoritatively use Instant Delivery
    const resolvedQcOption: 'Instant' = 'Instant';
    const resolvedEcomOption: 'Courier' = 'Courier';

    // Validate delivery address location
    let deliveryLat =
      address.latitude != null
        ? typeof address.latitude === "number"
          ? address.latitude
          : parseFloat(address.latitude)
        : null;
    let deliveryLng =
      address.longitude != null
        ? typeof address.longitude === "number"
          ? address.longitude
          : parseFloat(address.longitude)
        : null;

    if (hasQC) {
      if (
        deliveryLat == null ||
        deliveryLng == null ||
        isNaN(deliveryLat) ||
        isNaN(deliveryLng)
      ) {
        if (session) await session.abortTransaction();
        return res.status(400).json({
          success: false,
          message: "Delivery address location (latitude/longitude) is required for Quick Commerce orders",
          details: {
            receivedLatitude: address.latitude,
            receivedLongitude: address.longitude,
            parsedLatitude: deliveryLat,
            parsedLongitude: deliveryLng,
          },
        });
      }

      // Validate coordinates
      if (
        deliveryLat < -90 ||
        deliveryLat > 90 ||
        deliveryLng < -180 ||
        deliveryLng > 180
      ) {
        if (session) await session.abortTransaction();
        return res.status(400).json({
          success: false,
          message: "Invalid delivery address coordinates",
        });
      }
    } else {
      if (deliveryLat == null || isNaN(deliveryLat)) deliveryLat = 0;
      if (deliveryLng == null || isNaN(deliveryLng)) deliveryLng = 0;
    }

    // Ecommerce is independently authoritative for Ecommerce-only and mixed orders.
    // It never inherits or reuses Quick Commerce distance/radius decisions.
    if (hasEcom) {
      const pincodeCheck = await checkPincode(address.pincode);
      if (!pincodeCheck.isServiceable) {
        if (session) await session.abortTransaction();
        return res.status(400).json({
          success: false,
          message: `Delivery is not serviceable for pincode ${address.pincode}`,
        });
      }
    }

    // Initialize Order first to get an ID
    if (process.env.NODE_ENV !== "production") {
      console.log("DEBUG: Saving deliveryAddress to MongoDB for user:", userId, "orderType:", determinedOrderType);
    }

    const newOrder = new Order({
      customer: new mongoose.Types.ObjectId(userId),
      customerName: customer.name,
      customerEmail: customer.email,
      customerPhone: customer.phone,
      orderType: determinedOrderType,
      deliveryAddress: {
        address: address.address || address.street || "N/A",
        city: address.city || "N/A",
        state: address.state || "",
        pincode: address.pincode || "000000",
        landmark: address.landmark || "",
        latitude: deliveryLat,
        longitude: deliveryLng,
      },
      paymentMethod: paymentMethod || "COD",
      paymentStatus: "Pending",
      status: (paymentMethod === "Online" || paymentMethod === "razorpay") ? "Pending" : "Received",
      deliveryOption: hasQC ? resolvedQcOption : "Courier",
      subtotal: 0,
      tax: 0,
      shipping: fees?.deliveryFee || 0,
      platformFee: fees?.platformFee || 0,
      discount: 0,
      total: 0,
      items: [],
      tipAmount: sanitizeTipAmount(tipAmount),
      sellerConfirmationStatus: "Pending",
      deliveryAssignmentStatus: "NotStarted",
    });
    orderRefForCompensation = newOrder._id.toString();

    // Pre-fetch settings for various calculations
    const settings = await AppSettings.getSettings();

    let calculatedSubtotal = 0;
    let calculatedTax = 0;
    // Per-line data for authoritative coupon scope evaluation
    const couponLines: ICouponLine[] = [];
    let qcSubtotal = 0;
    let ecomSubtotal = 0;
    const orderItemIds: mongoose.Types.ObjectId[] = [];
    const qcItemIds: mongoose.Types.ObjectId[] = [];
    const ecomItemIds: mongoose.Types.ObjectId[] = [];
    const sellerIds = new Set<string>(); // Track unique sellers
    const qcSellerIds = new Set<string>();
    const ecomSellerIds = new Set<string>();
    const ecomGroupsBySeller = new Map<string, {
      sellerId?: mongoose.Types.ObjectId;
      items: mongoose.Types.ObjectId[];
      subtotal: number;
    }>();

    // ══════════════════════════════════════════════════════════════════════════
    // PASS 1: PRE-VALIDATION OF ALL ORDER ITEMS
    // Validate existence, exact variations, stock levels, and wholesale MOQ
    // BEFORE making any mutations or creating OrderItem documents.
    // ══════════════════════════════════════════════════════════════════════════
    interface ValidatedOrderItem {
      item: any;
      product: any;
      qty: number;
      stockInfo: any;
      selectedVariation: any;
      resolvedVariationId: string | null;
      resolvedVarLabel: string;
      authoritativeIsWholesale: boolean;
      authoritativeWholesalePrice?: number;
      authoritativeMoq?: number;
      itemPrice: number;
      itemTotal: number;
      ownerType: 'PLATFORM' | 'VENDOR';
      billingEntityName: string;
      billingEntityGstin?: string;
      taxRate: number;
    }

    const validatedItems: ValidatedOrderItem[] = [];

    for (const item of items) {
      if (!item.product || !item.product.id) {
        const err: any = new Error("Invalid item structure: product.id is missing");
        err.statusCode = 400;
        throw err;
      }

      const qty = Number(item.quantity) || 0;
      if (qty <= 0) {
        const err: any = new Error("Invalid item quantity");
        err.statusCode = 400;
        throw err;
      }

      // --- Load the product for validation ---
      const product = await Product.findById(item.product.id).populate("category subcategory subSubCategory");
      if (!product) {
        const err: any = new Error(`Product not found: ${item.product.name || item.product.id}`);
        err.statusCode = 400;
        throw err;
      }
      if ((product.status as string) === "Sold out" || product.status === "Inactive") {
        const err: any = new Error(`Product "${product.productName}" is unavailable`);
        err.statusCode = 400;
        throw err;
      }

      const variationValue = item.variant || item.variation;

      // --- Resolve the specific variation & authoritative stock availability ---
      const stockInfo = resolveAvailableStock(product, variationValue);
      const selectedVariation = stockInfo.selectedVariation;
      const resolvedVariationId: string | null = stockInfo.resolvedVariationId || null;
      const resolvedVarLabel = stockInfo.variantLabel || product.pack || "Standard";

      // 1. Strict variant resolution check
      if (stockInfo.variantNotFound) {
        const err: any = new Error(
          `Selected variation for "${product.productName}" is no longer available.`
        );
        err.statusCode = 400;
        err.errorCode = "OUT_OF_STOCK";
        err.stockConflict = {
          productId: product._id.toString(),
          productName: product.productName,
          variationId: resolvedVariationId,
          variantId: resolvedVariationId,
          variantTitle: resolvedVarLabel,
          requestedQuantity: qty,
          availableStock: 0,
          isSoldOut: true,
          variantNotFound: true,
        };
        throw err;
      }

      // 2. Validate stock availability (Sold out or 0 stock)
      if (stockInfo.isSoldOut || stockInfo.availableStock <= 0) {
        const err: any = new Error(
          `Sorry, "${product.productName} (${resolvedVarLabel})" is currently out of stock.`
        );
        err.statusCode = 400;
        err.errorCode = "OUT_OF_STOCK";
        err.stockConflict = {
          productId: product._id.toString(),
          productName: product.productName,
          variationId: resolvedVariationId,
          variantId: resolvedVariationId,
          variantTitle: resolvedVarLabel,
          requestedQuantity: qty,
          availableStock: 0,
          isSoldOut: true,
        };
        throw err;
      }

      // 3. Wholesale Authoritative Revalidation & MOQ Enforcement
      const clientRequestedWholesale = item.isWholesale === true || item.isWholesale === "true";
      let authoritativeIsWholesale = false;
      let authoritativeWholesalePrice: number | undefined = undefined;
      let authoritativeMoq: number | undefined = undefined;

      if (clientRequestedWholesale) {
        const sellerDoc = await Seller.findById(product.seller).select("wholesaleEnabled vendorType");
        if (!sellerDoc) {
          const err: any = new Error(`Seller not found for product "${product.productName}"`);
          err.statusCode = 400;
          throw err;
        }

        const categoryDoc = await Category.findById(product.category).select("wholesaleEnabled commerceChannels name");
        if (!categoryDoc) {
          const err: any = new Error(`Category not found for product "${product.productName}"`);
          err.statusCode = 400;
          throw err;
        }

        const globalWholesaleEnabled = settings?.wholesaleSettings?.wholesaleEnabled ?? false;

        const wholesaleCheck = checkWholesaleEligibility({
          globalWholesaleEnabled,
          sellerWholesaleEnabled: !!sellerDoc.wholesaleEnabled,
          categoryWholesaleEnabled: !!categoryDoc.wholesaleEnabled,
          productWholesaleEnabled: !!product.wholesaleEnabled,
        });

        if (!wholesaleCheck.eligible) {
          const err: any = new Error(
            `Wholesale purchase rejected for "${product.productName}": ${wholesaleCheck.reason || "Ineligible for wholesale"}`
          );
          err.statusCode = 400;
          throw err;
        }

        const channelCheck = isProductTypeAllowedForCategory(
          categoryDoc.commerceChannels,
          (product.productType || "QUICK_COMMERCE") as any
        );
        if (!channelCheck.allowed) {
          const err: any = new Error(
            `Wholesale purchase rejected for "${product.productName}": ${channelCheck.error || "Channel incompatibility"}`
          );
          err.statusCode = 400;
          throw err;
        }

        const dbWholesalePrice = Number(product.wholesalePrice);
        if (!dbWholesalePrice || dbWholesalePrice <= 0) {
          const err: any = new Error(
            `Wholesale purchase rejected: product "${product.productName}" does not have a valid wholesale price configured.`
          );
          err.statusCode = 400;
          throw err;
        }
        authoritativeWholesalePrice = dbWholesalePrice;

        authoritativeMoq = Math.max(1, Number(product.wholesaleMinimumQuantity) || 1);

        // Check if available stock is below wholesale MOQ
        if (stockInfo.availableStock < authoritativeMoq) {
          const err: any = new Error(
            `Wholesale minimum order quantity is ${authoritativeMoq} units, but only ${stockInfo.availableStock} units of "${product.productName} (${resolvedVarLabel})" are available in stock. Please remove this item from your cart.`
          );
          err.statusCode = 400;
          err.errorCode = "INSUFFICIENT_STOCK";
          err.stockConflict = {
            productId: product._id.toString(),
            productName: product.productName,
            variationId: resolvedVariationId,
            variantId: resolvedVariationId,
            variantTitle: resolvedVarLabel,
            requestedQuantity: qty,
            availableStock: stockInfo.availableStock,
            isSoldOut: false,
            isBelowMoq: true,
            wholesaleMoq: authoritativeMoq,
            isWholesale: true,
          };
          throw err;
        }

        // Validate quantity >= current MOQ
        if (qty < authoritativeMoq) {
          const err: any = new Error(
            `Order rejected: Quantity ${qty} for "${product.productName}" is below authoritative wholesale minimum order quantity (${authoritativeMoq}).`
          );
          err.statusCode = 400;
          err.errorCode = "INSUFFICIENT_STOCK";
          err.stockConflict = {
            productId: product._id.toString(),
            productName: product.productName,
            variationId: resolvedVariationId,
            variantId: resolvedVariationId,
            variantTitle: resolvedVarLabel,
            requestedQuantity: qty,
            availableStock: stockInfo.availableStock,
            isSoldOut: false,
            isBelowMoq: false,
            wholesaleMoq: authoritativeMoq,
            isWholesale: true,
          };
          throw err;
        }

        authoritativeIsWholesale = true;
      } else {
        // Retail order: ensure wholesale-only products cannot be purchased as retail
        const hasRetailPrice = (product.price && product.price > 0) || (selectedVariation?.price && selectedVariation.price > 0);
        if (product.wholesaleEnabled === true && !hasRetailPrice) {
          const err: any = new Error(
            `Product "${product.productName}" is available for wholesale purchase only and cannot be ordered as retail.`
          );
          err.statusCode = 400;
          throw err;
        }
      }

      // 4. Insufficient stock check (requested quantity > available stock)
      if (stockInfo.availableStock < qty) {
        const err: any = new Error(
          `Sorry, ${product.productName} (${resolvedVarLabel}) is no longer available in your requested quantity. Only ${stockInfo.availableStock} units are available. Please update your cart.`
        );
        err.statusCode = 400;
        err.errorCode = "INSUFFICIENT_STOCK";
        err.stockConflict = {
          productId: product._id.toString(),
          productName: product.productName,
          variationId: resolvedVariationId,
          variantId: resolvedVariationId,
          variantTitle: resolvedVarLabel,
          requestedQuantity: qty,
          availableStock: stockInfo.availableStock,
          isSoldOut: false,
          isBelowMoq: false,
          wholesaleMoq: authoritativeMoq,
          isWholesale: authoritativeIsWholesale,
        };
        throw err;
      }

      // Price calculation
      let itemPrice: number;
      if (authoritativeIsWholesale && authoritativeWholesalePrice !== undefined) {
        itemPrice = authoritativeWholesalePrice;
      } else if (selectedVariation) {
        itemPrice =
          selectedVariation.discPrice && selectedVariation.discPrice > 0
            ? selectedVariation.discPrice
            : selectedVariation.price || product.price || 0;
      } else {
        itemPrice =
          product.discPrice && product.discPrice > 0
            ? product.discPrice
            : product.price || 0;
      }
      const itemTotal = itemPrice * qty;

      const sellerDoc = await Seller.findById(product.seller).select(
        "sellerName storeName taxNumber taxName isPlatform category email location latitude longitude serviceRadiusKm isShopOpen"
      );
      if (!sellerDoc) {
        const err: any = new Error(`Seller not found for product "${product.productName}"`);
        err.statusCode = 400;
        throw err;
      }
      if (isSellerShopClosed(sellerDoc, product)) {
        const err: any = new Error(
          `${shopClosedMessage(sellerDoc)} Please remove "${product.productName}" from your cart to continue.`
        );
        err.statusCode = 400;
        err.errorCode = 'SHOP_CLOSED';
        throw err;
      }
      const resolvedOwner = resolveInventoryOwner(sellerDoc, product);

      if (product.productType !== 'ECOMMERCE') {
        const qcServiceability = resolvedOwner.isPlatform
          ? evaluatePlatformQuickCommerce(
              settings.platformQuickCommerceFulfillment,
              deliveryLat,
              deliveryLng
            )
          : evaluateSellerQuickCommerce(sellerDoc, deliveryLat, deliveryLng);
        if (qcServiceability.isServiceable === false) {
          const err: any = new Error(
            qcServiceability.code === PLATFORM_QC_NOT_CONFIGURED
              ? 'This service is not available in your location yet.'
              : `Quick Commerce delivery is unavailable for "${product.productName}" at this address.`
          );
          err.statusCode = qcServiceability.code === PLATFORM_QC_NOT_CONFIGURED ? 503 : 403;
          err.errorCode = qcServiceability.code;
          err.serviceability = qcServiceability;
          throw err;
        }
      }

      // Product tax is authoritative when configured (including 0% for exempt products).
      // AppSettings GST is the fallback only for products without an active tax.
      const taxRate = await resolveProductTaxRate((product as any).tax, settings);

      validatedItems.push({
        item,
        product,
        qty,
        stockInfo,
        selectedVariation,
        resolvedVariationId,
        resolvedVarLabel,
        authoritativeIsWholesale,
        authoritativeWholesalePrice,
        authoritativeMoq,
        itemPrice,
        itemTotal,
        ownerType: resolvedOwner.ownerType,
        billingEntityName: resolvedOwner.storeName || resolvedOwner.sellerName || sellerDoc.storeName,
        billingEntityGstin: sellerDoc.taxNumber?.trim() || undefined,
        taxRate,
      });
    }

    // ══════════════════════════════════════════════════════════════════════════
    // BUY X GET Y (automatic). Evaluated on server prices only, before any coupon code.
    // ══════════════════════════════════════════════════════════════════════════
    const bogoLines: BogoLine[] = validatedItems.map((v, idx) => ({
      lineId: String(idx),
      productId: v.product._id.toString(),
      categoryId: v.product.category ? String((v.product.category as any)?._id || v.product.category) : undefined,
      subcategoryId: v.product.subcategory ? String((v.product.subcategory as any)?._id || v.product.subcategory) : undefined,
      sellerId: v.product.seller ? v.product.seller.toString() : undefined,
      unitPrice: v.itemPrice,
      quantity: v.qty,
      isWholesale: v.authoritativeIsWholesale,
    }));
    const { docs: promotionDocs, result: bogoResult } = await evaluatePromotionsForLines(bogoLines, userId);
    const appliedPromotionSnapshots = buildAppliedPromotionSnapshots(promotionDocs, bogoResult);
    if (appliedPromotionSnapshots.length > 0) {
      const reservation = await reservePromotionUsage(appliedPromotionSnapshots);
      if (!reservation.ok) {
        const err: any = new Error(
          `The offer "${reservation.failed.title || reservation.failed.label}" has just reached its usage limit. Please review your cart and try again.`
        );
        err.statusCode = 409;
        err.errorCode = "PROMOTION_LIMIT_REACHED";
        throw err;
      }
      reservedPromotions = appliedPromotionSnapshots;
    }
    const promotionDiscount = round2(bogoResult.totalDiscount);
    const sellerFundedPromotionDiscount = round2(bogoResult.sellerFundedDiscount);

    // ══════════════════════════════════════════════════════════════════════════
    // PASS 2: EXECUTION & INVENTORY MUTATION
    // All items have been validated. Mutate stock and create OrderItems.
    // ══════════════════════════════════════════════════════════════════════════
    for (const [lineIndex, vItem] of validatedItems.entries()) {
      const {
        item,
        product,
        qty,
        stockInfo,
        selectedVariation,
        resolvedVariationId,
        resolvedVarLabel,
        authoritativeIsWholesale,
        authoritativeWholesalePrice,
        authoritativeMoq,
        itemPrice,
        itemTotal,
        ownerType,
        billingEntityName,
        billingEntityGstin,
        taxRate,
      } = vItem;

      const orderItemId = new mongoose.Types.ObjectId();
      const hasFiniteStock = stockInfo.availableStock > 0;

      if (hasFiniteStock) {
        try {
          await mutateStock({
            productId: product._id.toString(),
            variationId: resolvedVariationId,
            quantity: -qty,           // negative = stock removal
            type: 'SALE',
            referenceType: 'ORDER',
            referenceId: newOrder._id.toString(),  // idempotency order ref
            orderItemId: orderItemId.toString(),   // item-scoped idempotency key
            performedByRole: 'SYSTEM',
            note: `Order ${newOrder._id}`,
          });
        } catch (stockErr: any) {
          const err: any = new Error(
            `Sorry, ${product.productName} (${resolvedVarLabel}) could not be reserved: ${stockErr.message}`
          );
          err.statusCode = 400;
          err.errorCode = "INSUFFICIENT_STOCK";
          err.stockConflict = {
            productId: product._id.toString(),
            productName: product.productName,
            variationId: resolvedVariationId,
            variantId: resolvedVariationId,
            variantTitle: resolvedVarLabel,
            requestedQuantity: qty,
            availableStock: stockInfo.availableStock,
            isSoldOut: false,
            isBelowMoq: authoritativeIsWholesale && stockInfo.availableStock < (authoritativeMoq || 1),
            wholesaleMoq: authoritativeMoq,
            isWholesale: authoritativeIsWholesale,
          };
          throw err;
        }
        // Remember the deduction so it can be compensated if order creation fails later
        // (mutateStock runs outside the checkout transaction).
        deductedStock.push({
          productId: product._id.toString(),
          variationId: resolvedVariationId,
          quantity: qty,
          orderItemId: orderItemId.toString(),
        });
      }

      // Buy X Get Y outcome for this line (all zero when no offer applied)
      const linePromo = bogoResult.lines[String(lineIndex)];
      const lineSellerFunded = round2(linePromo?.sellerFundedDiscount || 0);
      // When any offer applied, every line keeps a snapshot (zeros if unused): a return can make
      // an unused line part of a cycle, and the re-evaluation needs its category.
      const lineHasPromo = appliedPromotionSnapshots.length > 0;
      // GST is on the seller's consideration: a seller-funded free unit reduces it; a
      // platform-funded one does not (the platform pays the seller the difference, like coupons).
      const lineTaxBase = round2(Math.max(0, itemTotal - lineSellerFunded));

      calculatedSubtotal += itemTotal;
      couponLines.push({
        productId: product._id.toString(),
        categoryId: product.category ? String((product.category as any)?._id || product.category) : undefined,
        sellerId: product.seller ? product.seller.toString() : undefined,
        // Coupon codes apply after Buy X Get Y: free units are not discounted twice.
        total: round2(Math.max(0, itemTotal - (linePromo?.promoDiscount || 0))),
      });
      if (taxRate > 0) {
        calculatedTax += lineTaxBase * taxRate / (100 + taxRate);
      }

      // Calculate commission rate snapshot
      const commRate = await getOrderItemCommissionRate(
        product,
        product.seller.toString(),
        settings,
      );

      // Calculate return policy snapshot
      const returnsEnabled = settings?.returnConfig?.returnsEnabled !== false;
      const productIsReturnable = product.isReturnable !== false;
      const isReturnableSnapshot = returnsEnabled && productIsReturnable;
      const returnDaysSnapshot = !isReturnableSnapshot
        ? 0
        : product.maxReturnDays && product.maxReturnDays > 0
          ? product.maxReturnDays
          : settings?.returnConfig?.defaultReturnWindowDays ?? 7;

      // Create OrderItem with immutable verified snapshots
      const variationValue = item.variant || item.variation;
      const newOrderItemData = {
        _id: orderItemId,
        order: newOrder._id,
        product: product._id,
        seller: product.seller,
        productName: product.productName,
        productImage: product.mainImage,
        sku: product.sku,
        unitPrice: itemPrice,
        quantity: qty,
        total: itemTotal,
        productType: product.productType === 'ECOMMERCE' ? 'ECOMMERCE' : 'QUICK_COMMERCE',
        fulfillmentType: product.productType === 'ECOMMERCE' ? 'COURIER_SHIPPING' : 'LOCAL_DELIVERY',
        ownerType,
        billingEntityName,
        billingEntityGstin,
        taxRate,
        // Prices are tax-inclusive in the existing checkout architecture.
        taxAmount: taxRate > 0
          ? Number((lineTaxBase * taxRate / (100 + taxRate)).toFixed(2))
          : 0,
        promotion: lineHasPromo
          ? {
              promotionIds: linePromo?.promotionIds || [],
              freeQuantity: linePromo?.freeQuantity || 0,
              freeWeightGrams: linePromo?.freeWeightGrams || 0,
              promoDiscount: round2(linePromo?.promoDiscount || 0),
              platformFundedDiscount: round2(linePromo?.platformFundedDiscount || 0),
              sellerFundedDiscount: lineSellerFunded,
              categoryId: bogoLines[lineIndex].categoryId,
              subcategoryId: bogoLines[lineIndex].subcategoryId,
            }
          : undefined,
        commissionRate: commRate,
        variation: resolvedVarLabel || (typeof variationValue === 'string' ? variationValue : variationValue?.title || variationValue?.name || String(variationValue || 'Standard')),
        variantTitle: resolvedVarLabel,
        variationId: resolvedVariationId ? new mongoose.Types.ObjectId(resolvedVariationId) : undefined,
        isWholesale: authoritativeIsWholesale,
        wholesalePrice: authoritativeWholesalePrice,
        wholesaleMinimumQuantity: authoritativeMoq,
        status: "Pending",
        isReturnable: isReturnableSnapshot,
        returnWindowDays: returnDaysSnapshot,
      };

      const newOrderItem = new OrderItem(newOrderItemData);
      if (session) {
        await newOrderItem.save({ session });
      } else {
        await newOrderItem.save();
      }
      orderItemIds.push(newOrderItem._id as mongoose.Types.ObjectId);

      // Channel-specific classification
      const isEcommerceItem = product.productType === 'ECOMMERCE';
      if (isEcommerceItem) {
        ecomItemIds.push(newOrderItem._id as mongoose.Types.ObjectId);
        ecomSubtotal += itemTotal;
        const sellerKey = product.seller ? product.seller.toString() : 'UNKNOWN_SELLER';
        if (product.seller) ecomSellerIds.add(sellerKey);

        if (!ecomGroupsBySeller.has(sellerKey)) {
          ecomGroupsBySeller.set(sellerKey, {
            sellerId: product.seller,
            items: [],
            subtotal: 0,
          });
        }
        const groupInfo = ecomGroupsBySeller.get(sellerKey)!;
        groupInfo.items.push(newOrderItem._id as mongoose.Types.ObjectId);
        groupInfo.subtotal += itemTotal;
      } else {
        qcItemIds.push(newOrderItem._id as mongoose.Types.ObjectId);
        qcSubtotal += itemTotal;
        if (product.seller) qcSellerIds.add(product.seller.toString());
      }
    }

    // Minimum order value: blocks the order (fee mode OFF) or adds the small cart fee to the
    // Quick Commerce part (fee mode ON). Same rule as the cart preview (cartChargesService).
    const smallCart = evaluateSmallCart(settings, {
      qcSubtotal,
      cartSubtotal: calculatedSubtotal,
    });
    if (smallCart.blocked) {
      if (session) await session.abortTransaction();
      await releaseUnpersistedReservation(reservedPromotions);
      reservedPromotions = [];
      await compensateDeductedStock();
      await releaseUnpersistedReservation(reservedPromotions);
      reservedPromotions = [];
      const minimumOrderValue = smallCart.threshold;
      const shortfall = smallCart.amountToAvoid;
      return res.status(400).json({
        success: false,
        message: `Minimum order value is ₹${minimumOrderValue}. Please add ₹${shortfall} more to place your order.`,
        data: {
          minimumOrderValue,
          currentSubtotal: Number(calculatedSubtotal.toFixed(2)),
          shortfall,
        },
      });
    }
    const smallCartFee = smallCart.fee;

    // Channel serviceability was validated per item before inventory mutation.

    // Apply fees - backend configuration is authoritative (protects against client tampering)
    let platformFee = Number.isFinite(settings?.platformFee)
      ? Number(settings.platformFee)
      : (Number(fees?.platformFee) || 0);
    let deliveryFee = Number(fees?.deliveryFee) || 0;
    // Stays undefined unless a road distance is actually measured, so a real 0 km
    // (customer at the pickup point) is not confused with "not measured" when paying the rider.
    let deliveryDistanceKm: number | undefined;

    // Pickup points for the Quick Commerce items: each seller's shop, or the platform warehouse
    // for platform (admin) products. Previously this read an empty `sellerIds` set, so no
    // distance was ever computed: customers always paid only the base charge and the order
    // stored 0 km (so the rider fell back to % pay instead of the per-km rate).
    const collectQcOriginLocations = async (): Promise<{ lat: number; lng: number }[]> => {
      const ids = Array.from(qcSellerIds).map((id) => new mongoose.Types.ObjectId(id));
      if (ids.length === 0) return [];
      const sellers = await Seller.find({ _id: { $in: ids } }).select("location latitude longitude storeName isPlatform");
      const platformWarehouse: any = (settings as any)?.platformQuickCommerceFulfillment;
      const locations: { lat: number; lng: number }[] = [];
      sellers.forEach((seller: any) => {
        if (seller.isPlatform && platformWarehouse?.latitude && platformWarehouse?.longitude) {
          locations.push({ lat: Number(platformWarehouse.latitude), lng: Number(platformWarehouse.longitude) });
          return;
        }
        let lat, lng;
        if (seller.location?.coordinates?.length === 2) {
          lng = seller.location.coordinates[0];
          lat = seller.location.coordinates[1];
        } else if (seller.latitude && seller.longitude) {
          lat = parseFloat(seller.latitude);
          lng = parseFloat(seller.longitude);
        }
        if (lat && lng) locations.push({ lat, lng });
      });
      return locations;
    };

    // --- Delivery Charge Calculation (Standard vs Instant) ---
    const freeDeliveryThreshold = Number(settings?.freeDeliveryThreshold) || 0;
    const isEligibleForFreeDelivery = freeDeliveryThreshold > 0 && calculatedSubtotal >= freeDeliveryThreshold;

    try {
      if (isEligibleForFreeDelivery) {
        // Global Free Delivery Threshold: waives ALL delivery charges (Standard, Instant distance-based, and Courier shipping)
        deliveryFee = 0;

        // Optionally capture delivery distance for Instant delivery audit/records
        if (resolvedQcOption === "Instant" && settings?.deliveryConfig && deliveryLat && deliveryLng) {
          try {
            const config = settings.deliveryConfig;
            const sellerLocations = await collectQcOriginLocations();

            if (sellerLocations.length > 0) {
              const distances = await getRoadDistances(
                sellerLocations,
                { lat: deliveryLat, lng: deliveryLng },
                config.googleMapsKey,
              );
              if (distances.length > 0) {
                deliveryDistanceKm = Math.max(...distances);
              }
            }
          } catch (distanceErr) {
            console.warn("Distance lookup warning for free instant delivery:", distanceErr);
          }
        }
      } else if (resolvedQcOption === "Instant" && settings?.deliveryConfig?.isDistanceBased) {
        // Admin "Distance Based" mode; "Fixed Price" mode falls to the flat deliveryCharges below.
        // Instant Delivery flow: Distance Based calculation (below free-delivery threshold)
        const config = settings.deliveryConfig;
        deliveryFee = config.baseCharge || 0;

        // Collect pickup locations (seller shops / platform warehouse)
        const sellerLocations = await collectQcOriginLocations();

        if (sellerLocations.length > 0 && deliveryLat && deliveryLng) {
          // Get distances (Road or Air based on API Key presence)
          const distances = await getRoadDistances(
            sellerLocations,
            { lat: deliveryLat, lng: deliveryLng },
            config.googleMapsKey,
          );

          // Take the maximum distance (furthest seller)
          deliveryDistanceKm = Math.max(...distances);

          // Fee = BaseCharge + every started km beyond BaseDistance × KmRate, rounded up to ₹1
          // (shared with the cart preview and rider pay: riderPayService)
          deliveryFee = computeCustomerDistanceFee(config, deliveryDistanceKm);

          console.log(
            `DEBUG: Instant Delivery (Distance-based): MaxDistance=${deliveryDistanceKm}km, Fee=${deliveryFee} (Base: ${config.baseCharge}, Rate: ${config.kmRate}/km)`,
          );
        }
      } else {
        deliveryFee = settings?.deliveryCharges ?? 0;
      }
    } catch (calcError) {
      console.error("Error calculating delivery fee:", calcError);
      deliveryFee = isEligibleForFreeDelivery ? 0 : (settings?.deliveryCharges ?? 0);
    }

    // If no Quick Commerce items, QC delivery fee is 0
    if (qcItemIds.length === 0) {
      deliveryFee = 0;
    }

    // Courier (Shiprocket) shipping: the admin's fixed fee (or free when shipping charges are off),
    // free above the courier threshold (or the global free-delivery threshold when none is set).
    let ecomShippingFee = 0;
    if (ecomItemIds.length > 0) {
      ecomShippingFee = evaluateCourierShipping(settings, {
        ecomSubtotal,
        cartSubtotal: calculatedSubtotal,
      }).fee;
    }

    // Capture calculated normal shipping fees prior to promotional evaluation
    const normalDeliveryFee = deliveryFee;
    const normalEcomShippingFee = ecomShippingFee;
    const normalCombinedShippingFee = Number((deliveryFee + ecomShippingFee).toFixed(2));

    // Authoritative Server-Side First Order Free Shipping Evaluation
    const firstOrderPromo = await evaluateFirstOrderFreeShipping({
      customerId: userId,
      settings,
      normalShippingFee: normalCombinedShippingFee,
      session,
    });

    claimedFirstOrderPromo = false;
    if (firstOrderPromo.applied) {
      // Customer is eligible and promotion is active.
      // Atomically claim the customer-level reservation so concurrent requests cannot both claim it.
      const claimAcquired = await atomicallyClaimFirstOrderFreeShipping(userId, session);
      if (claimAcquired) {
        claimedFirstOrderPromo = true;
        deliveryFee = 0;
        ecomShippingFee = 0;
      } else {
        // Atomic claim failed because a concurrent request already consumed/claimed it!
        // Fallback to normal shipping calculation for this request.
        console.warn(
          `[FIRST ORDER FREE SHIPPING] Concurrent checkout race detected for customer ${userId}. Atomic claim failed; charging normal shipping.`
        );
        firstOrderPromo.applied = false;
        firstOrderPromo.shippingDiscount = 0;
        firstOrderPromo.finalShippingAmount = normalCombinedShippingFee;
      }
    }

    const combinedShippingFee = firstOrderPromo.finalShippingAmount;
    // B-1: a tip is 100% for the Olovely rider. Courier-only (Shiprocket) orders have no rider,
    // so no tip is accepted for them (the checkout UI hides it; a stale client is charged ₹0).
    const requestedTip = sanitizeTipAmount(tipAmount);
    const finalTipAmount = qcItemIds.length > 0 ? requestedTip : 0;
    if (requestedTip > 0 && finalTipAmount === 0) {
      console.warn(`[TIP] Ignored ₹${requestedTip} tip on courier-only order ${newOrder.orderNumber}: no Olovely rider`);
    }
    newOrder.tipAmount = finalTipAmount;

    // BUSINESS RULE: Coupon applies strictly to PRODUCT SUBTOTAL (calculatedSubtotal)
    // Delivery fees, platform fees, and tips are NOT eligible for coupon discount.
    // Buy X Get Y is applied first, so the coupon works on what is still payable.
    const productSubtotalForCoupon = round2(Math.max(0, calculatedSubtotal - promotionDiscount));
    let discountAmount = 0;

    // Validate and Apply Coupon
    if (couponCode && typeof couponCode === 'string' && couponCode.trim()) {
      try {
        const normalizedCode = couponCode.trim().toUpperCase();
        const coupon = await Coupon.findOne({
          code: normalizedCode,
          isActive: true,
          // Buy X Get Y offers are applied automatically above, never as a code
          discountType: { $ne: "BuyXGetY" },
        });

        if (coupon) {
          const now = new Date();
          const startOfToday = new Date(now);
          startOfToday.setHours(0, 0, 0, 0);

          // Use the same leniency as getCoupons
          if (now >= coupon.startDate && startOfToday <= coupon.endDate) {
            // Check usage limit
            if (
              !coupon.usageLimit ||
              coupon.usageCount < coupon.usageLimit
            ) {
              // Per-user usage limit + product/category/seller scope + minimum purchase
              // are all enforced server-side (previously only the global limit/min purchase were).
              const perUserExceeded = await hasReachedPerUserCouponLimit(coupon as any, userId);
              const couponEval = perUserExceeded
                ? { discount: 0, reason: `Per-customer usage limit (${coupon.usageLimitPerUser}) reached` }
                : computeCouponDiscount(coupon as any, couponLines);
              if (couponEval.discount > 0) {
                discountAmount = couponEval.discount;

                newOrder.couponCode = normalizedCode;
                newOrder.discount = Number(discountAmount.toFixed(2));

                const computedFinalTotal = Math.max(
                  0,
                  productSubtotalForCoupon -
                    discountAmount +
                    platformFee +
                    combinedShippingFee +
                    smallCartFee +
                    finalTipAmount
                );

                console.log(`[COUPON CALCULATION]
Coupon Code: ${normalizedCode}
Product Subtotal: ₹${productSubtotalForCoupon}
Discount Type: ${coupon.discountType}
Discount Value: ${coupon.discountValue}${coupon.discountType === "Percentage" ? "%" : ""}
Coupon Discount: ₹${discountAmount.toFixed(2)}
Delivery Fee: ₹${deliveryFee}
Ecommerce Shipping Fee: ₹${ecomShippingFee}
Combined Shipping Fee: ₹${combinedShippingFee}
Platform Fee: ₹${platformFee}
Tip: ₹${finalTipAmount}
Final Total: ₹${computedFinalTotal.toFixed(2)}`);
              } else {
                console.warn(
                  `⚠️ Coupon ${normalizedCode} rejected: ${couponEval.reason || "not applicable"} (Product Subtotal: ₹${productSubtotalForCoupon})`,
                );
              }
            } else {
              console.warn(
                `⚠️ Coupon ${normalizedCode} rejected: usage limit ${coupon.usageLimit} reached`,
              );
            }
          } else {
            console.warn(`⚠️ Coupon ${normalizedCode} rejected: expired or not yet valid`);
          }
        } else {
          console.warn(`⚠️ Coupon code ${normalizedCode} not found or inactive`);
        }
      } catch (couponError) {
        console.error("❌ Error applying coupon:", couponError);
        // We continue with the order even if coupon fails
      }
    }

    const finalTotal = Math.max(
      0,
      productSubtotalForCoupon -
        discountAmount +
        platformFee +
        combinedShippingFee +
        smallCartFee +
        finalTipAmount
    );

    // order.discount stays the single total-discount field existing consumers read
    // (invoices, courier COD amount, refunds); the split is stored alongside it.
    newOrder.couponDiscount = Number(discountAmount.toFixed(2));
    newOrder.promotionDiscount = promotionDiscount;
    newOrder.sellerFundedPromotionDiscount = sellerFundedPromotionDiscount;
    newOrder.discount = Number((discountAmount + promotionDiscount).toFixed(2));
    if (appliedPromotionSnapshots.length > 0) {
      newOrder.appliedPromotions = appliedPromotionSnapshots as any;
      newOrder.promotionUsageReserved = true;
    }

    const plannedWalletAmount = useWallet ? Math.min(customer.walletAmount || 0, finalTotal) : 0;
    const willPayByCodBeforeWallet =
      !(plannedWalletAmount > 0 && Number((finalTotal - plannedWalletAmount).toFixed(2)) === 0) &&
      paymentMethod !== "Online" &&
      paymentMethod !== "razorpay";

    if (willPayByCodBeforeWallet) {
      const codAvail = evaluateCodAvailability(settings, {
        hasQc: qcItemIds.length > 0,
        hasEcom: ecomItemIds.length > 0,
      });
      if (!codAvail.allowed) {
        if (session) await session.abortTransaction();
        await compensateDeductedStock();
        if (claimedFirstOrderPromo) {
          await releaseFirstOrderFreeShippingClaim(userId);
        }
        if (reservedPromotions.length > 0) {
          await releaseUnpersistedReservation(reservedPromotions);
          reservedPromotions = [];
        }
        return res.status(400).json({
          success: false,
          code: "COD_NOT_ALLOWED",
          message: codAvail.reason || "Cash on Delivery is not available for this order.",
        });
      }
    }

    let walletAmountUsed = 0;
    if (useWallet) {
      const availWallet = customer.walletAmount || 0;
      if (availWallet > 0) {
        walletAmountUsed = Math.min(availWallet, finalTotal);
        const debitRes = await debitWallet(
          userId,
          "CUSTOMER",
          walletAmountUsed,
          `Payment for order #${newOrder.orderNumber || newOrder._id.toString().slice(-6).toUpperCase()}`,
          newOrder._id.toString(),
          session || undefined,
          `CUSTOMER_WALLET_DEBIT_ORDER_${newOrder._id.toString()}`,
          "ORDER_PAYMENT"
        );

        if (!debitRes.success) {
          if (session) await session.abortTransaction();
          await compensateDeductedStock();
          if (claimedFirstOrderPromo) {
            await releaseFirstOrderFreeShippingClaim(userId);
          }
          if (reservedPromotions.length > 0) {
            await releaseUnpersistedReservation(reservedPromotions);
            reservedPromotions = [];
          }
          return res.status(400).json({
            success: false,
            message: debitRes.message || "Failed to debit customer wallet for order payment",
          });
        }
        debitedWalletAmount = walletAmountUsed;
        debitedOrderId = newOrder._id.toString();
      }
    }

    let remainingPayable = Number((finalTotal - walletAmountUsed).toFixed(2));
    newOrder.walletAmountUsed = Number(walletAmountUsed.toFixed(2));

    // COD charge: only when cash is actually collected (not fully wallet-paid, not online).
    // Quick Commerce and E-Commerce COD charges are computed independently from their respective
    // subtotals, summed for the customer total, and stored separately so Shiprocket only uses ecomCodCharge.
    const willPayByCod =
      !(walletAmountUsed > 0 && remainingPayable === 0) &&
      paymentMethod !== "Online" &&
      paymentMethod !== "razorpay";
    const codChargeEval = evaluateChannelCodCharges(settings, {
      isCod: willPayByCod,
      qcValue: qcItemIds.length > 0 ? qcSubtotal : 0,
      courierValue: ecomItemIds.length > 0 ? ecomSubtotal : 0,
    });
    const codCharge = codChargeEval.charge;
    if (codCharge > 0) remainingPayable = Number((remainingPayable + codCharge).toFixed(2));
    const orderTotal = Number((finalTotal + codCharge).toFixed(2));

    if (walletAmountUsed > 0 && remainingPayable === 0) {
      newOrder.paymentMethod = "Wallet";
      newOrder.paymentStatus = "Paid";
      newOrder.status = "Received";
      newOrder.onlineAmountPaid = 0;
      newOrder.codAmountPending = 0;
    } else {
      if (paymentMethod === "Online" || paymentMethod === "razorpay") {
        newOrder.paymentMethod = paymentMethod;
        newOrder.paymentStatus = "Pending";
        newOrder.status = "Pending";
        // R-09: what is DUE online. onlineAmountPaid stays 0 until the gateway captures it.
        newOrder.onlineAmountDue = remainingPayable;
        newOrder.onlineAmountPaid = 0;
        newOrder.codAmountPending = 0;
      } else {
        newOrder.paymentMethod = "COD";
        newOrder.paymentStatus = "Pending";
        newOrder.status = "Received";
        newOrder.codAmountPending = remainingPayable;
        newOrder.onlineAmountPaid = 0;
      }
    }

    // Construct Multi-Channel Fulfillment Groups
    const fulfillmentGroups: IFulfillmentGroup[] = [];
    if (qcItemIds.length > 0) {
      fulfillmentGroups.push({
        groupId: `FG_QC_${newOrder._id.toString()}`,
        fulfillmentType: 'LOCAL_DELIVERY',
        status: 'Pending',
        items: qcItemIds,
        subtotal: Number(qcSubtotal.toFixed(2)),
        shippingFee: Number(deliveryFee.toFixed(2)),
        deliveryOption: resolvedQcOption,
      });
    }
    if (ecomItemIds.length > 0) {
      const ecomSellerCount = ecomGroupsBySeller.size;
      let allocatedEcomShipping = 0;
      let groupIndex = 0;

      for (const [sellerKey, groupInfo] of ecomGroupsBySeller.entries()) {
        let groupShippingFee = 0;
        if (ecomShippingFee > 0 && ecomSellerCount > 0) {
          if (groupIndex === ecomSellerCount - 1) {
            // Last group takes remainder to reconcile parent shipping down to the exact paisa
            groupShippingFee = Number((ecomShippingFee - allocatedEcomShipping).toFixed(2));
          } else {
            groupShippingFee = Number((ecomShippingFee / ecomSellerCount).toFixed(2));
            allocatedEcomShipping += groupShippingFee;
          }
        }

        const fgId = ecomSellerCount === 1
          ? `FG_ECOM_${newOrder._id.toString()}`
          : `FG_ECOM_${sellerKey}_${newOrder._id.toString()}`;

        const isShiprocket = process.env.SHIPPING_PROVIDER?.toLowerCase() === 'shiprocket' ||
          (Boolean(process.env.SHIPROCKET_EMAIL) && Boolean(process.env.SHIPROCKET_PASSWORD));

        fulfillmentGroups.push({
          groupId: fgId,
          fulfillmentType: 'COURIER_SHIPPING',
          seller: groupInfo.sellerId,
          status: 'Processing',
          items: groupInfo.items,
          subtotal: Number(groupInfo.subtotal.toFixed(2)),
          shippingFee: groupShippingFee,
          deliveryOption: resolvedEcomOption,
          shippingDetails: {
            carrier: isShiprocket ? 'Shiprocket' : 'MockCourier Express',
          },
          thirdPartyOrderDetails: {
            providerId: isShiprocket ? 'shiprocket' : 'mock_provider',
            status: 'Processing',
            idempotencyKey: buildForwardShipmentOrderId(newOrder._id.toString(), fgId),
          },
        });

        groupIndex++;
      }
    }

    // Update Order with reconciled calculations and fulfillment groups
    newOrder.orderType = determinedOrderType;
    newOrder.fulfillmentGroups = fulfillmentGroups;
    newOrder.subtotal = Number(calculatedSubtotal.toFixed(2));
    // Informational GST already included in item prices; never add it to total again.
    newOrder.tax = Number(calculatedTax.toFixed(2));
    newOrder.total = orderTotal;
    newOrder.grandTotal = orderTotal; // Sync grandTotal alias
    newOrder.items = orderItemIds;
    newOrder.shipping = Number(combinedShippingFee.toFixed(2)); // Combined QC + Ecommerce shipping (₹0 if promo applied)
    newOrder.firstOrderFreeShippingApplied = firstOrderPromo.applied;
    newOrder.normalShippingAmount = Number(firstOrderPromo.normalShippingAmount.toFixed(2));
    newOrder.shippingDiscount = Number(firstOrderPromo.shippingDiscount.toFixed(2));
    newOrder.platformFee = Number(platformFee.toFixed(2)); // Platform fee charged once
    newOrder.smallCartFee = Number(smallCartFee.toFixed(2)); // Small cart fee (QC below threshold), platform income
    newOrder.codCharge = codCharge; // COD charge snapshot (settings may change later)
    newOrder.qcCodCharge = codChargeEval.qcCharge;
    newOrder.ecomCodCharge = codChargeEval.ecomCharge;
    if (deliveryDistanceKm !== undefined && Number.isFinite(deliveryDistanceKm)) {
      newOrder.deliveryDistanceKm = deliveryDistanceKm;
    }

    if (session) {
      await newOrder.save({ session });
      await session.commitTransaction();
    } else {
      // Validate before saving to catch errors with details
      const validationError = newOrder.validateSync();
      if (validationError) {
        console.error("DEBUG: Order Validation Error:", validationError.errors);
        throw validationError;
      }
      await newOrder.save();
    }
    // Order is persisted: the stock deductions now belong to it and must not be compensated.
    deductedStock.length = 0;
    debitedWalletAmount = 0;
    // Same for Buy X Get Y uses: from now on they are released only by cancellation/payment failure.
    reservedPromotions = [];

    // Commit coupon usage if order is confirmed at creation time (100% Wallet paid or COD)
    if (newOrder.couponCode && (newOrder.paymentStatus === "Paid" || newOrder.paymentMethod === "COD")) {
      await commitCouponUsage(newOrder);
    }

    // For Ecommerce fulfillment groups, trigger shipment manifestation & AWB generation if order is COD or Paid
    const ecomGroups = newOrder.fulfillmentGroups?.filter((g) => g.fulfillmentType === 'COURIER_SHIPPING') || [];
    if (ecomGroups.length > 0 && (newOrder.paymentStatus === 'Paid' || newOrder.paymentMethod === 'COD')) {
      for (const ecomGroup of ecomGroups) {
        try {
          await createEcommerceShipment(newOrder._id.toString(), ecomGroup.groupId);
        } catch (shipErr) {
          console.error(`Error creating ecommerce shipment for group ${ecomGroup.groupId} on order placement:`, shipErr);
          try {
            const { notifyAdminsOfCourierEvent } = await import("../../../services/sellerNotificationService");
            await notifyAdminsOfCourierEvent((req.app as any).get("io"), newOrder, "COURIER_BOOKING_FAILED",
              `Courier booking failed for order #${newOrder.orderNumber}: ${(shipErr as any)?.message || shipErr}. Fix it, then retry the shipment from the order page.`);
          } catch { /* alert is best-effort */ }
        }
      }
    }

    // Emit notification to all involved sellers (non-blocking for performance)
    try {
      const io: SocketIOServer = req.app.get("io") as SocketIOServer;
      if (io) {
        // Only notify sellers immediately if it's a COD order or already Paid (e.g. 100% Wallet)
        // Pending Online orders will notify after payment verification in paymentService
        if (newOrder.paymentMethod === "COD" || newOrder.paymentStatus === "Paid") {
          // Use newOrder directly - notifySellersOfOrderUpdate will handle fetching items if needed
          notifySellersOfOrderUpdate(io, newOrder, "NEW_ORDER");
          console.log(
            `📢 [${newOrder.paymentMethod}] Async seller notification triggered for order ${newOrder.orderNumber}`,
          );
        } else {
          console.log(
            `⏳ [Online] Seller notification deferred for order ${newOrder.orderNumber} until payment success`,
          );
        }
      }
    } catch (notificationError) {
      // Log error but don't fail the order creation
      console.error("Error notifying sellers:", notificationError);
    }

    // Send status notification to customer for order placement (COD or 100% Wallet paid orders ONLY)
    // For ONLINE orders, the customer and seller notifications are sent upon successful payment capture in paymentService.ts
    if (newOrder.paymentStatus === "Paid" || newOrder.paymentMethod === "COD") {
      try {
        const io: SocketIOServer = req.app.get("io") as SocketIOServer;
        sendOrderStatusNotification(newOrder._id.toString(), userId, newOrder.status, io).catch((e) =>
          console.error("Error sending Order Placed notification to customer:", e)
        );
      } catch (custNotifErr) {
        console.error("Error triggering customer order notification:", custNotifErr);
      }
    }

    return res.status(201).json({
      success: true,
      message: "Order placed successfully",
      data: newOrder,
    });
  } catch (error: any) {
    if (session) {
      try {
        await session.abortTransaction();
      } catch (abortError) {
        console.error("Error aborting transaction:", abortError);
      }
    }

    await compensateDeductedStock();

    if (!session && debitedWalletAmount > 0 && userId && debitedOrderId) {
      try {
        await creditWallet(
          userId,
          "CUSTOMER",
          debitedWalletAmount,
          `Refund for failed order creation #${debitedOrderId}`,
          debitedOrderId,
          undefined,
          undefined,
          `CUSTOMER_WALLET_REFUND_FAILED_ORDER_${debitedOrderId}`,
          "ORDER_CANCELLATION_REFUND"
        );
      } catch (refundErr) {
        console.error("Error refunding debited wallet on order creation failure:", refundErr);
      }
    }

    if (claimedFirstOrderPromo && userId) {
      try {
        await releaseFirstOrderFreeShippingClaim(userId);
      } catch (relErr) {
        console.error("Error releasing first order free shipping claim on order creation failure:", relErr);
      }
    }

    if (reservedPromotions.length > 0) {
      try {
        await releaseUnpersistedReservation(reservedPromotions);
      } catch (relErr) {
        console.error("[BOGO] Error releasing reserved offer usage on order creation failure:", relErr);
      }
      reservedPromotions = [];
    }

    if (error.message && error.message.includes("Insufficient stock")) {
      console.warn(`[ORDER] Order creation rejected: ${error.message}`);
    } else {
      console.error(`[ORDER] Order Creation Failed: ${error.message || error}`);
    }

    if (process.env.NODE_ENV !== "production") {
      console.log("DEBUG: Order Creation Error Detail:", {
        message: error.message,
        name: error.name,
        stack: error.stack,
      });
    }

    const isStockError =
      Boolean(error.stockConflict) ||
      error.errorCode === "INSUFFICIENT_STOCK" ||
      error.errorCode === "OUT_OF_STOCK" ||
      (typeof error.message === "string" && (
        error.message.includes("Insufficient stock") ||
        error.message.includes("out of stock") ||
        error.message.includes("no longer available") ||
        error.message.includes("minimum order quantity")
      ));

    if (isStockError) {
      return res.status(error.statusCode || 400).json({
        success: false,
        errorCode: error.errorCode || "INSUFFICIENT_STOCK",
        message: error.message,
        stockConflict: error.stockConflict || {
          message: error.message,
          isBelowMoq: error.message.includes("below") && error.message.includes("wholesale"),
        },
      });
    }

    // Return a more informative error message if it's a validation error
    let errorMessage = error.statusCode ? error.message : ("Error creating order. " + error.message);
    if (error.name === "ValidationError") {
      const fields = Object.keys(error.errors).join(", ");
      errorMessage = `Validation failed for fields: ${fields}. ${error.message}`;
    }

    if (error.errorCode === PLATFORM_QC_NOT_CONFIGURED) {
      console.warn(PLATFORM_QC_NOT_CONFIGURED, {
        userId,
        endpoint: 'customer-order-create',
      });
      return res.status(503).json({
        success: false,
        message: 'This service is not available in your location yet.',
      });
    }

    const statusCode = error.statusCode || (error.name === "ValidationError" ? 400 : 500);
    return res.status(statusCode).json({
      success: false,
      code: error.errorCode,
      message: errorMessage,
      error: error.message,
      serviceability: error.serviceability,
      details: error.errors,
      stack: process.env.NODE_ENV === "development" ? error.stack : undefined,
    });
  } finally {
    if (session) session.endSession();
  }
};

// Get authenticated customer's orders
export const getMyOrders = async (req: Request, res: Response) => {
  try {
    const userId = req.user!.userId;
    const { status, page = 1, limit = 10 } = req.query;

    const query: any = { customer: userId };

    if (status) {
      query.status = status; // Note: Model field is 'status', not 'orderStatus'
    }

    const pageNum = Math.max(1, parseInt(String(page), 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(String(limit), 10) || 10));
    const skip = (pageNum - 1) * limitNum;

    const orders = await Order.find(query)
      .populate({
        path: "items",
        populate: { path: "product", select: "productName mainImage price productType" },
      })
      .populate({
        path: "fulfillmentGroups.seller",
        select: "storeName sellerName city isPlatform",
      })
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limitNum);

    const total = await Order.countDocuments(query);
    const appSettingsDoc: any = await AppSettings.findOne().select("features.showSellerDetails").lean();
    const showSellerDetails = appSettingsDoc?.features?.showSellerDetails !== false;

    // Transform orders to match frontend Order type
    const transformedOrders = orders.map((order) => {
      const orderObj = order.toObject();
      const sanitizedGroups = (orderObj.fulfillmentGroups || []).map((fg: any) => {
        const { thirdPartyOrderDetails, ...safeGroup } = fg;
        if (!showSellerDetails && safeGroup.seller && typeof safeGroup.seller === "object" && !safeGroup.seller.isPlatform) {
          safeGroup.seller = {
            _id: safeGroup.seller._id,
            storeName: "Olovely Fulfillment",
          };
        }
        return safeGroup;
      });

      const inferredOrderType = orderObj.orderType || (
        sanitizedGroups.some((g: any) => g.fulfillmentType === 'COURIER_SHIPPING')
          ? (sanitizedGroups.some((g: any) => g.fulfillmentType === 'LOCAL_DELIVERY') ? 'MIXED' : 'ECOMMERCE')
          : 'QUICK_COMMERCE'
      );

      const isDeliveredOrCompleted = ["Delivered", "Completed"].includes(orderObj.status);
      const isPaymentCompleted = orderObj.paymentStatus === "Paid" || (orderObj.paymentMethod === "COD" && isDeliveredOrCompleted);
      const hasRequiredInvoiceData = Boolean(orderObj._id && orderObj.items && orderObj.items.length > 0 && orderObj.total != null);
      const invoiceEnabled = orderObj.invoiceEnabled === true || (isDeliveredOrCompleted && isPaymentCompleted && hasRequiredInvoiceData);

      return {
        ...orderObj,
        orderType: inferredOrderType,
        fulfillmentGroups: sanitizedGroups,
        id: orderObj._id.toString(),
        totalItems: Array.isArray(orderObj.items) ? orderObj.items.length : 0,
        totalAmount: orderObj.total,
        fees: {
          platformFee: orderObj.platformFee || 0,
          deliveryFee: orderObj.shipping || 0,
          smallCartFee: Number(orderObj.smallCartFee) || 0,
          codCharge: Number(orderObj.codCharge) || 0,
        },
        firstOrderFreeShippingApplied: Boolean(orderObj.firstOrderFreeShippingApplied),
        normalShippingAmount: orderObj.normalShippingAmount ?? (orderObj.shipping || 0),
        shippingDiscount: orderObj.shippingDiscount ?? 0,
        // Invoice enablement and number
        invoiceEnabled,
        invoiceNumber: orderObj.invoiceNumber || (invoiceEnabled ? `INV-${orderObj.orderNumber || orderObj._id.toString().slice(-8).toUpperCase()}` : undefined),
        // Keep original fields for backward compatibility
        subtotal: orderObj.subtotal,
        address: orderObj.deliveryAddress,
      };
    });

    return res.status(200).json({
      success: true,
      data: transformedOrders,
      pagination: {
        page: pageNum,
        limit: limitNum,
        total,
        pages: Math.ceil(total / limitNum),
      },
    });
  } catch (error: any) {
    return res.status(500).json({
      success: false,
      message: "Error fetching orders",
      error: error.message,
    });
  }
};

// Get single order details
export const getOrderById = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const userId = req.user!.userId;

    const isObjectId = mongoose.Types.ObjectId.isValid(id);
    const orderQuery = isObjectId
      ? { $or: [{ _id: id }, { orderNumber: id }], customer: userId }
      : { orderNumber: id, customer: userId };

    // Find order and ensure it belongs to the user
    const order = await Order.findOne(orderQuery)
      .populate({
        path: "items",
        populate: [
          {
            path: "product",
            select: "productName mainImage pack manufacturer price productType packageDetails",
          },
          { path: "seller", select: "storeName city phone fssaiLicNo isPlatform" },
        ],
      })
      .populate("deliveryBoy", "name mobile phone profileImage vehicleNumber")
      .populate({
        path: "fulfillmentGroups.seller",
        select: "storeName sellerName city phone address isPlatform",
      })
      .populate({
        path: "fulfillmentGroups.deliveryBoy",
        select: "name mobile phone profileImage vehicleNumber",
      });

    if (!order) {
      return res.status(404).json({
        success: false,
        message: "Order not found",
      });
    }

    const appSettingsDoc: any = await AppSettings.findOne().select("features.showSellerDetails").lean();
    const showSellerDetails = appSettingsDoc?.features?.showSellerDetails !== false;

    // OTP belongs to the local-delivery fulfillment, not the mixed parent.
    const customer = await Customer.findById(userId).select("deliveryOtp");
    const deliveryOtp = !hasActiveLocalDeliveryFulfillment(order)
      ? null
      : (order.deliveryOtp || customer?.deliveryOtp);


    // Transform order to match frontend Order type
    const orderObj = order.toObject();

    // Fetch existing return requests for items in this order
    const itemIds = (orderObj.items || []).map((i: any) => i._id);
    const existingReturns = await Return.find({
      orderItem: { $in: itemIds },
    }).sort({ createdAt: -1 });
    const returnMap = new Map(existingReturns.map((r: any) => [r.orderItem.toString(), r]));

    const enrichedItems = await Promise.all(
      (orderObj.items || []).map(async (item: any) => {
        const prodId = item.product?._id || item.product;
        const prod = prodId ? await Product.findById(prodId).select("isReturnable maxReturnDays productType") : null;
        const isReturnable = prod?.isReturnable || false;
        const maxReturnDays = prod?.maxReturnDays || 7;
        const productType = prod?.productType || item.product?.productType || "QUICK_COMMERCE";

        const deliveryDate = orderObj.deliveredAt || orderObj.updatedAt || orderObj.createdAt;
        const expiryDate = new Date(deliveryDate);
        expiryDate.setDate(expiryDate.getDate() + maxReturnDays);
        const isReturnWindowActive = new Date() <= expiryDate;

        const activeReturn: any = returnMap.get(item._id.toString());
        const isVendorItem = item.ownerType !== "PLATFORM" && !item.seller?.isPlatform;
        const safeItem = {
          ...item,
          productType,
          isReturnable,
          maxReturnDays,
          returnExpiryDate: expiryDate.toISOString(),
          isReturnWindowActive,
          activeReturnStatus: activeReturn ? activeReturn.status : null,
          activeReturnId: activeReturn ? activeReturn._id : null,
          activeReturnRejectionReason: activeReturn?.rejectionReason || null,
        };

        if (!showSellerDetails && isVendorItem) {
          if (safeItem.seller && typeof safeItem.seller === "object") {
            safeItem.seller = {
              _id: safeItem.seller._id,
              storeName: "Olovely Fulfillment",
            };
          }
          safeItem.billingEntityName = "Olovely Partner Store";
          delete safeItem.billingEntityGstin;
        }

        return safeItem;
      })
    );


    const isDeliveredOrCompleted = ["Delivered", "Completed"].includes(orderObj.status);
    const isPaymentCompleted = orderObj.paymentStatus === "Paid" || (orderObj.paymentMethod === "COD" && isDeliveredOrCompleted);
    const hasRequiredInvoiceData = Boolean(orderObj._id && orderObj.items && orderObj.items.length > 0 && orderObj.total != null);
    const invoiceEnabled = orderObj.invoiceEnabled === true || (isDeliveredOrCompleted && isPaymentCompleted && hasRequiredInvoiceData);

    const sanitizedGroups = (orderObj.fulfillmentGroups || []).map((fg: any) => {
      const { thirdPartyOrderDetails, ...safeGroup } = fg;
      if (!showSellerDetails && safeGroup.seller && typeof safeGroup.seller === "object" && !safeGroup.seller.isPlatform) {
        safeGroup.seller = {
          _id: safeGroup.seller._id,
          storeName: "Olovely Fulfillment",
        };
      }
      return safeGroup;
    });

    const inferredOrderType = orderObj.orderType || (
      sanitizedGroups.some((g: any) => g.fulfillmentType === 'COURIER_SHIPPING')
        ? (sanitizedGroups.some((g: any) => g.fulfillmentType === 'LOCAL_DELIVERY') ? 'MIXED' : 'ECOMMERCE')
        : 'QUICK_COMMERCE'
    );

    const transformedOrder = {
      ...orderObj,
      orderType: inferredOrderType,
      fulfillmentGroups: sanitizedGroups,
      items: enrichedItems,
      id: orderObj._id.toString(),
      totalItems: Array.isArray(orderObj.items) ? orderObj.items.length : 0,
      totalAmount: orderObj.total,
      fees: {
        platformFee: orderObj.platformFee || 0,
        deliveryFee: orderObj.shipping || 0,
        smallCartFee: Number(orderObj.smallCartFee) || 0,
        codCharge: Number(orderObj.codCharge) || 0,
      },
      firstOrderFreeShippingApplied: Boolean(orderObj.firstOrderFreeShippingApplied),
      normalShippingAmount: orderObj.normalShippingAmount ?? (orderObj.shipping || 0),
      shippingDiscount: orderObj.shippingDiscount ?? 0,
      // Keep original fields for backward compatibility
      subtotal: orderObj.subtotal,
      address: orderObj.deliveryAddress,
      // Strict business rule for invoice enablement
      invoiceEnabled,
      invoiceNumber: orderObj.invoiceNumber || (invoiceEnabled ? `INV-${orderObj.orderNumber || orderObj._id.toString().slice(-8).toUpperCase()}` : undefined),
      // Include saved instructions / requests for read-only post-delivery display
      deliveryInstructions: orderObj.deliveryInstructions || (orderObj as any).instructions || "",
      specialRequests: orderObj.specialRequests || "",
      // Include customer's permanent delivery OTP (null if delivered)
      deliveryOtp,
      // Map deliveryBoy to deliveryPartner for frontend with phone/mobile fallback
      deliveryPartner: orderObj.deliveryBoy
        ? {
            ...orderObj.deliveryBoy,
            phone: (orderObj.deliveryBoy as any).mobile || (orderObj.deliveryBoy as any).phone || "",
            mobile: (orderObj.deliveryBoy as any).mobile || (orderObj.deliveryBoy as any).phone || "",
          }
        : undefined,
    };

    console.log(`\n[CUSTOMER ORDER RESPONSE]\nOrder ID: ${transformedOrder.id}\nstatus: ${transformedOrder.status}\npaymentStatus: ${transformedOrder.paymentStatus}\npaymentId: ${transformedOrder.paymentId || 'N/A'}`);

    return res.status(200).json({
      success: true,
      data: transformedOrder,
    });
  } catch (error: any) {
    return res.status(500).json({
      success: false,
      message: "Error fetching order detail",
      error: error.message,
    });
  }
};

/**
 * Refresh Delivery OTP
 */
export const refreshDeliveryOtp = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const userId = req.user!.userId;

    const order = await Order.findOne({ _id: id, customer: userId });
    if (!order) {
      return res
        .status(404)
        .json({ success: false, message: "Order not found" });
    }

    if (!hasActiveLocalDeliveryFulfillment(order)) {
      return res
        .status(400)
        .json({ success: false, message: "Local delivery is already complete" });
    }

    // Generate and send new OTP
    const result = await generateDeliveryOtp(id);
    const updatedOrder = await Order.findById(id).select("deliveryOtp deliveryOtpExpiresAt").lean();

    // Emit socket event if needed (customer room)
    const io = (req.app as any).get("io");
    if (io) {
      io.to(`order-${id}`).emit("delivery-otp-refreshed", {
        orderId: id,
        deliveryOtp: updatedOrder?.deliveryOtp ?? order.deliveryOtp,
        expiresAt: updatedOrder?.deliveryOtpExpiresAt ?? order.deliveryOtpExpiresAt,
      });
    }

    return res.status(200).json(result);
  } catch (error: any) {
    console.error("Error refreshing delivery OTP:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to refresh delivery OTP",
      error: error.message,
    });
  }
};

/**
 * Switch an unpaid ONLINE order to Cash on Delivery (same order, no duplicate).
 * Used when the customer closes / fails Razorpay and then chooses COD at checkout.
 * Allowed only while the order is still Online + payment Pending + status Pending, and only
 * after Razorpay confirms no payment exists for it. Then it runs exactly what a COD order runs
 * at placement: coupon usage, courier booking, seller alert and customer notification.
 */
export const switchOrderToCod = async (req: Request, res: Response) => {
  try {
    const userId = (req as any).user?.userId;
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: "Invalid order id" });
    }

    const order: any = await Order.findOne({ _id: id, customer: userId });
    if (!order) return res.status(404).json({ success: false, message: "Order not found" });

    const isOnline = order.paymentMethod === "Online" || order.paymentMethod === "razorpay";
    if (!isOnline || order.paymentStatus !== "Pending" || order.status !== "Pending") {
      return res.status(409).json({
        success: false,
        code: "ORDER_NOT_SWITCHABLE",
        message: order.paymentStatus === "Paid"
          ? "This order is already paid online."
          : "This order can no longer be changed to Cash on Delivery.",
      });
    }

    // Never ask for cash if the online payment actually went through.
    let gatewayPaid = false;
    try {
      gatewayPaid = await hasGatewayPaymentForOrder(String(order._id));
    } catch (gwErr: any) {
      console.error(`[COD switch] Payment check failed for ${order.orderNumber}:`, gwErr?.message || gwErr);
      return res.status(503).json({
        success: false,
        code: "PAYMENT_STATUS_UNKNOWN",
        message: "We couldn't confirm your online payment status. Please wait a minute and check My Orders before paying again.",
      });
    }
    if (gatewayPaid) {
      return res.status(409).json({
        success: false,
        code: "ONLINE_PAYMENT_RECEIVED",
        message: "Your online payment was received for this order. Please check My Orders — no cash is needed.",
      });
    }

    // COD charge (admin settings now) for both QC and courier parts; computed from the total WITHOUT
    // any earlier COD charge and written with $set, so a retried / repeated switch never adds it twice.
    const switchSettings = await AppSettings.getSettings();
    const activeGroups = (order.fulfillmentGroups || []).filter((g: any) => g.status !== "Cancelled");
    const switchQcGroups = activeGroups.filter((g: any) => g.fulfillmentType === "LOCAL_DELIVERY");
    const switchEcomGroups = activeGroups.filter((g: any) => g.fulfillmentType === "COURIER_SHIPPING" || g.fulfillmentType === "THIRD_PARTY_API");
    const hasQc = switchQcGroups.length > 0 || (activeGroups.length === 0 && order.orderType !== "ECOMMERCE");
    const hasEcom = switchEcomGroups.length > 0 || (activeGroups.length === 0 && order.orderType === "ECOMMERCE");

    const switchCodAvail = evaluateCodAvailability(switchSettings, { hasQc, hasEcom });
    if (!switchCodAvail.allowed) {
      return res.status(400).json({
        success: false,
        code: "COD_NOT_ALLOWED",
        message: switchCodAvail.reason || "Cash on Delivery is not available for this order.",
      });
    }

    const qcValue = switchQcGroups.length > 0
      ? switchQcGroups.reduce((s: number, g: any) => s + Math.max(0, Number(g.subtotal) || 0), 0)
      : (hasQc && !hasEcom ? Math.max(0, Number(order.subtotal) || 0) : 0);
    const courierValue = switchEcomGroups.length > 0
      ? switchEcomGroups.reduce((s: number, g: any) => s + Math.max(0, Number(g.subtotal) || 0), 0)
      : (hasEcom && !hasQc ? Math.max(0, Number(order.subtotal) || 0) : 0);
    const previousCodCharge = Math.max(0, Number(order.codCharge) || 0);
    const totalWithoutCodCharge = Math.max(0, (Number(order.total) || 0) - previousCodCharge);
    const switchCodEval = evaluateChannelCodCharges(switchSettings, { isCod: true, qcValue, courierValue });
    const switchCodCharge = switchCodEval.charge;
    const switchedTotal = Number((totalWithoutCodCharge + switchCodCharge).toFixed(2));
    const codAmountPending = Number(Math.max(0, switchedTotal - (order.walletAmountUsed || 0)).toFixed(2));
    // Atomic: only one request can switch it, and never after a payment capture flipped it.
    const switched: any = await Order.findOneAndUpdate(
      { _id: order._id, customer: userId, paymentMethod: order.paymentMethod, paymentStatus: "Pending", status: "Pending" },
      {
        $set: {
          paymentMethod: "COD",
          status: "Received",
          codCharge: switchCodCharge,
          qcCodCharge: switchCodEval.qcCharge,
          ecomCodCharge: switchCodEval.ecomCharge,
          total: switchedTotal,
          grandTotal: switchedTotal,
          codAmountPending,
          onlineAmountDue: 0,
          onlineAmountPaid: 0,
          paymentSwitchedToCodAt: new Date(),
        },
        $unset: { codPayNowRazorpayOrderId: 1 },
      },
      { new: true },
    );
    if (!switched) {
      return res.status(409).json({
        success: false,
        code: "ORDER_NOT_SWITCHABLE",
        message: "This order changed while we were updating it. Please check My Orders.",
      });
    }
    console.log(`[COD switch] Order ${switched.orderNumber} switched from Online to COD (₹${codAmountPending} to collect)`);

    // Same post-placement steps as a COD order created directly.
    if (switched.couponCode) {
      try { await commitCouponUsage(switched); } catch (e) { console.error("[COD switch] coupon usage commit failed:", e); }
    }
    const ecomGroups = (switched.fulfillmentGroups || []).filter((g: any) => g.fulfillmentType === "COURIER_SHIPPING");
    for (const ecomGroup of ecomGroups) {
      try {
        await createEcommerceShipment(switched._id.toString(), ecomGroup.groupId);
      } catch (shipErr) {
        console.error(`[COD switch] courier booking failed for group ${ecomGroup.groupId}:`, shipErr);
        try {
          const { notifyAdminsOfCourierEvent } = await import("../../../services/sellerNotificationService");
          await notifyAdminsOfCourierEvent((req.app as any).get("io"), switched, "COURIER_BOOKING_FAILED",
            `Courier booking failed for order #${switched.orderNumber}: ${(shipErr as any)?.message || shipErr}. Fix it, then retry the shipment from the order page.`);
        } catch { /* best-effort alert */ }
      }
    }
    try {
      const io: SocketIOServer = req.app.get("io") as SocketIOServer;
      if (io) notifySellersOfOrderUpdate(io, switched, "NEW_ORDER");
      sendOrderStatusNotification(switched._id.toString(), userId, switched.status, io).catch((e) =>
        console.error("[COD switch] customer notification failed:", e),
      );
    } catch (notifyErr) {
      console.error("[COD switch] notifications failed:", notifyErr);
    }

    const fresh = await Order.findById(switched._id);
    return res.status(200).json({
      success: true,
      message: "Order changed to Cash on Delivery",
      data: fresh,
    });
  } catch (error: any) {
    console.error("Error switching order to COD:", error);
    return res.status(500).json({ success: false, message: error.message || "Failed to change payment method" });
  }
};

// Cancel Order
export const cancelOrder = async (req: Request, res: Response) => {
  let session: mongoose.ClientSession | null = null;
  try {
    const { id } = req.params;
    const { reason } = req.body || {};
    const userId = req.user!.userId;

    if (!reason) {
      return res
        .status(400)
        .json({ success: false, message: "Cancellation reason is required" });
    }

    // Only start session if we are on a replica set (required for transactions)
    try {
      session = await mongoose.startSession();
      session.startTransaction();
    } catch (sessionError) {
      console.warn(
        "MongoDB Transactions not supported or failed to start. Proceeding without transaction.",
      );
      session = null;
    }

    const order = session
      ? await Order.findOne({ _id: id, customer: userId }).session(session)
      : await Order.findOne({ _id: id, customer: userId });

    if (!order) {
      if (session) await session.abortTransaction();
      return res
        .status(404)
        .json({ success: false, message: "Order not found" });
    }

    if (
      [
        "Delivered",
        "Cancelled",
        "Returned",
        "Rejected",
        // Quick Commerce: the rider already has the parcel
        "Picked up",
        "Out for Delivery",
        "Shipped",
      ].includes(order.status)
    ) {
      if (session) await session.abortTransaction();
      return res.status(400).json({
        success: false,
        message: `Order cannot be cancelled as it is already ${order.status}`,
      });
    }

    // Check Ecommerce fulfillment group cancellation boundary.
    // A courier group is labelled 'Shipped' as soon as its AWB is booked, so the boundary is the
    // carrier's real progress (picked up / in transit / delivered), not that label.
    if (order.fulfillmentGroups && order.fulfillmentGroups.length > 0) {
      const dispatchedEcomGroup: any = order.fulfillmentGroups.find((g: any) => isCourierGroupPastPickup(g));
      if (dispatchedEcomGroup) {
        if (session) await session.abortTransaction();
        return res.status(400).json({
          success: false,
          message: `Ecommerce items cannot be cancelled after the courier has picked them up (Carrier Status: ${dispatchedEcomGroup.thirdPartyOrderDetails?.status || dispatchedEcomGroup.status})`,
        });
      }

      // Cancel every booked courier shipment with the carrier BEFORE cancelling locally, so the
      // order is never shown as cancelled while a courier still has a pickup booked.
      const carrierCancelledGroupIds: string[] = [];
      for (const group of order.fulfillmentGroups as any[]) {
        const carrierResult = await requestCourierGroupCancellation(group, reason);
        if (!carrierResult.success) {
          if (session) await session.abortTransaction();
          // Groups already cancelled with the carrier in this attempt must not stay "active" locally.
          for (const cancelledGroupId of carrierCancelledGroupIds) {
            await Order.updateOne(
              { _id: order._id, 'fulfillmentGroups.groupId': cancelledGroupId },
              { $set: { 'fulfillmentGroups.$.status': 'Cancelled', 'fulfillmentGroups.$.thirdPartyOrderDetails.status': 'Cancelled' } }
            );
          }
          console.error(`[Customer Cancel] Carrier refused cancellation for order ${order.orderNumber} group ${group.groupId}: ${carrierResult.message}`);
          return res.status(400).json({
            success: false,
            message: "This order can no longer be cancelled because the courier shipment could not be cancelled. Please contact support.",
          });
        }
        if (!carrierResult.skipped) {
          carrierCancelledGroupIds.push(String(group.groupId));
          if (group.thirdPartyOrderDetails) group.thirdPartyOrderDetails.status = 'Cancelled';
        }
      }
    }

    // Atomically claim the Cancelled transition BEFORE restoring stock or issuing refunds,
    // preventing races against concurrent delivery OTP completion or double-cancel calls.
    const NON_CANCELLABLE_STATUSES = [
      "Delivered",
      "Cancelled",
      "Returned",
      "Rejected",
      "Picked up",
      "Out for Delivery",
      "Shipped",
    ];
    if (order.fulfillmentGroups) {
      for (const group of order.fulfillmentGroups) {
        group.status = "Cancelled";
      }
    }
    const cancelSet: Record<string, unknown> = {
      status: "Cancelled",
      ...(order.fulfillmentGroups ? { fulfillmentGroups: order.fulfillmentGroups } : {}),
      ...(order.deliveryBoy ? { deliveryBoyStatus: "Failed" } : {}),
    };
    const claimedCancelledOrder = await Order.findOneAndUpdate(
      { _id: order._id, status: { $nin: NON_CANCELLABLE_STATUSES } },
      { $set: cancelSet },
      { ...(session ? { session } : {}), new: true }
    );
    if (!claimedCancelledOrder) {
      if (session) await session.abortTransaction();
      return res.status(400).json({
        success: false,
        message: "Order cannot be cancelled because its status changed concurrently.",
      });
    }
    order.status = "Cancelled";
    if (order.deliveryBoy) {
      order.deliveryBoyStatus = "Failed";
    }

    // Restore stock — use mutateStock for atomicity and variation isolation
    for (const item of order.items) {
      const orderItem = session
        ? await OrderItem.findById(item).session(session)
        : await OrderItem.findById(item);

      if (orderItem) {
        let resolvedVariationId: string | null = null;
        if ((orderItem as any).variationId) {
          resolvedVariationId = (orderItem as any).variationId.toString();
        } else if (orderItem.variation && orderItem.product) {
          const prodForLookup = await Product.findById(orderItem.product).select('variations').lean();
          if (prodForLookup?.variations?.length) {
            const matchedVar: any = prodForLookup.variations.find((v: any) =>
              v.value === orderItem.variation || v.title === orderItem.variation || v.pack === orderItem.variation
            );
            if (matchedVar?._id) resolvedVariationId = matchedVar._id.toString();
          }
        }

        const prodForStockCheck = await Product.findById(orderItem.product).select('stock variations').lean();
        if (prodForStockCheck) {
          try {
            await mutateStock({
              productId: orderItem.product.toString(),
              variationId: resolvedVariationId,
              quantity: +orderItem.quantity,
              type: 'RETURN',
              referenceType: 'RETURN',
              referenceId: orderItem.order.toString(),
              orderItemId: orderItem._id.toString(),
              performedByRole: 'SYSTEM',
              note: 'Order cancellation stock restore',
            });
          } catch (stockRestoreErr: any) {
            console.warn(`[CancelOrder] Failed to restore stock for product ${orderItem.product}:`, stockRestoreErr.message);
          }
        }

        orderItem.status = "Cancelled";
        if (session) {
          await orderItem.save({ session });
        } else {
          await orderItem.save();
        }
      }
    }

    if (session) {
      await session.commitTransaction();
    }

    // Release first-order free shipping claim so customer retains future eligibility
    if (order.firstOrderFreeShippingApplied) {
      try {
        const custId = (order.customer as any)?._id || order.customer;
        await releaseFirstOrderFreeShippingClaim(custId);
      } catch (relErr) {
        console.error("Error releasing first order free shipping claim on customer cancellation:", relErr);
      }
    }
    await releasePromotionUsageSafely(order, "customer cancellation");

    // ─── PRE-FULFILLMENT CANCELLATION REFUND ────────────────────────────
    // BUG FIX: Old code only triggered for paymentMethod === "Online",
    // causing wallet-only orders to lose money on customer self-cancellation.
    const customerActuallyPaid =
      (order.walletAmountUsed && order.walletAmountUsed > 0) ||
      (order.onlineAmountPaid && order.onlineAmountPaid > 0);

    if (customerActuallyPaid && order.paymentStatus !== "Refunded") {
      try {
        const { handleOnlineOrderCancellation } = await import("../../../services/refundSettlementService");
        await handleOnlineOrderCancellation(order._id.toString(), reason);
        console.log(`[Customer Cancel] Refund issued for order ${order.orderNumber} (wallet: ₹${order.walletAmountUsed || 0}, online: ₹${order.onlineAmountPaid || 0})`);
      } catch (refundErr) {
        console.error("Error issuing refund on customer cancellation:", refundErr);
      }
    }

    // Courier shipments were already cancelled with the carrier before the local cancellation above.

    // Mark DeliveryAssignment as Cancelled so delivery boy is available for new orders
    if (order.deliveryBoy) {
      await DeliveryAssignment.findOneAndUpdate(
        { order: order._id },
        { status: "Cancelled", failedAt: new Date(), failureReason: "Order cancelled by customer" },
        { new: true }
      ).exec();
    }

    // Notify
    try {
      const io = (req.app as any).get("io");
      if (io) {
        await notifySellersOfOrderUpdate(io, order, "ORDER_CANCELLED");

        if (order.deliveryBoy) {
          const deliveryBoyId = order.deliveryBoy.toString();
          io.to(`delivery-${deliveryBoyId}`).emit("order-cancelled", {
            orderId: order._id,
            orderNumber: order.orderNumber,
            status: "Cancelled",
            message: "Order has been cancelled by the customer. You are now available for the next order.",
          });
        }

        io.to(`order-${order._id}`).emit("order-cancelled", {
          orderId: order._id,
          status: "Cancelled",
          message: "Order has been cancelled",
        });

        const custId = (order.customer as any)?._id?.toString() || order.customer?.toString();
        if (custId) {
          sendOrderStatusNotification(order._id.toString(), custId, "Cancelled", io).catch((e) =>
            console.error("Error sending customer cancel notification:", e)
          );
        }
      }
    } catch (err) {
      console.error("Notification error:", err);
    }

    return res.status(200).json({
      success: true,
      message: "Order cancelled successfully",
      data: {
        id: order._id,
        status: order.status,
        cancelledAt: order.cancelledAt,
      },
    });
  } catch (error: any) {
    if (session) {
      try {
        await session.abortTransaction();
      } catch (e) { }
    }
    console.error("Error cancelling order:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to cancel order",
      error: error.message,
    });
  } finally {
    if (session) session.endSession();
  }
};

/**
 * Update Order Notes (Instructions/Special Requests)
 */
export const updateOrderNotes = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { deliveryInstructions, specialRequests } = req.body || {};
    const userId = req.user!.userId;

    const order = await Order.findOne({ _id: id, customer: userId });

    if (!order) {
      return res.status(404).json({ success: false, message: "Order not found" });
    }

    if (["Delivered", "Cancelled", "Returned"].includes(order.status)) {
      return res.status(400).json({
        success: false,
        message: `Cannot update notes for ${order.status} order`,
      });
    }

    if (deliveryInstructions !== undefined) order.deliveryInstructions = deliveryInstructions;
    if (specialRequests !== undefined) order.specialRequests = specialRequests;

    await order.save();

    return res.status(200).json({
      success: true,
      message: "Order notes updated",
      data: {
        deliveryInstructions: order.deliveryInstructions,
        specialRequests: order.specialRequests,
      },
    });
  } catch (error: any) {
    console.error("Error updating order notes:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to update order notes",
      error: error.message,
    });
  }
};

/**
 * Customer Return Request Endpoint with Backend Validation
 */
export const requestItemReturn = async (req: Request, res: Response) => {
  try {
    const id = req.params.id || req.params.orderId;
    const {
      orderItemId, reason, description, quantity, requestType: rawRequestType,
      replacementProductId, replacementVariationId,
    } = req.body;
    const userId = req.user!.userId;
    const requestType: "RETURN" | "EXCHANGE" = rawRequestType === "EXCHANGE" ? "EXCHANGE" : "RETURN";
    const typeLabel = requestType === "EXCHANGE" ? "Exchange" : "Return";

    if (!orderItemId || !reason) {
      return res.status(400).json({ success: false, message: `Order item ID and ${typeLabel.toLowerCase()} reason are required` });
    }

    const order = await Order.findOne({ _id: id, customer: userId }).populate("items");
    if (!order) {
      return res.status(404).json({ success: false, message: "Order not found" });
    }

    if (order.status !== "Delivered") {
      return res.status(400).json({ success: false, message: "Returns and exchanges can only be requested for delivered orders" });
    }

    const item = (order.items as any[]).find(
      (i: any) => i._id?.toString() === orderItemId || i.id === orderItemId
    );
    if (!item) {
      return res.status(404).json({ success: false, message: "Order item not found in this order" });
    }

    const productId = item.product?._id || item.product;
    const product = await Product.findById(productId);
    if (!product || product.isReturnable === false) {
      return res.status(400).json({ success: false, message: `This product is marked non-${requestType === "EXCHANGE" ? "exchangeable" : "returnable"}` });
    }

    const deliveredAt = order.deliveredAt || order.updatedAt || order.createdAt;
    const windowDays = product.maxReturnDays ?? 7;
    const deadline = new Date(deliveredAt);
    deadline.setDate(deadline.getDate() + windowDays);

    if (Date.now() > deadline.getTime()) {
      return res.status(400).json({ success: false, message: `${typeLabel} window for this product has expired (${windowDays} days)` });
    }

    const existingReturn = await Return.findOne({
      orderItem: item._id,
      status: { $ne: "Rejected" },
    });

    if (existingReturn) {
      const existingType = existingReturn.requestType === "EXCHANGE" ? "exchange" : "return";
      return res.status(400).json({
        success: false,
        message: `An active ${existingType} request already exists for this item (Status: ${existingReturn.status})`,
      });
    }

    const returnQty = quantity && quantity > 0 ? Math.min(quantity, item.quantity) : item.quantity;

    const replacement = requestType === "EXCHANGE"
      ? await buildExchangeReplacement(item, returnQty, replacementProductId, replacementVariationId)
      : undefined;
    const fulfillmentGroupId = order.fulfillmentGroups?.find((group: any) =>
      group.items?.some((groupItemId: any) => groupItemId.toString() === item._id.toString())
    )?.groupId;

    const newReturn = await Return.create({
      order: order._id,
      orderItem: item._id,
      customer: userId,
      requestType,
      reason,
      description: description || "",
      quantity: returnQty,
      status: "Pending",
      reverseLogisticsStatus: product.productType === 'ECOMMERCE' ? 'PENDING' : 'NOT_REQUIRED',
      ...(replacement && {
        replacement: {
          ...replacement,
          fulfillmentGroupId,
          idempotencyKey: 'pending-until-return-created',
          inventoryIdempotencyKey: 'pending-until-return-created',
        },
      }),
    });
    if (newReturn.replacement) {
      newReturn.replacement.idempotencyKey = buildReplacementShipmentOrderId(newReturn._id.toString());
      newReturn.replacement.inventoryIdempotencyKey = `exchange:${newReturn._id}:replacement:inventory`;
      await newReturn.save();
    }

    // Notify seller of new return/exchange request
    try {
      const { sendReturnRequestNotificationToSeller, sendReturnRequestNotificationToCustomer } = await import("../../../services/notificationService");
      const sellerId = item.seller?._id?.toString() || item.seller?.toString() || item.vendor?.toString();
      const io = req.app.get("io");

      if (sellerId) {
        await sendReturnRequestNotificationToSeller(
          sellerId,
          order.orderNumber || "N/A",
          product.productName || "Product",
          newReturn._id.toString(),
          io,
          requestType,
          order._id.toString()
        );
      }

      // Notify customer that request was submitted
      await sendReturnRequestNotificationToCustomer(
        userId,
        order.orderNumber || "N/A",
        product.productName || "Product",
        newReturn._id.toString(),
        io,
        requestType,
        order._id.toString()
      );
    } catch (notifErr) {
      console.error(`Error notifying seller/customer of ${typeLabel.toLowerCase()} request:`, notifErr);
    }

    return res.status(201).json({
      success: true,
      message: `${typeLabel} request submitted successfully`,
      data: newReturn,
    });

  } catch (error: any) {
    if (error instanceof ReturnLogisticsError) {
      return res.status(error.statusCode).json({ success: false, code: error.apiCode, message: error.message });
    }
    console.error("Error requesting item return/exchange:", error);
    return res.status(500).json({ success: false, message: "Failed to submit request", error: error.message });
  }
};

export const requestCustomerReturn = requestItemReturn;

