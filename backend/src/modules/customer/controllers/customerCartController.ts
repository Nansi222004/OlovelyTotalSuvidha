import { Request, Response } from 'express';
import Cart from '../../../models/Cart';
import CartItem from '../../../models/CartItem';
import Product from '../../../models/Product';
import Category from '../../../models/Category';
// Ensure Category model is registered for populate
void Category;
import { findSellersWithinRange } from '../../../utils/locationHelper';
import mongoose from 'mongoose';
import AppSettings from '../../../models/AppSettings';
import { getRoadDistances } from '../../../services/mapService';
import Seller from '../../../models/Seller';
import { checkWholesaleEligibility, validateWholesalePrice } from '../../../utils/categoryChannelHelper';
import { resolveAvailableStock } from '../../../utils/stockHelper';
import { evaluateFirstOrderFreeShipping } from '../../../services/shipping/shippingPromotionService';
import { evaluateSmallCart, evaluateCourierShipping, evaluateChannelCodCharges, evaluateCodAvailability } from '../../../services/cartChargesService';
import { getCommerceChannels } from '../../../services/commerceChannelService';
import { resolveInventoryOwner, isSellerShopClosed, shopClosedMessage } from '../../../utils/inventoryHelper';
import {
    evaluateEcommerce,
    evaluatePlatformQuickCommerce,
    evaluateSellerQuickCommerce,
    PLATFORM_QC_NOT_CONFIGURED,
    toCustomerProductServiceability,
} from '../../../services/productServiceabilityService';
import { checkPincode } from '../../../services/shipping/shippingService';
import { BogoLine, bogoLabel, round2 } from '../../../services/bogoEngine';
import { evaluatePromotionsForLines } from '../../../services/promotionService';
import { computeCustomerDistanceFee } from '../../../services/riderPayService';

const evaluateQuickCommerceProduct = async (
    product: any,
    userLat: number | null,
    userLng: number | null
) => {
    const isPlatform = product.ownerType === 'PLATFORM' || resolveInventoryOwner(product.seller, product).isPlatform;
    if (isPlatform) {
        const settings = await AppSettings.findOne().select('platformQuickCommerceFulfillment').lean();
        return evaluatePlatformQuickCommerce(settings?.platformQuickCommerceFulfillment, userLat, userLng);
    }
    const seller = product.seller && typeof product.seller === 'object' && product.seller.location
        ? product.seller
        : await Seller.findById(product.seller).select('location latitude longitude serviceRadiusKm').lean();
    return evaluateSellerQuickCommerce(seller, userLat, userLng);
};

// Helper to calculate item price matching frontend logic
const calculateItemPrice = (product: any, variationSelector: any) => {
    let variation = null;
    let variationId = variationSelector;

    // Handle if variationSelector is an object
    if (variationSelector && typeof variationSelector === 'object' && variationSelector._id) {
        variationId = variationSelector._id;
    }

    if (variationId && product.variations?.length) {
        variation = product.variations.find((v: any) =>
            (v._id && v._id.toString() === variationId.toString()) ||
            (v.id && v.id === variationId)
        );
    }

    let finalPrice: number;

    // Priority: when a variation is selected, use its own discPrice or its own price (never fall back to variations[0]/product.discPrice)
    if (variation) {
        finalPrice = (variation.discPrice && variation.discPrice > 0)
            ? variation.discPrice
            : (variation.price || product.price || 0);
    } else {
        finalPrice = (product.discPrice && product.discPrice > 0)
            ? product.discPrice
            : (product.price || 0);
    }

    return finalPrice;
};

// Helper to calculate delivery fee for Quick Commerce
const calculateDeliveryStuff = async (total: number, items: any[], userLat: number | null, userLng: number | null, deliveryOption: string = 'Instant') => {
    let estimatedDeliveryFee = 0;
    let platformFee = 0;
    let freeDeliveryThreshold = 0;
    let minimumOrderValue = 0;

    try {
        const settings = await AppSettings.findOne();
        platformFee = settings?.platformFee ?? 2;
        freeDeliveryThreshold = settings?.freeDeliveryThreshold ?? 199;
        minimumOrderValue = settings?.minimumOrderValue ?? 0;

        // Global Free Delivery Threshold: waives ALL delivery charges (Standard and Instant distance-based)
        if (freeDeliveryThreshold > 0 && total >= freeDeliveryThreshold) {
            estimatedDeliveryFee = 0;
        } else if (deliveryOption === 'Instant' && settings?.deliveryConfig?.isDistanceBased) {
            // Admin "Distance Based" mode; "Fixed Price" mode uses deliveryCharges below.
            const config = settings.deliveryConfig;
            estimatedDeliveryFee = config.baseCharge || 0;

            if (userLat && userLng) {
                const sellerIds = new Set<string>();
                items.forEach((item: any) => {
                    if (item.product?.seller) {
                        sellerIds.add(item.product.seller.toString());
                    }
                });

                if (sellerIds.size > 0) {
                    const uniqueSellerIds = Array.from(sellerIds).map(id => new mongoose.Types.ObjectId(id));
                    const sellers = await Seller.find({ _id: { $in: uniqueSellerIds } }).select('location latitude longitude isPlatform');
                    // Platform (admin) products are dispatched from the platform warehouse (same rule as order placement).
                    const platformWarehouse: any = (settings as any)?.platformQuickCommerceFulfillment;

                    const sellerLocations: { lat: number; lng: number }[] = [];
                    sellers.forEach((seller: any) => {
                        if (seller.isPlatform && platformWarehouse?.latitude && platformWarehouse?.longitude) {
                            sellerLocations.push({ lat: Number(platformWarehouse.latitude), lng: Number(platformWarehouse.longitude) });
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
                        if (lat && lng) sellerLocations.push({ lat, lng });
                    });

                    if (sellerLocations.length > 0) {
                        const distances = await getRoadDistances(
                            sellerLocations,
                            { lat: userLat, lng: userLng },
                            config.googleMapsKey
                        );

                        if (distances.length > 0) {
                            const maxDistance = Math.max(...distances);
                            // Same formula as order placement (every started km is a full km)
                            estimatedDeliveryFee = computeCustomerDistanceFee(config, maxDistance);
                        }
                    }
                }
            }
        } else {
            // Same default as order placement (customerOrderController), so preview == charge.
            estimatedDeliveryFee = settings?.deliveryCharges ?? 0;
        }
    } catch (err) {
        console.error("Error calculating delivery stuff:", err);
    }
    return {
        estimatedDeliveryFee,
        platformFee,
        freeDeliveryThreshold,
        minimumOrderValue,
    };
};

/**
 * Build unified cart response with distinct Quick Commerce and Ecommerce groups
 */
const buildUnifiedCartResponse = async (
    cart: any,
    nearbySellerIds: mongoose.Types.ObjectId[],
    hasValidLocation: boolean,
    userLat: number | null,
    userLng: number | null,
    deliveryOption: string = 'Instant',
    customerId?: string | mongoose.Types.ObjectId,
    pincode?: string
) => {
    const qcItems: any[] = [];
    let cachedEcomServiceability: Awaited<ReturnType<typeof evaluateEcommerce>> | null = null;
    const getCachedEcomServiceability = async () => {
        if (!cachedEcomServiceability) {
            cachedEcomServiceability = await evaluateEcommerce(pincode, checkPincode);
        }
        return cachedEcomServiceability;
    };
    const ecomItems: any[] = [];
    const unavailableItems: any[] = [];

    const channelAvailability = await getCommerceChannels();

    let qcSubtotal = 0;
    let ecomSubtotal = 0;
    // Server-priced lines of the available items, for automatic Buy X Get Y offers
    const promotionLines: BogoLine[] = [];
    const refId = (v: any) => (v ? String(v._id ?? v) : undefined);
    const addPromotionLine = (item: any, product: any, price: number) => {
        promotionLines.push({
            lineId: String(item._id),
            productId: String(product._id),
            categoryId: refId(product.category),
            subcategoryId: refId(product.subcategory),
            sellerId: refId(product.seller),
            unitPrice: price,
            quantity: Number(item.quantity) || 0,
            isWholesale: Boolean(item.isWholesale),
        });
    };

    for (const item of (cart.items as any[] || [])) {
        const product = item.product;
        if (!product || product.status !== 'Active' || !product.publish) {
            continue;
        }

        const itemProductType = item.productType || product.productType || 'QUICK_COMMERCE';
        let price = calculateItemPrice(product, item.variation);

        // Authoritative Wholesale Pricing & 4-Gate Eligibility Revalidation
        if (item.isWholesale) {
            const seller = await Seller.findById(product.seller).select('wholesaleEnabled').lean();
            const category = await Category.findById(product.category).select('wholesaleEnabled').lean();
            const appSettings = await AppSettings.findOne().select('wholesaleSettings').lean();
            const globalWholesaleEnabled = appSettings?.wholesaleSettings?.wholesaleEnabled ?? false;

            const eligibility = checkWholesaleEligibility({
                globalWholesaleEnabled,
                sellerWholesaleEnabled: !!seller?.wholesaleEnabled,
                categoryWholesaleEnabled: !!category?.wholesaleEnabled,
                productWholesaleEnabled: !!product.wholesaleEnabled,
            });

            if (!eligibility.eligible) {
                // Wholesale capability was revoked after item was added to cart
                // DO NOT silently convert to retail pricing! Mark unavailable.
                unavailableItems.push({
                    ...(item.toObject ? item.toObject() : item),
                    unavailableReason: `Wholesale ineligible: ${eligibility.reason}`,
                });
                continue;
            }

            // Authoritative wholesale price from DB
            const dbWholesalePrice = Number(product.wholesalePrice);
            if (dbWholesalePrice && dbWholesalePrice > 0) {
                price = dbWholesalePrice;
            }
        }

        const itemTotal = price * item.quantity;

        const stockInfo = resolveAvailableStock(product, item.variationId || item.variation);
        const authoritativeMoq = item.isWholesale ? Math.max(1, Number(product.wholesaleMinimumQuantity) || 1) : undefined;
        const isStockBelowMoq = item.isWholesale ? stockInfo.availableStock < (authoritativeMoq || 1) : false;

        const itemWithStock = {
            ...(item.toObject ? item.toObject() : item),
            availableStock: stockInfo.availableStock,
            isOutOfStock: stockInfo.isSoldOut || stockInfo.availableStock <= 0,
            isInsufficientStock: (!stockInfo.isSoldOut && stockInfo.availableStock > 0 && item.quantity > stockInfo.availableStock) || isStockBelowMoq,
            isStockBelowMoq,
            wholesaleMinimumQuantity: authoritativeMoq,
            variantTitle: stockInfo.variantLabel,
            variationId: stockInfo.resolvedVariationId || item.variationId,
        };

        if (itemProductType === 'ECOMMERCE') {
            if (!channelAvailability.ecommerceEnabled) {
                unavailableItems.push({
                    ...itemWithStock,
                    unavailableReason: 'E-Commerce is currently unavailable. Please remove this item or try again later.',
                });
                continue;
            }
            const serviceability = await getCachedEcomServiceability();
            if (serviceability.isServiceable === false) {
                unavailableItems.push({
                    ...itemWithStock,
                    unavailableReason: 'Courier delivery is not available for this pincode.',
                    serviceability: toCustomerProductServiceability(serviceability),
                });
            } else {
                ecomItems.push({
                    ...itemWithStock,
                    serviceability: toCustomerProductServiceability(serviceability),
                });
                ecomSubtotal += itemTotal;
                addPromotionLine(item, product, price);
            }
        } else {
            if (!channelAvailability.quickCommerceEnabled) {
                unavailableItems.push({
                    ...itemWithStock,
                    unavailableReason: 'Quick Commerce is currently unavailable. Please remove this item or try again later.',
                });
                continue;
            }
            const serviceability = await evaluateQuickCommerceProduct(product, userLat, userLng);
            if (serviceability.isServiceable === false) {
                unavailableItems.push({
                    ...itemWithStock,
                    unavailableReason: 'This service is not available in your location yet.',
                    serviceability: toCustomerProductServiceability(serviceability),
                });
            } else if (!hasValidLocation || serviceability.isServiceable === true) {
                qcItems.push(itemWithStock);
                qcSubtotal += itemTotal;
                addPromotionLine(item, product, price);
            }
        }
    }

    const totalProductSubtotal = Number((qcSubtotal + ecomSubtotal).toFixed(2));

    // Update cart total in DB
    if (cart.total !== totalProductSubtotal) {
        cart.total = totalProductSubtotal;
        await cart.save();
    }

    const settings = await AppSettings.findOne();

    // Quick Commerce fees: only calculate if qcItems exist - authoritatively Instant Delivery
    const qcDeliveryOption = 'Instant';
    const freeDeliveryThreshold = settings?.freeDeliveryThreshold ?? 199;
    const isEligibleForFreeDelivery = freeDeliveryThreshold > 0 && totalProductSubtotal >= freeDeliveryThreshold;

    let qcDeliveryFee = 0;
    let platformFee = settings?.platformFee ?? 2;
    let minimumOrderValue = settings?.minimumOrderValue ?? 0;

    if (qcItems.length > 0) {
        const qcFees = await calculateDeliveryStuff(totalProductSubtotal, qcItems, userLat, userLng, qcDeliveryOption);
        qcDeliveryFee = qcFees.estimatedDeliveryFee;
        platformFee = qcFees.platformFee;
        minimumOrderValue = qcFees.minimumOrderValue;
    }

    // Courier shipping and small cart fee: same rules as order placement (cartChargesService).
    const courier = evaluateCourierShipping(settings, {
        ecomSubtotal: ecomItems.length > 0 ? ecomSubtotal : 0,
        cartSubtotal: totalProductSubtotal,
    });
    // COD availability & charge per channel (Quick Commerce + E-Commerce).
    const codAvailability = evaluateCodAvailability(settings, {
        hasQc: qcItems.length > 0,
        hasEcom: ecomItems.length > 0,
    });
    const codChargeEval = evaluateChannelCodCharges(settings, {
        isCod: codAvailability.allowed,
        qcValue: qcItems.length > 0 ? qcSubtotal : 0,
        courierValue: ecomItems.length > 0 ? ecomSubtotal : 0,
    });
    let ecomShippingFee = ecomItems.length > 0 ? courier.fee : 0;
    const smallCart = evaluateSmallCart(settings, {
        qcSubtotal: qcItems.length > 0 ? qcSubtotal : 0,
        cartSubtotal: totalProductSubtotal,
    });
    // In fee mode nothing is blocked, so the app must not enforce a minimum.
    if (smallCart.feeModeEnabled) minimumOrderValue = 0;

    const combinedDeliveryFee = qcDeliveryFee + ecomShippingFee;
    const normalQcDeliveryFee = qcDeliveryFee;
    const normalEcomShippingFee = ecomShippingFee;
    const normalCombinedDeliveryFee = combinedDeliveryFee;

    const resolvedCustomerId = customerId || cart.customer;
    const promoResult = await evaluateFirstOrderFreeShipping({
        customerId: resolvedCustomerId,
        settings,
        normalShippingFee: normalCombinedDeliveryFee,
    });

    if (promoResult.applied) {
        qcDeliveryFee = 0;
        ecomShippingFee = 0;
    }

    const finalCombinedDeliveryFee = promoResult.finalShippingAmount;

    // Automatic Buy X Get Y offers (same engine and rules as order placement).
    // Thresholds above stay on the full product subtotal, exactly as order placement does.
    let promotions: any = { totalDiscount: 0, platformFundedDiscount: 0, sellerFundedDiscount: 0, applied: [], nudges: [] };
    try {
        const { result } = await evaluatePromotionsForLines(promotionLines, resolvedCustomerId ? String(resolvedCustomerId) : null);
        const lineById = result.lines;
        for (const list of [qcItems, ecomItems]) {
            for (const it of list) {
                const lr = lineById[String(it._id)];
                it.promotion = lr && (lr.promoDiscount > 0 || lr.freeQuantity > 0 || (lr.freeWeightGrams || 0) > 0)
                    ? { freeQuantity: lr.freeQuantity, freeWeightGrams: lr.freeWeightGrams || 0, promoDiscount: round2(lr.promoDiscount), promotionIds: lr.promotionIds }
                    : null;
            }
        }
        promotions = {
            totalDiscount: round2(result.totalDiscount),
            platformFundedDiscount: round2(result.platformFundedDiscount),
            sellerFundedDiscount: round2(result.sellerFundedDiscount),
            applied: result.applications.map((a) => ({
                promotionId: a.promotionId,
                title: a.title,
                label: bogoLabel(a.buyQuantity, a.getQuantity, a.freeDiscountPercent, a.freeWeightGrams),
                cycles: a.cycles,
                freeUnits: a.freeUnits.reduce((s, u) => s + u.quantity, 0),
                freeWeightGrams: a.freeWeightGrams || 0,
                discount: round2(a.discount),
                freeItems: a.freeUnits.map((u) => ({ lineId: u.lineId, productId: u.productId, quantity: u.quantity, discount: round2(u.discount) })),
            })),
            nudges: result.nudges,
        };
    } catch (promoErr) {
        // Offers are a bonus: a failure here must never break the cart. Checkout re-evaluates.
        console.error('[BOGO] Cart promotion evaluation failed:', promoErr);
    }

    const groups = {
        quickCommerce: {
            fulfillmentType: 'LOCAL_DELIVERY',
            title: '⚡ QUICK DELIVERY',
            estimatedDeliveryTime: settings?.estimatedDeliveryTime || '10–15 mins',
            items: qcItems,
            subtotal: Number(qcSubtotal.toFixed(2)),
            deliveryFee: qcDeliveryFee,
            allowedDeliveryOptions: [
                {
                    id: 'Instant',
                    label: 'Instant Delivery',
                    estimatedTime: settings?.estimatedDeliveryTime ? `Expected in ${settings.estimatedDeliveryTime}` : 'Expected in 10–15 mins',
                },
            ],
            selectedDeliveryOption: 'Instant',
        },
        ecommerce: {
            fulfillmentType: 'COURIER_SHIPPING',
            title: '📦 STANDARD SHIPPING',
            estimatedDeliveryTime: '3–7 days',
            items: ecomItems,
            subtotal: Number(ecomSubtotal.toFixed(2)),
            shippingFee: ecomShippingFee,
            allowedDeliveryOptions: [
                {
                    id: 'Courier',
                    label: 'Courier Delivery',
                    estimatedTime: 'Expected in 3–7 days',
                },
            ],
            selectedDeliveryOption: 'Courier',
        },
    };

    return {
        ...cart.toObject(),
        items: [...qcItems, ...ecomItems], // All available active items
        unavailableItems,
        groups,
        total: totalProductSubtotal,
        // Buy X Get Y: discount on free units (subtract from total for the payable product amount)
        promotionDiscount: promotions.totalDiscount,
        promotions,
        estimatedDeliveryFee: finalCombinedDeliveryFee,
        normalEstimatedDeliveryFee: normalCombinedDeliveryFee,
        firstOrderFreeShippingEligible: promoResult.isEligible,
        firstOrderFreeShippingApplied: promoResult.applied,
        shippingDiscount: promoResult.shippingDiscount,
        qcDeliveryFee,
        ecomShippingFee,
        platformFee,
        freeDeliveryThreshold,
        minimumOrderValue,
        smallCartFee: smallCart.fee,
        smallCartThreshold: smallCart.feeModeEnabled ? smallCart.threshold : 0,
        amountToAvoidSmallCartFee: smallCart.fee > 0 ? smallCart.amountToAvoid : 0,
        configuredSmallCartFee: smallCart.feeModeEnabled ? Number(settings?.smallCartFee) || 0 : 0,
        ecomFreeShippingThreshold: courier.freeThreshold,
        amountToFreeCourierShipping: ecomShippingFee > 0 ? courier.amountToFree : 0,
        // COD availability and channel-specific COD charges (added ONLY when COD is selected).
        codAllowed: codAvailability.allowed,
        qcCodAllowed: codAvailability.qcAllowed,
        ecomCodAllowed: codAvailability.ecomAllowed,
        codDisabledReason: codAvailability.reason,
        codCharge: codChargeEval.charge,
        qcCodCharge: codChargeEval.qcCharge,
        ecomCodCharge: codChargeEval.ecomCharge,
        codChargeType: codChargeEval.ecomCharge > 0 && codChargeEval.qcCharge === 0
            ? codChargeEval.ecomConfig.type
            : codChargeEval.qcCharge > 0 && codChargeEval.ecomCharge === 0
                ? codChargeEval.qcConfig.type
                : undefined,
        codChargeRate: codChargeEval.ecomCharge > 0 && codChargeEval.qcCharge === 0 && codChargeEval.ecomConfig.type === 'PERCENTAGE'
            ? codChargeEval.ecomConfig.value
            : codChargeEval.qcCharge > 0 && codChargeEval.ecomCharge === 0 && codChargeEval.qcConfig.type === 'PERCENTAGE'
                ? codChargeEval.qcConfig.value
                : undefined,
    };
};

// Get current user's cart
export const getCart = async (req: Request, res: Response) => {
    try {
        const userId = req.user?.userId;
        const { latitude, longitude, pincode } = req.query;

        // Parse location
        const userLat = latitude ? parseFloat(latitude as string) : null;
        const userLng = longitude ? parseFloat(longitude as string) : null;

        let nearbySellerIds: mongoose.Types.ObjectId[] = [];
        const hasValidLocation = userLat !== null && userLng !== null && !isNaN(userLat) && !isNaN(userLng);

        if (hasValidLocation) {
            nearbySellerIds = await findSellersWithinRange(userLat, userLng);
        }

        let cart = await Cart.findOne({ customer: userId }).populate({
            path: 'items',
            populate: {
                path: 'product',
                select: 'productName price mainImage stock pack mrp category seller ownerType status publish discPrice variations productType packageDetails wholesaleEnabled wholesalePrice wholesaleMinimumQuantity foodType'
            }
        });

        if (!cart) {
            cart = await Cart.create({ customer: userId, items: [], total: 0 });
            return res.status(200).json({
                success: true,
                data: {
                    ...cart.toObject(),
                    groups: {
                        quickCommerce: {
                            fulfillmentType: 'LOCAL_DELIVERY',
                            title: '⚡ QUICK DELIVERY',
                            estimatedDeliveryTime: '10–15 mins',
                            items: [],
                            subtotal: 0,
                            deliveryFee: 0,
                            allowedDeliveryOptions: [
                                { id: 'Instant', label: 'Instant Delivery', estimatedTime: 'Expected in 10–15 mins' },
                            ],
                            selectedDeliveryOption: 'Instant',
                        },
                        ecommerce: {
                            fulfillmentType: 'COURIER_SHIPPING',
                            title: '📦 STANDARD SHIPPING',
                            estimatedDeliveryTime: '3–7 days',
                            items: [],
                            subtotal: 0,
                            shippingFee: 0,
                            allowedDeliveryOptions: [
                                { id: 'Courier', label: 'Courier Delivery', estimatedTime: 'Expected in 3–7 days' },
                            ],
                            selectedDeliveryOption: 'Courier',
                        },
                    },
                },
            });
        }

        const deliveryOption = (req.query.deliveryOption as string) || 'Instant';
        const responseData = await buildUnifiedCartResponse(
            cart,
            nearbySellerIds,
            hasValidLocation,
            userLat,
            userLng,
            deliveryOption,
            userId,
            typeof pincode === 'string' ? pincode : undefined
        );

        return res.status(200).json({
            success: true,
            data: responseData,
        });
    } catch (error: any) {
        return res.status(500).json({
            success: false,
            message: 'Error fetching cart',
            error: error.message
        });
    }
};

// Add item to cart
export const addToCart = async (req: Request, res: Response) => {
    try {
        const userId = req.user?.userId;
        const { productId, quantity = 1, variation, variationId, isWholesale: clientRequestsWholesale = false } = req.body;
        const targetVariation = variation || variationId;
        const { latitude, longitude, pincode } = req.query;

        if (!productId) {
            return res.status(400).json({ success: false, message: 'Product ID is required' });
        }

        // Verify product exists — also populate seller and category for wholesale gate
        const product = await Product.findOne({ _id: productId, status: 'Active', publish: true })
            .populate('seller')
            .populate('category');
        if (!product) {
            return res.status(404).json({ success: false, message: 'Product not found or unavailable' });
        }

        const channelAvailability = await getCommerceChannels();
        const prodType = product.productType || 'QUICK_COMMERCE';
        if (prodType === 'QUICK_COMMERCE' && !channelAvailability.quickCommerceEnabled) {
            return res.status(400).json({
                success: false,
                message: 'Quick Commerce is currently unavailable.',
            });
        }
        if (prodType === 'ECOMMERCE' && !channelAvailability.ecommerceEnabled) {
            return res.status(400).json({
                success: false,
                message: 'E-Commerce is currently unavailable.',
            });
        }

        // ── WHOLESALE ELIGIBILITY GATE ─────────────────────────────────────────
        // Server enforces all 4 layers: Global → Seller → Category → Product
        // Client can signal intent with isWholesale=true but server validates it.
        let serverIsWholesale = false;
        let serverWholesalePrice: number | undefined = undefined;
        let serverWholesaleMOQ: number | undefined = undefined;

        if (clientRequestsWholesale) {
            const settings = await AppSettings.findOne().select('wholesaleSettings').lean();
            const globalEnabled = settings?.wholesaleSettings?.wholesaleEnabled ?? false;
            const seller = product.seller as any;
            const category = product.category as any;

            const eligibility = checkWholesaleEligibility({
                globalWholesaleEnabled: globalEnabled,
                sellerWholesaleEnabled: seller?.wholesaleEnabled ?? false,
                categoryWholesaleEnabled: category?.wholesaleEnabled ?? false,
                productWholesaleEnabled: (product as any).wholesaleEnabled ?? false,
            });

            if (!eligibility.eligible) {
                return res.status(400).json({
                    success: false,
                    message: `Wholesale not available: ${eligibility.reason}`,
                });
            }

            // Validate wholesale price server-side
            const wp = (product as any).wholesalePrice;
            const rp = (product as any).price || 0;
            if (!wp || wp <= 0) {
                return res.status(400).json({
                    success: false,
                    message: 'This product does not have a wholesale price configured',
                });
            }
            const priceCheck = validateWholesalePrice(wp, rp);
            if (!priceCheck.valid) {
                return res.status(400).json({ success: false, message: priceCheck.error });
            }

            serverIsWholesale = true;
            serverWholesalePrice = wp;
            serverWholesaleMOQ = (product as any).wholesaleMinimumQuantity ?? 1;
        }
        // ──────────────────────────────────────────────────────────────────────

        const isEcommerceProduct = product.productType === 'ECOMMERCE';
        const seller = product.seller as any;

        // A shop switched Offline takes no new items: Quick Commerce or Ecommerce.
        if (isSellerShopClosed(seller, product)) {
            return res.status(400).json({
                success: false,
                errorCode: 'SHOP_CLOSED',
                message: shopClosedMessage(seller),
            });
        }
        // Quick Commerce is always checked against its owner-specific authoritative origin.
        let nearbySellerIds: mongoose.Types.ObjectId[] = [];
        let hasValidLocation = false;
        const userLat = latitude ? parseFloat(latitude as string) : null;
        const userLng = longitude ? parseFloat(longitude as string) : null;

        if (isEcommerceProduct && typeof pincode === 'string' && pincode.trim()) {
            const ecommerceServiceability = await evaluateEcommerce(pincode, checkPincode);
            if (ecommerceServiceability.isServiceable === false) {
                return res.status(403).json({
                    success: false,
                    message: 'Courier delivery is not available for this pincode.',
                    data: { serviceability: toCustomerProductServiceability(ecommerceServiceability) },
                });
            }
        }

        if (!isEcommerceProduct) {
            const hasQuickCommerceLocation = userLat !== null && userLng !== null && !isNaN(userLat) && !isNaN(userLng);

            // Temporarily allow Quick Commerce items into the cart before the
            // customer selects an address. Checkout and order creation still
            // require coordinates and perform authoritative serviceability checks.
            // if (!hasQuickCommerceLocation) {
            //     return res.status(400).json({
            //         success: false,
            //         message: 'Location is required to add Quick Commerce items to cart'
            //     });
            // }

            // If coordinates are already available, preserve the existing
            // cart-stage serviceability rejection for a known unserviceable area.
            if (hasQuickCommerceLocation) {
                const serviceability = await evaluateQuickCommerceProduct(product, userLat, userLng);
                if (serviceability.isServiceable === false) {
                    if (serviceability.code === PLATFORM_QC_NOT_CONFIGURED) {
                        console.warn(PLATFORM_QC_NOT_CONFIGURED, {
                            productId: product._id.toString(),
                            endpoint: 'customer-cart-add',
                        });
                    }
                    return res.status(serviceability.code === PLATFORM_QC_NOT_CONFIGURED ? 503 : 403).json({
                        success: false,
                        message: 'This service is not available in your location yet.',
                        data: { serviceability: toCustomerProductServiceability(serviceability) },
                    });
                }
                nearbySellerIds = await findSellersWithinRange(userLat, userLng);
                hasValidLocation = true;
            }
        } else if (userLat !== null && userLng !== null && !isNaN(userLat) && !isNaN(userLng)) {
            nearbySellerIds = await findSellersWithinRange(userLat, userLng);
            hasValidLocation = true;
        }

        // Get or create cart
        let cart = await Cart.findOne({ customer: userId });
        if (!cart) {
            cart = await Cart.create({ customer: userId, items: [], total: 0 });
        }

        let sanitizedQuantity = parseInt(quantity as any, 10);
        if (isNaN(sanitizedQuantity) || sanitizedQuantity < 1) {
            sanitizedQuantity = 1;
        }

        const stockInfo = resolveAvailableStock(product, targetVariation);
        const resolvedVarLabel = stockInfo.variantLabel || 'selected variant';

        if (stockInfo.variantNotFound) {
            return res.status(400).json({
                success: false,
                errorCode: 'OUT_OF_STOCK',
                message: `Sorry, the selected variation for ${product.productName} is unavailable.`,
                stockConflict: {
                    productId: product._id.toString(),
                    productName: product.productName,
                    variationId: stockInfo.resolvedVariationId,
                    variantTitle: resolvedVarLabel,
                    requestedQuantity: sanitizedQuantity,
                    availableStock: 0,
                    isSoldOut: true,
                    variantNotFound: true,
                },
            });
        }

        if (stockInfo.isSoldOut || stockInfo.availableStock <= 0) {
            return res.status(400).json({
                success: false,
                errorCode: 'OUT_OF_STOCK',
                message: `Sorry, ${product.productName} (${resolvedVarLabel}) is currently out of stock.`,
                stockConflict: {
                    productId: product._id.toString(),
                    productName: product.productName,
                    variationId: stockInfo.resolvedVariationId,
                    variantTitle: resolvedVarLabel,
                    requestedQuantity: sanitizedQuantity,
                    availableStock: 0,
                    isSoldOut: true,
                },
            });
        }

        // Wholesale MOQ check vs available stock
        if (serverIsWholesale && serverWholesaleMOQ && stockInfo.availableStock < serverWholesaleMOQ) {
            return res.status(400).json({
                success: false,
                errorCode: 'INSUFFICIENT_STOCK',
                message: `Wholesale minimum order quantity is ${serverWholesaleMOQ} units, but only ${stockInfo.availableStock} units are available in stock.`,
                data: { minimumQuantity: serverWholesaleMOQ, requested: sanitizedQuantity, availableStock: stockInfo.availableStock },
                stockConflict: {
                    productId: product._id.toString(),
                    productName: product.productName,
                    variationId: stockInfo.resolvedVariationId,
                    variantTitle: resolvedVarLabel,
                    requestedQuantity: sanitizedQuantity,
                    availableStock: stockInfo.availableStock,
                    isSoldOut: false,
                    isBelowMoq: true,
                    wholesaleMoq: serverWholesaleMOQ,
                },
            });
        }

        // ── MOQ ENFORCEMENT ───────────────────────────────────────────────────
        // If wholesale, re-read server MOQ and enforce. Never trust client quantity alone.
        if (serverIsWholesale && serverWholesaleMOQ && sanitizedQuantity < serverWholesaleMOQ) {
            return res.status(400).json({
                success: false,
                errorCode: 'INSUFFICIENT_STOCK',
                message: `Minimum order quantity for wholesale is ${serverWholesaleMOQ} units. You requested ${sanitizedQuantity}.`,
                data: { minimumQuantity: serverWholesaleMOQ, requested: sanitizedQuantity },
                stockConflict: {
                    productId: product._id.toString(),
                    productName: product.productName,
                    variationId: stockInfo.resolvedVariationId,
                    variantTitle: resolvedVarLabel,
                    requestedQuantity: sanitizedQuantity,
                    availableStock: stockInfo.availableStock,
                    isSoldOut: false,
                    isBelowMoq: false,
                    wholesaleMoq: serverWholesaleMOQ,
                },
            });
        }
        // ──────────────────────────────────────────────────────────────────────

        // Check if item already exists in cart (matching exact variationId or variation string)
        const variationMatchConditions: any[] = [
            { variation: targetVariation || null }
        ];
        if (stockInfo.resolvedVariationId) {
            variationMatchConditions.push(
                { variation: stockInfo.resolvedVariationId },
                { variationId: new mongoose.Types.ObjectId(stockInfo.resolvedVariationId) }
            );
        }
        if (stockInfo.variantLabel) {
            variationMatchConditions.push({ variation: stockInfo.variantLabel });
        }

        let cartItem = await CartItem.findOne({
            cart: cart._id,
            product: productId,
            isWholesale: serverIsWholesale ? true : { $ne: true },
            $or: variationMatchConditions,
        });

        const maxStock = stockInfo.availableStock;
        const maxAllowedQty = (!serverIsWholesale && (product as any).totalAllowedQuantity && (product as any).totalAllowedQuantity > 0)
            ? Math.min(maxStock, (product as any).totalAllowedQuantity)
            : maxStock;

        if (cartItem) {
            const newQty = cartItem.quantity + sanitizedQuantity;
            if (newQty > maxStock) {
                return res.status(400).json({
                    success: false,
                    errorCode: 'INSUFFICIENT_STOCK',
                    message: `Sorry, ${product.productName} (${resolvedVarLabel}) has only ${maxStock} units available. You already have ${cartItem.quantity} in your cart.`,
                    stockConflict: {
                        cartItemId: cartItem._id.toString(),
                        productId: product._id.toString(),
                        productName: product.productName,
                        variationId: stockInfo.resolvedVariationId,
                        variantTitle: resolvedVarLabel,
                        requestedQuantity: newQty,
                        availableStock: maxStock,
                        isSoldOut: false,
                    },
                });
            }
            // Re-enforce MOQ on updates too
            if (serverIsWholesale && serverWholesaleMOQ && newQty < serverWholesaleMOQ) {
                return res.status(400).json({
                    success: false,
                    message: `Wholesale minimum order quantity is ${serverWholesaleMOQ} units.`,
                    data: { minimumQuantity: serverWholesaleMOQ },
                });
            }
            cartItem.quantity = Math.min(maxAllowedQty, newQty);
            if (serverIsWholesale) {
                (cartItem as any).isWholesale = true;
                (cartItem as any).wholesalePrice = serverWholesalePrice;
                (cartItem as any).wholesaleMinimumQuantity = serverWholesaleMOQ;
            }
            if (stockInfo.resolvedVariationId && !cartItem.variationId) {
                cartItem.variationId = new mongoose.Types.ObjectId(stockInfo.resolvedVariationId);
            }
            await cartItem.save();
        } else {
            if (sanitizedQuantity > maxStock) {
                return res.status(400).json({
                    success: false,
                    errorCode: 'INSUFFICIENT_STOCK',
                    message: `Sorry, only ${maxStock} units of ${product.productName} (${resolvedVarLabel}) are available.`,
                    stockConflict: {
                        productId: product._id.toString(),
                        productName: product.productName,
                        variationId: stockInfo.resolvedVariationId,
                        variantTitle: resolvedVarLabel,
                        requestedQuantity: sanitizedQuantity,
                        availableStock: maxStock,
                        isSoldOut: false,
                    },
                });
            }
            cartItem = await CartItem.create({
                cart: cart._id,
                product: productId,
                quantity: Math.min(maxAllowedQty, sanitizedQuantity),
                variation: stockInfo.resolvedVariationId || targetVariation || null,
                variationId: stockInfo.resolvedVariationId ? new mongoose.Types.ObjectId(stockInfo.resolvedVariationId) : undefined,
                productType: product.productType || 'QUICK_COMMERCE',
                isWholesale: serverIsWholesale,
                wholesalePrice: serverWholesalePrice,
                wholesaleMinimumQuantity: serverWholesaleMOQ,
            });
            cart.items.push(cartItem._id as any);
            await cart.save();
        }

        // Reload updated cart with full population
        const updatedCart = await Cart.findById(cart._id).populate({
            path: 'items',
            populate: {
                path: 'product',
                select: 'productName price mainImage stock pack mrp category seller ownerType status publish discPrice variations productType packageDetails wholesaleEnabled wholesalePrice wholesaleMinimumQuantity foodType'
            }
        });

        const deliveryOption = (req.body.deliveryOption as string) || (req.query.deliveryOption as string) || 'Instant';
        const responseData = await buildUnifiedCartResponse(
            updatedCart,
            nearbySellerIds,
            hasValidLocation,
            userLat,
            userLng,
            deliveryOption,
            userId,
            typeof pincode === 'string' ? pincode : undefined
        );

        return res.status(200).json({
            success: true,
            message: 'Item added to cart',
            data: responseData,
        });
    } catch (error: any) {
        return res.status(500).json({
            success: false,
            message: 'Error adding to cart',
            error: error.message
        });
    }
};

// Update item quantity
export const updateCartItem = async (req: Request, res: Response) => {
    try {
        const userId = req.user?.userId;
        const { itemId } = req.params;
        const { quantity } = req.body;
        const { latitude, longitude, pincode } = req.query;

        if (quantity < 1) {
            return res.status(400).json({ success: false, message: 'Quantity must be at least 1' });
        }

        const cart = await Cart.findOne({ customer: userId });
        if (!cart) {
            return res.status(404).json({ success: false, message: 'Cart not found' });
        }

        const cartItem = await CartItem.findOne({ _id: itemId, cart: cart._id }).populate('product');
        if (!cartItem) {
            return res.status(404).json({ success: false, message: 'Item not found in cart' });
        }

        const product = cartItem.product as any;
        const isEcommerceProduct = cartItem.productType === 'ECOMMERCE' || product?.productType === 'ECOMMERCE';

        if (product?.seller) {
            const itemSeller = await Seller.findById(product.seller)
                .select('isShopOpen isPlatform category email sellerName storeName')
                .lean();
            if (isSellerShopClosed(itemSeller, product)) {
                return res.status(400).json({
                    success: false,
                    errorCode: 'SHOP_CLOSED',
                    message: `${shopClosedMessage(itemSeller)} Please remove this item to continue.`,
                });
            }
        }

        const channelAvailability = await getCommerceChannels();
        if (isEcommerceProduct && !channelAvailability.ecommerceEnabled) {
            return res.status(400).json({
                success: false,
                message: 'E-Commerce is currently unavailable. Please remove this item or try again later.',
            });
        }
        if (!isEcommerceProduct && !channelAvailability.quickCommerceEnabled) {
            return res.status(400).json({
                success: false,
                message: 'Quick Commerce is currently unavailable. Please remove this item or try again later.',
            });
        }

        // Parse location
        const userLat = latitude ? parseFloat(latitude as string) : null;
        const userLng = longitude ? parseFloat(longitude as string) : null;
        let nearbySellerIds: mongoose.Types.ObjectId[] = [];
        const hasValidLocation = userLat !== null && userLng !== null && !isNaN(userLat) && !isNaN(userLng);

        if (hasValidLocation) {
            nearbySellerIds = await findSellersWithinRange(userLat, userLng);
        }

        if (isEcommerceProduct && typeof pincode === 'string' && pincode.trim()) {
            const ecommerceServiceability = await evaluateEcommerce(pincode, checkPincode);
            if (ecommerceServiceability.isServiceable === false) {
                return res.status(403).json({
                    success: false,
                    message: 'Courier delivery is not available for this pincode.',
                    data: { serviceability: toCustomerProductServiceability(ecommerceServiceability) },
                });
            }
        }

        if (!isEcommerceProduct && hasValidLocation) {
            const serviceability = await evaluateQuickCommerceProduct(product, userLat, userLng);
            if (serviceability.isServiceable === false) {
                if (serviceability.code === PLATFORM_QC_NOT_CONFIGURED) {
                    console.warn(PLATFORM_QC_NOT_CONFIGURED, {
                        productId: product._id.toString(),
                        endpoint: 'customer-cart-update',
                    });
                }
                return res.status(serviceability.code === PLATFORM_QC_NOT_CONFIGURED ? 503 : 403).json({
                    success: false,
                    message: 'This service is not available in your location yet.',
                    data: { serviceability: toCustomerProductServiceability(serviceability) },
                });
            }
        }

        let parsedQuantity = parseInt(quantity as any, 10);
        if (isNaN(parsedQuantity) || parsedQuantity < 1) {
            return res.status(400).json({ success: false, message: 'Quantity must be at least 1' });
        }

        const stockInfo = resolveAvailableStock(product, cartItem.variationId || cartItem.variation);
        const resolvedVarLabel = stockInfo.variantLabel || 'selected variant';

        if (stockInfo.variantNotFound) {
            return res.status(400).json({
                success: false,
                errorCode: 'OUT_OF_STOCK',
                message: `Sorry, the selected variation for ${product.productName} is unavailable.`,
                stockConflict: {
                    cartItemId: cartItem._id.toString(),
                    productId: product._id.toString(),
                    productName: product.productName,
                    variationId: stockInfo.resolvedVariationId,
                    variantTitle: resolvedVarLabel,
                    requestedQuantity: parsedQuantity,
                    availableStock: 0,
                    isSoldOut: true,
                    variantNotFound: true,
                },
            });
        }

        // Enforce Wholesale MOQ on update (No silent adjustments)
        if (cartItem.isWholesale) {
            const authoritativeMoq = Math.max(1, Number(product?.wholesaleMinimumQuantity) || Number((cartItem as any).wholesaleMinimumQuantity) || 1);
            if (stockInfo.availableStock < authoritativeMoq) {
                return res.status(400).json({
                    success: false,
                    errorCode: 'INSUFFICIENT_STOCK',
                    message: `Wholesale minimum order quantity is ${authoritativeMoq} units, but only ${stockInfo.availableStock} units are available in stock.`,
                    data: { minimumQuantity: authoritativeMoq, requested: parsedQuantity, availableStock: stockInfo.availableStock },
                    stockConflict: {
                        cartItemId: cartItem._id.toString(),
                        productId: product._id.toString(),
                        productName: product.productName,
                        variationId: stockInfo.resolvedVariationId,
                        variantTitle: resolvedVarLabel,
                        requestedQuantity: parsedQuantity,
                        availableStock: stockInfo.availableStock,
                        isSoldOut: false,
                        isBelowMoq: true,
                        wholesaleMoq: authoritativeMoq,
                    },
                });
            }
            if (parsedQuantity < authoritativeMoq) {
                return res.status(400).json({
                    success: false,
                    errorCode: 'INSUFFICIENT_STOCK',
                    message: `Minimum order quantity for wholesale is ${authoritativeMoq} units. You requested ${parsedQuantity}.`,
                    data: { minimumQuantity: authoritativeMoq, requested: parsedQuantity },
                    stockConflict: {
                        cartItemId: cartItem._id.toString(),
                        productId: product._id.toString(),
                        productName: product.productName,
                        variationId: stockInfo.resolvedVariationId,
                        variantTitle: resolvedVarLabel,
                        requestedQuantity: parsedQuantity,
                        availableStock: stockInfo.availableStock,
                        isSoldOut: false,
                        isBelowMoq: false,
                        wholesaleMoq: authoritativeMoq,
                    },
                });
            }
        }

        if (stockInfo.isSoldOut || stockInfo.availableStock <= 0) {
            return res.status(400).json({
                success: false,
                errorCode: 'OUT_OF_STOCK',
                message: `Sorry, ${product.productName} (${resolvedVarLabel}) is currently out of stock.`,
                stockConflict: {
                    cartItemId: cartItem._id.toString(),
                    productId: product._id.toString(),
                    productName: product.productName,
                    variationId: stockInfo.resolvedVariationId,
                    variantTitle: resolvedVarLabel,
                    requestedQuantity: parsedQuantity,
                    availableStock: 0,
                    isSoldOut: true,
                },
            });
        }

        if (parsedQuantity > stockInfo.availableStock) {
            return res.status(400).json({
                success: false,
                errorCode: 'INSUFFICIENT_STOCK',
                message: `Sorry, only ${stockInfo.availableStock} units of ${product.productName} (${resolvedVarLabel}) are available.`,
                stockConflict: {
                    cartItemId: cartItem._id.toString(),
                    productId: product._id.toString(),
                    productName: product.productName,
                    variationId: stockInfo.resolvedVariationId,
                    variantTitle: resolvedVarLabel,
                    requestedQuantity: parsedQuantity,
                    availableStock: stockInfo.availableStock,
                    isSoldOut: false,
                    isBelowMoq: false,
                    wholesaleMoq: cartItem.isWholesale ? Math.max(1, Number(product?.wholesaleMinimumQuantity) || 1) : undefined,
                },
            });
        }

        const maxStock = stockInfo.availableStock;
        const maxAllowedQty = (!cartItem.isWholesale && product?.totalAllowedQuantity && product.totalAllowedQuantity > 0)
            ? Math.min(maxStock, product.totalAllowedQuantity)
            : maxStock;

        cartItem.quantity = Math.min(maxAllowedQty, parsedQuantity);
        if (stockInfo.resolvedVariationId && !cartItem.variationId) {
            cartItem.variationId = new mongoose.Types.ObjectId(stockInfo.resolvedVariationId);
        }
        await cartItem.save();

        const updatedCart = await Cart.findById(cart._id).populate({
            path: 'items',
            populate: {
                path: 'product',
                select: 'productName price mainImage stock pack mrp category seller ownerType status publish discPrice variations productType packageDetails wholesaleEnabled wholesalePrice wholesaleMinimumQuantity foodType'
            }
        });

        const deliveryOption = (req.body.deliveryOption as string) || (req.query.deliveryOption as string) || 'Instant';
        const responseData = await buildUnifiedCartResponse(
            updatedCart,
            nearbySellerIds,
            hasValidLocation,
            userLat,
            userLng,
            deliveryOption,
            userId,
            typeof pincode === 'string' ? pincode : undefined
        );

        return res.status(200).json({
            success: true,
            message: 'Cart updated',
            data: responseData,
        });
    } catch (error: any) {
        return res.status(500).json({
            success: false,
            message: 'Error updating cart item',
            error: error.message
        });
    }
};

// Remove item from cart
export const removeFromCart = async (req: Request, res: Response) => {
    try {
        const userId = req.user?.userId;
        const { itemId } = req.params;
        const { latitude, longitude, pincode } = req.query;

        const cart = await Cart.findOne({ customer: userId });
        if (!cart) {
            return res.status(404).json({ success: false, message: 'Cart not found' });
        }

        await CartItem.findOneAndDelete({ _id: itemId, cart: cart._id });
        cart.items = cart.items.filter(id => id.toString() !== itemId);
        await cart.save();

        const userLat = latitude ? parseFloat(latitude as string) : null;
        const userLng = longitude ? parseFloat(longitude as string) : null;
        let nearbySellerIds: mongoose.Types.ObjectId[] = [];
        const hasValidLocation = userLat !== null && userLng !== null && !isNaN(userLat) && !isNaN(userLng);

        if (hasValidLocation) {
            nearbySellerIds = await findSellersWithinRange(userLat, userLng);
        }

        const updatedCart = await Cart.findById(cart._id).populate({
            path: 'items',
            populate: {
                path: 'product',
                select: 'productName price mainImage stock pack mrp category seller ownerType status publish discPrice variations productType packageDetails wholesaleEnabled wholesalePrice wholesaleMinimumQuantity foodType'
            }
        });

        const deliveryOption = (req.query.deliveryOption as string) || 'Instant';
        const responseData = await buildUnifiedCartResponse(
            updatedCart,
            nearbySellerIds,
            hasValidLocation,
            userLat,
            userLng,
            deliveryOption,
            userId,
            typeof pincode === 'string' ? pincode : undefined
        );

        return res.status(200).json({
            success: true,
            message: 'Item removed from cart',
            data: responseData,
        });
    } catch (error: any) {
        return res.status(500).json({
            success: false,
            message: 'Error removing from cart',
            error: error.message
        });
    }
};

// Clear cart
export const clearCart = async (req: Request, res: Response) => {
    try {
        const userId = req.user?.userId;
        const cart = await Cart.findOne({ customer: userId });

        if (cart) {
            await CartItem.deleteMany({ cart: cart._id });
            cart.items = [];
            cart.total = 0;
            await cart.save();
        }

        return res.status(200).json({
            success: true,
            message: 'Cart cleared',
            data: {
                items: [],
                total: 0,
                groups: {
                    quickCommerce: {
                        fulfillmentType: 'LOCAL_DELIVERY',
                        title: '⚡ QUICK DELIVERY',
                        estimatedDeliveryTime: '10–30 min',
                        items: [],
                        subtotal: 0,
                        deliveryFee: 0,
                    },
                    ecommerce: {
                        fulfillmentType: 'COURIER_SHIPPING',
                        title: '📦 STANDARD SHIPPING',
                        estimatedDeliveryTime: '3–7 days',
                        items: [],
                        subtotal: 0,
                        shippingFee: 0,
                    },
                },
            }
        });
    } catch (error: any) {
        return res.status(500).json({
            success: false,
            message: 'Error clearing cart',
            error: error.message
        });
    }
};
