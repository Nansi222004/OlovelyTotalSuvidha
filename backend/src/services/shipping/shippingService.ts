/**
 * shippingService.ts
 *
 * Pluggable registry and execution manager for Ecommerce shipping providers.
 * Coordinates shipment creation, tracking updates, and webhook processing
 * across Orders and Fulfillment Groups.
 */

import Order, { IOrder, IFulfillmentGroup } from '../../models/Order';
import OrderItem from '../../models/OrderItem';
import Seller, { ISeller } from '../../models/Seller';
import ProcessedWebhookEvent from '../../models/ProcessedWebhookEvent';
import Return from '../../models/Return';
import { IThirdPartyCommerceProvider, ShipmentRequest, ShipmentItem } from '../../types/thirdPartyCommerce';
import { mockCommerceProvider } from './mockCommerceProvider';
import { shiprocketProvider } from './shiprocketProvider';
import { areAllFulfillmentGroupsDelivered } from '../../utils/fulfillmentStatus';
import { buildShiprocketPickupLocationName, isShiprocketPickupRequired } from './shiprocketPickupService';
import { buildForwardShipmentOrderId } from './shiprocketOrderIds';

/**
 * Provider Registry
 */
const providers = new Map<string, IThirdPartyCommerceProvider>();
providers.set(mockCommerceProvider.providerId, mockCommerceProvider);
providers.set(shiprocketProvider.providerId, shiprocketProvider);

/**
 * Get active shipping provider
 */
export function getShippingProvider(providerId?: string): IThirdPartyCommerceProvider {
  if (providerId && providers.has(providerId)) {
    return providers.get(providerId)!;
  }
  const envProvider = process.env.SHIPPING_PROVIDER?.toLowerCase();
  if (envProvider === 'shiprocket') {
    return shiprocketProvider;
  }
  if (envProvider === 'mock') {
    return mockCommerceProvider;
  }
  // Default to Shiprocket if credentials configured, else fallback to mock for tests
  if (process.env.SHIPROCKET_EMAIL && process.env.SHIPROCKET_PASSWORD) {
    return shiprocketProvider;
  }
  return mockCommerceProvider;
}

export class ForwardShipmentValidationError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = 'ForwardShipmentValidationError';
  }
}

/** Reject every Shiprocket fallback path unless this exact seller owns an active pickup. */
export function getActiveSellerShiprocketPickupName(
  seller: Pick<ISeller, '_id' | 'vendorType' | 'shippingConfig'> | null
): string {
  if (!seller) {
    throw new ForwardShipmentValidationError(
      'SELLER_UNAVAILABLE',
      'Courier shipment cannot be created because the vendor no longer exists'
    );
  }
  const expectedPickupName = buildShiprocketPickupLocationName(seller._id.toString());
  if (!isShiprocketPickupRequired(seller.vendorType)) {
    throw new ForwardShipmentValidationError(
      'SELLER_CHANNEL_INVALID',
      'Courier shipment requires an Ecommerce or Hybrid vendor'
    );
  }
  if (seller.shippingConfig?.shiprocketPickupStatus !== 'ACTIVE') {
    throw new ForwardShipmentValidationError(
      'SELLER_PICKUP_NOT_ACTIVE',
      'Courier shipment cannot be created until the vendor Shiprocket pickup location is ACTIVE and verified'
    );
  }
  if (!seller.shippingConfig?.shiprocketPickupLocationId) {
    throw new ForwardShipmentValidationError(
      'SELLER_PICKUP_ID_MISSING',
      'Courier shipment cannot be created because the vendor Shiprocket pickup ID is missing'
    );
  }
  if (seller.shippingConfig?.shiprocketPickupLocationName !== expectedPickupName) {
    throw new ForwardShipmentValidationError(
      'SELLER_PICKUP_NAME_MISMATCH',
      'Courier shipment cannot be created because the vendor Shiprocket pickup identity is invalid'
    );
  }
  return expectedPickupName;
}

/**
 * Single provider-agnostic boundary for every forward Ecommerce shipment.
 * Normal orders and post-QC exchange replacements both pass through here.
 */
/** Platform (admin) store, same rules as utils/inventoryHelper.resolveInventoryOwner. */
const isPlatformSellerDoc = (seller: any): boolean =>
  seller?.isPlatform === true ||
  seller?.category === 'Admin' ||
  seller?.email === 'admin-store@olovely.com' ||
  seller?.sellerName === 'Olovely Admin' ||
  seller?.storeName === 'Olovely Admin Store';

export async function dispatchForwardEcommerceShipment(
  request: Omit<ShipmentRequest, 'pickupDetails'>,
  seller: Pick<ISeller, '_id' | 'vendorType' | 'storeName' | 'shippingConfig'> | null,
  provider: IThirdPartyCommerceProvider = getShippingProvider()
) {
  if (!seller) {
    throw new ForwardShipmentValidationError('SELLER_UNAVAILABLE', 'Forward shipment vendor is unavailable');
  }

  let pickupLocationName = seller.shippingConfig?.shiprocketPickupLocationName;
  if (provider.providerId === 'shiprocket') {
    pickupLocationName = getActiveSellerShiprocketPickupName(seller);
  }

  const shipmentRequest: ShipmentRequest = {
    ...request,
    pickupDetails: {
      sellerId: seller._id.toString(),
      sellerName: seller.storeName,
      pickupAddress: seller.shippingConfig?.pickupAddress || '',
      pickupPincode: seller.shippingConfig?.pickupPincode || '',
      pickupLocationId: seller.shippingConfig?.shiprocketPickupLocationId
        ? String(seller.shippingConfig.shiprocketPickupLocationId)
        : undefined,
      pickupLocationName,
      isPlatformPickup: isPlatformSellerDoc(seller),
    },
  };

  const result = await provider.createShipment(shipmentRequest);
  if (!result || !result.awbNumber || !result.externalOrderId) {
    throw new Error('Provider returned malformed shipment response: missing awbNumber or externalOrderId');
  }
  return { shipmentRequest, shipmentResult: result };
}

/**
 * Check Pincode Serviceability
 */
export async function checkPincode(pincode: string, providerId?: string) {
  const provider = getShippingProvider(providerId);
  return provider.checkPincodeServiceability(pincode);
}

/**
 * Reads what the carrier charges for each booked courier shipment of an order and stores it on
 * the group (`thirdPartyOrderDetails.providerCharges`). Read-only towards the carrier; safe to
 * repeat. Returns the number of groups updated.
 */
export async function syncShipmentProviderCharges(orderId: string, groupId?: string): Promise<number> {
  const order = await Order.findById(orderId);
  if (!order) throw new Error(`Order not found: ${orderId}`);
  let updated = 0;
  for (const group of order.fulfillmentGroups || []) {
    if (groupId && group.groupId !== groupId) continue;
    if (group.fulfillmentType !== 'COURIER_SHIPPING' && group.fulfillmentType !== 'THIRD_PARTY_API') continue;
    const tpd: any = group.thirdPartyOrderDetails;
    const externalOrderId = tpd?.externalOrderId;
    if (!externalOrderId) continue;
    const provider = getShippingProvider(tpd?.providerId);
    if (typeof provider.getShipmentCharges !== 'function') continue;
    const charges = await provider.getShipmentCharges(String(externalOrderId));
    if (!charges) continue;
    await Order.updateOne(
      { _id: order._id, 'fulfillmentGroups.groupId': group.groupId },
      { $set: { 'fulfillmentGroups.$.thirdPartyOrderDetails.providerCharges': { ...charges, fetchedAt: new Date() } } },
    );
    updated++;
  }
  return updated;
}

/**
 * Dispatch / Create Ecommerce Shipment for a Fulfillment Group
 *
 * Uses Idempotency Key: OLV-<ORDER_ID>-<GROUP_HASH> (see shiprocketOrderIds.ts; Shiprocket max 50 chars)
 */
export async function createEcommerceShipment(
  orderId: string,
  groupId: string,
  providerId?: string
) {
  const order = await Order.findById(orderId);
  if (!order) {
    throw new Error(`Order not found: ${orderId}`);
  }

  const group = order.fulfillmentGroups?.find((g) => g.groupId === groupId);
  if (!group) {
    throw new Error(`Fulfillment group '${groupId}' not found in order ${orderId}`);
  }

  if (group.fulfillmentType === 'LOCAL_DELIVERY') {
    throw new Error(`Shiprocket shipment rejected: Group '${groupId}' has fulfillmentType LOCAL_DELIVERY (not an Ecommerce courier shipping group)`);
  }

  if (group.fulfillmentType !== 'COURIER_SHIPPING' && group.fulfillmentType !== 'THIRD_PARTY_API') {
    throw new Error(`Group '${groupId}' is not an Ecommerce courier shipping group`);
  }

  // Idempotency Check 1: Return existing shipment if AWB/externalOrderId already assigned
  if (group.shippingDetails?.awbNumber && group.thirdPartyOrderDetails?.externalOrderId) {
    console.log(`ℹ️ [Shipment Idempotency] Group ${groupId} already has active shipment (AWB: ${group.shippingDetails.awbNumber}). Returning existing.`);
    return {
      order,
      group,
      shipmentResult: {
        externalOrderId: group.thirdPartyOrderDetails.externalOrderId,
        shipmentId: group.thirdPartyOrderDetails.shipmentId,
        awbNumber: group.shippingDetails.awbNumber,
        carrier: group.shippingDetails.carrier,
        trackingNumber: group.shippingDetails.trackingNumber,
        trackingUrl: group.shippingDetails.trackingUrl,
        status: group.status,
      },
    };
  }

  // Idempotency Check 2: Reject if already in dispatched status
  if (['Shipped', 'OutForDelivery', 'Delivered'].includes(group.status)) {
    throw new Error(`Cannot create shipment: group '${groupId}' is already in status '${group.status}'`);
  }

  const provider = getShippingProvider(providerId || group.thirdPartyOrderDetails?.providerId);
  const idempotencyKey = buildForwardShipmentOrderId(order._id.toString(), group.groupId);

  // Fetch items for shipment payload
  const orderItems = await OrderItem.find({ _id: { $in: group.items } }).populate('product');
  const shipmentItems: ShipmentItem[] = orderItems.map((item: any) => ({
    productId: item.product?._id?.toString() || item._id.toString(),
    productName: item.productName || item.product?.productName || 'Ecommerce Product',
    sku: item.sku || item.product?.sku || `SKU-${item._id.toString().slice(-6)}`,
    quantity: item.quantity,
    unitPrice: item.unitPrice,
    weightKg: item.product?.packageDetails?.weightKg || 0.5,
    variationId: item.variationId?.toString(),
    hsnCode: item.hsnCode,
    taxRate: item.taxRate,
  }));

  const seller = group.seller
    ? await Seller.findById(group.seller).select('storeName address vendorType shippingConfig isPlatform category email sellerName')
    : null;

  // Strict pre-dispatch validation (Section 9)
  if (!order.deliveryAddress?.pincode || !/^[1-9][0-9]{5}$/.test(order.deliveryAddress.pincode.trim())) {
    throw new Error(`Package validation failed: Valid 6-digit delivery pincode is required (got '${order.deliveryAddress?.pincode}')`);
  }
  if (!order.deliveryAddress?.address || order.deliveryAddress.address.trim() === '') {
    throw new Error('Package validation failed: Delivery address is required');
  }
  if (shipmentItems.length === 0) {
    throw new Error('Package validation failed: Shipment group has no valid items');
  }

  const totalWeightKg = shipmentItems.reduce((sum, item) => sum + ((item.weightKg || 0.5) * item.quantity), 0);
  let maxLen = 0;
  let maxWid = 0;
  let maxHgt = 0;
  for (const item of orderItems as any[]) {
    const d = item.product?.packageDetails?.dimensionsCm;
    if (d?.length && d.length > maxLen) maxLen = d.length;
    if (d?.width && d.width > maxWid) maxWid = d.width;
    if (d?.height && d.height > maxHgt) maxHgt = d.height;
  }
  const dimensionsCm = maxLen > 0 && maxWid > 0 && maxHgt > 0 ? { length: maxLen, width: maxWid, height: maxHgt } : undefined;

  // COD: the courier must collect exactly the courier share the platform expects it to remit
  // (courier items + shipping + platform fee + COD charge − coupon − wallet; the tip is collected
  // by the rider). The COD charge is already inside that amount (order.codAmountPending), so it
  // reaches the carrier once, as part of `transaction_charges` — it is never added separately.
  // Prepaid: also pass platform fee / gift fee & coupon discount so Shiprocket's invoice value matches.
  let codAmount: number | undefined;
  let prepaidTransactionCharges: number | undefined;
  let prepaidTotalDiscount: number | undefined;
  if (String(order.paymentMethod || '').toUpperCase() === 'COD') {
    const { computeCourierGroupCodAmounts } = await import('../courierCodService');
    const orderWithItems = await Order.findById(order._id).populate('items').lean();
    const groupAmounts = await computeCourierGroupCodAmounts(orderWithItems);
    codAmount = groupAmounts.get(String(group.groupId));
    if (codAmount === undefined) {
      throw new Error(`COD amount could not be determined for courier group '${group.groupId}'`);
    }
  } else {
    const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
    const allGroups = order.fulfillmentGroups || [];
    const activeCourierGroups = allGroups.filter((g: any) => isCourierGroup(g) && g.status !== 'Cancelled');
    const isPrimaryCourierGroup = activeCourierGroups[0]?.groupId === group.groupId;
    const extraFees = isPrimaryCourierGroup
      ? round2(Math.max(0, Number((order as any).platformFee) || 0) + Math.max(0, Number((order as any).giftPackagingFee) || 0))
      : 0;
    const orderDiscount = Math.max(0, Number(order.discount) || 0);
    const groupPromoDiscount = round2(
      orderItems.reduce((s: number, it: any) => s + Math.max(0, Number(it?.promotion?.promoDiscount) || 0), 0)
    );
    const orderPromoDiscount = Math.min(orderDiscount, Math.max(0, Number((order as any).promotionDiscount) || 0));
    const orderCouponDiscount = (order as any).couponDiscount != null
      ? Math.min(orderDiscount, Math.max(0, Number((order as any).couponDiscount) || 0))
      : Math.max(0, round2(orderDiscount - orderPromoDiscount));
    let groupCouponDiscount = 0;
    if (orderCouponDiscount > 0 && activeCourierGroups.length > 0) {
      const hasQc = allGroups.some((g: any) => g.fulfillmentType === 'LOCAL_DELIVERY' && g.status !== 'Cancelled');
      const eligibleGroups = hasQc
        ? allGroups.filter((g: any) => g.status !== 'Cancelled')
        : activeCourierGroups;
      const totalValue = eligibleGroups.reduce((s: number, g: any) => s + Math.max(0, Number(g.subtotal || 0) + Number(g.shippingFee || 0)), 0);
      const groupValue = Math.max(0, Number(group.subtotal || 0) + Number(group.shippingFee || 0));
      groupCouponDiscount = totalValue > 0 ? round2((orderCouponDiscount * groupValue) / totalValue) : 0;
    }
    const groupDiscount = round2(groupPromoDiscount + groupCouponDiscount);
    const netAdjustment = round2(extraFees - groupDiscount);
    if (netAdjustment > 0) {
      prepaidTransactionCharges = netAdjustment;
    } else if (netAdjustment < 0) {
      prepaidTotalDiscount = Math.abs(netAdjustment);
    }
  }

  const shipmentRequest: ShipmentRequest = {
    source: 'CUSTOMER_ORDER',
    idempotencyKey,
    orderId: order._id.toString(),
    fulfillmentGroupId: group.groupId,
    customerName: order.customerName,
    customerPhone: order.customerPhone,
    customerEmail: order.customerEmail,
    shippingAddress: {
      address: order.deliveryAddress.address,
      city: order.deliveryAddress.city,
      state: order.deliveryAddress.state,
      pincode: order.deliveryAddress.pincode,
      landmark: order.deliveryAddress.landmark,
    },
    items: shipmentItems,
    subtotal: group.subtotal,
    shippingCharges: group.shippingFee,
    ...(prepaidTransactionCharges !== undefined ? { transactionCharges: prepaidTransactionCharges } : {}),
    ...(prepaidTotalDiscount !== undefined ? { totalDiscount: prepaidTotalDiscount } : {}),
    paymentMethod: order.paymentMethod,
    codAmount,
    totalWeightKg,
    dimensionsCm,
  };

  const { shipmentResult } = await dispatchForwardEcommerceShipment(shipmentRequest, seller, provider);

  // Re-check if the order was cancelled concurrently while waiting for Shiprocket
  const latestOrder = await Order.findById(orderId).select('status').lean();
  if (latestOrder?.status === 'Cancelled') {
    throw new Error('Order was cancelled concurrently while creating shipment');
  }

  // Update fulfillment group state
  group.shippingDetails = {
    carrier: shipmentResult.carrier || 'Shiprocket Courier',
    awbNumber: shipmentResult.awbNumber,
    trackingNumber: shipmentResult.trackingNumber || shipmentResult.awbNumber,
    trackingUrl: shipmentResult.trackingUrl,
    shippedAt: new Date(),
  };

  group.thirdPartyOrderDetails = {
    providerId: provider.providerId,
    externalOrderId: shipmentResult.externalOrderId,
    shipmentId: shipmentResult.shipmentId,
    status: shipmentResult.status,
    idempotencyKey,
    ...(codAmount !== undefined ? { codAmount } : {}),
  };

  const postDispatchOrder = await Order.findById(order._id).select('status').lean();
  if (String(postDispatchOrder?.status) === 'Cancelled' || String(group.status) === 'Cancelled') {
    throw new Error(`Order ${order.orderNumber} was cancelled concurrently; aborting shipment update.`);
  }

  group.status = 'Shipped';
  await order.save();

  // Record what the carrier charges for this shipment (freight + COD fee) for the admin's
  // shipping cost recovery view. Best-effort and read-only: admin can refresh it later.
  if (process.env.NODE_ENV !== 'test') {
    syncShipmentProviderCharges(order._id.toString(), group.groupId).catch((e) =>
      console.warn(`[Shipping] Could not read carrier charges for ${group.groupId}:`, e?.message || e)
    );
  }

  // Trigger customer fulfillment group update email with tracking details
  import('../orderEmailService').then(({ sendCustomerFulfillmentGroupEmail }) => {
    sendCustomerFulfillmentGroupEmail(order._id.toString(), group.groupId, 'Shipped').catch((e) =>
      console.error(`[OrderEmailService] Error sending shipment email for order ${order._id} group ${group.groupId}:`, e)
    );
  }).catch(() => undefined);

  return {
    order,
    group,
    shipmentResult,
  };
}

/**
 * Get Tracking Information for an AWB
 */
export async function getShipmentTracking(awb: string, providerId?: string) {
  const provider = getShippingProvider(providerId);
  return provider.getTrackingDetails(awb);
}

// ─── Courier shipment cancellation ─────────────────────────────────────────

const isCourierGroup = (group: any): boolean =>
  group?.fulfillmentType === 'COURIER_SHIPPING' || group?.fulfillmentType === 'THIRD_PARTY_API';

/** Carrier statuses (as stored from webhooks) that mean the parcel has left the seller. */
const CARRIER_PAST_PICKUP_STATUSES = new Set([
  'Picked Up', 'In Transit', 'Out for Delivery', 'Delivered', 'Returned', 'Action Required',
]);

/**
 * True once the courier has physically collected the parcel. Uses the real carrier
 * status, not the group's own 'Shipped' label (which is set as soon as an AWB is booked).
 */
export function isCourierGroupPastPickup(group: any): boolean {
  if (!isCourierGroup(group)) return false;
  if (['OutForDelivery', 'Delivered', 'ActionRequired'].includes(group.status)) return true;
  return CARRIER_PAST_PICKUP_STATUSES.has(String(group.thirdPartyOrderDetails?.status || ''));
}

export type CourierCancellationResult = {
  groupId: string;
  success: boolean;
  /** true when nothing had to be sent to the carrier (never booked / already cancelled). */
  skipped?: boolean;
  message: string;
};

/**
 * Asks the carrier to cancel one courier group's order. Does NOT write to the database,
 * so it is safe to call inside a caller's transaction before the caller commits.
 */
export async function requestCourierGroupCancellation(
  group: any,
  reason?: string
): Promise<CourierCancellationResult> {
  const groupId = String(group?.groupId || '');
  if (!isCourierGroup(group)) {
    return { groupId, success: true, skipped: true, message: 'Not a courier shipment' };
  }
  if (group.status === 'Cancelled') {
    return { groupId, success: true, skipped: true, message: 'Courier shipment already cancelled' };
  }
  if (group.status === 'Delivered') {
    return { groupId, success: false, message: 'Courier shipment is already delivered' };
  }

  // Shiprocket cancels by its own order id; the AWB is only a fallback for older providers.
  const externalOrderId = group.thirdPartyOrderDetails?.externalOrderId;
  const identifier = externalOrderId || group.shippingDetails?.awbNumber;
  if (!identifier) {
    return { groupId, success: true, skipped: true, message: 'No carrier booking exists; cancelled locally' };
  }

  try {
    const provider = getShippingProvider(group.thirdPartyOrderDetails?.providerId);
    const result = await provider.cancelShipment(String(identifier), reason);
    return { groupId, success: Boolean(result?.success), message: result?.message || '' };
  } catch (error: any) {
    return { groupId, success: false, message: error?.message || 'Carrier cancellation failed' };
  }
}

/**
 * Cancels the carrier booking of every active courier group of an order (optionally only
 * one seller's groups) and marks each successfully cancelled group 'Cancelled' with an
 * atomic per-group update. Never throws; failures are returned and logged.
 */
export async function cancelCourierShipmentsForOrder(
  orderId: string,
  options: { sellerId?: string; reason?: string } = {}
): Promise<CourierCancellationResult[]> {
  const order = await Order.findById(orderId).select('fulfillmentGroups orderNumber').lean();
  if (!order) return [];

  const sellerId = options.sellerId ? String(options.sellerId) : undefined;
  let sellerItemIds: Set<string> | undefined;
  if (sellerId) {
    const sellerItems = await OrderItem.find({ order: orderId, seller: sellerId }).select('_id').lean();
    sellerItemIds = new Set(sellerItems.map((item: any) => String(item._id)));
  }

  const results: CourierCancellationResult[] = [];
  for (const group of (order as any).fulfillmentGroups || []) {
    if (!isCourierGroup(group) || group.status === 'Cancelled') continue;
    if (sellerId) {
      const ownsGroup =
        (group.seller && String(group.seller) === sellerId) ||
        (Array.isArray(group.items) && group.items.some((itemId: any) => sellerItemIds!.has(String(itemId))));
      if (!ownsGroup) continue;
    }

    const result = await requestCourierGroupCancellation(group, options.reason);
    if (result.success) {
      await Order.updateOne(
        { _id: orderId, 'fulfillmentGroups.groupId': group.groupId },
        {
          $set: {
            'fulfillmentGroups.$.status': 'Cancelled',
            ...(group.thirdPartyOrderDetails ? { 'fulfillmentGroups.$.thirdPartyOrderDetails.status': 'Cancelled' } : {}),
          },
          ...(group.thirdPartyOrderDetails
            ? {
                $unset: {
                  'fulfillmentGroups.$.thirdPartyOrderDetails.cancelRequestFailedAt': 1,
                  'fulfillmentGroups.$.thirdPartyOrderDetails.cancelRequestError': 1,
                },
              }
            : {}),
        }
      );
    } else {
      console.error(
        `[Shipping] Courier cancellation FAILED for order ${(order as any).orderNumber || orderId} group ${group.groupId}: ${result.message}. ` +
        'Cancel it manually in the Shiprocket dashboard to avoid a pickup and freight charge.'
      );
      // Some callers (seller reject, all-sellers-rejected) cannot abort, so the order may close while
      // the pickup is still live. Record it on the group so admin's Courier Shipments page flags it.
      await Order.updateOne(
        { _id: orderId, 'fulfillmentGroups.groupId': group.groupId },
        {
          $set: {
            'fulfillmentGroups.$.thirdPartyOrderDetails.cancelRequestFailedAt': new Date(),
            'fulfillmentGroups.$.thirdPartyOrderDetails.cancelRequestError': String(result.message || 'Carrier cancellation failed').slice(0, 500),
          },
        }
      ).catch((e) => console.error('[Shipping] Could not record failed courier cancellation:', e));
    }
    results.push(result);
  }
  return results;
}

/**
 * Cancel one Ecommerce shipment group (kept for existing callers).
 */
export async function cancelEcommerceShipment(
  orderId: string,
  groupId: string,
  reason?: string
) {
  const order = await Order.findById(orderId).select('fulfillmentGroups').lean();
  if (!order) {
    throw new Error(`Order not found: ${orderId}`);
  }
  const group = (order as any).fulfillmentGroups?.find((g: any) => g.groupId === groupId);
  if (!group) {
    throw new Error(`Group not found: ${groupId}`);
  }

  const result = await requestCourierGroupCancellation(group, reason);
  if (result.success && group.status !== 'Cancelled') {
    await Order.updateOne(
      { _id: orderId, 'fulfillmentGroups.groupId': groupId },
      { $set: { 'fulfillmentGroups.$.status': 'Cancelled' } }
    );
  }
  return { success: result.success, message: result.message };
}

/**
 * Handle incoming carrier webhook
 */
export async function handleShippingWebhook(payload: any, signature?: string, providerId?: string) {
  const provider = getShippingProvider(providerId);
  const result = await provider.processWebhook(payload, signature);

  if (!result.handled || !result.awbNumber || !result.statusUpdate) {
    return result;
  }

  let eventClaimed = false;
  if (result.eventId) {
    const existing: any = await ProcessedWebhookEvent.findOne({ eventId: result.eventId }).lean();
    if (existing) {
      const staleBefore = Date.now() - 5 * 60 * 1000;
      const canReclaim =
        existing.processingState === 'PROCESSING' &&
        existing.lockedAt &&
        new Date(existing.lockedAt).getTime() < staleBefore;
      if (!canReclaim) {
        return { ...result, ignoredReason: 'Duplicate webhook event already processed' };
      }
      const reclaimed = await ProcessedWebhookEvent.updateOne(
        { _id: existing._id, processingState: 'PROCESSING', lockedAt: existing.lockedAt },
        { $set: { lockedAt: new Date() } }
      );
      if (reclaimed.modifiedCount !== 1) {
        return { ...result, ignoredReason: 'Duplicate webhook event is already being processed' };
      }
      eventClaimed = true;
    } else {
      try {
        await ProcessedWebhookEvent.create({
        eventId: result.eventId,
        provider: provider.providerId,
        awbNumber: result.awbNumber,
        orderId: result.orderId,
        statusUpdate: result.statusUpdate,
        rawPayload: payload,
          processingState: 'PROCESSING',
          lockedAt: new Date(),
        });
        eventClaimed = true;
      } catch (error: any) {
        if (error?.code === 11000) {
          return { ...result, ignoredReason: 'Duplicate webhook event is already being processed' };
        }
        throw error;
      }
    }
  }

  const completeEvent = async () => {
    if (!result.eventId || !eventClaimed) return;
    await ProcessedWebhookEvent.updateOne(
      { eventId: result.eventId, processingState: 'PROCESSING' },
      { $set: { processingState: 'COMPLETED', completedAt: new Date() }, $unset: { lockedAt: 1 } }
    );
  };

  try {

  // Reverse and exchange-replacement shipments are independent from the original
  // fulfillment group. Route their AWBs first so they can never mutate the forward leg.
  const returnRequest: any = await Return.findOne({
    $or: [
      { returnAwbNumber: result.awbNumber },
      { 'replacement.awbNumber': result.awbNumber },
    ],
  });
  if (returnRequest) {
    const isReplacement = returnRequest.replacement?.awbNumber === result.awbNumber;
    if (isReplacement) {
      const REPL_HIERARCHY: Record<string, number> = {
        'Replacement Ready': 1,
        'Forward Shipment Created': 2,
        'Replacement Shipped': 3,
        Completed: 4,
      };
      const currWeight = REPL_HIERARCHY[returnRequest.status] || 0;
      if (result.statusUpdate === 'Delivered' && currWeight <= 4) {
        returnRequest.replacement.status = 'DELIVERED';
        returnRequest.status = 'Completed';
        returnRequest.completedAt = new Date();
      } else if (
        ['Picked Up', 'In Transit', 'Out for Delivery'].includes(result.statusUpdate || '') &&
        currWeight < 3
      ) {
        returnRequest.replacement.status = 'SHIPPED';
        returnRequest.status = 'Replacement Shipped';
      }
      if (result.trackingUrl) returnRequest.replacement.trackingUrl = result.trackingUrl;
      if (result.courierName) returnRequest.replacement.carrier = result.courierName;
    } else {
      const RET_HIERARCHY: Record<string, number> = {
        'Reverse Shipment Created': 1,
        'Pickup Pending': 1,
        'Delivery Partner Assigned': 1,
        'Picked Up': 2,
        'In Transit': 3,
        'Handed To Seller': 4,
        'QC Pending': 5,
        'QC Rejected': 6,
        Completed: 7,
      };
      const currWeight = RET_HIERARCHY[returnRequest.status] || 0;
      if ((result.statusUpdate === 'Delivered' || result.statusUpdate === 'Returned') && currWeight < 4) {
        returnRequest.reverseLogisticsStatus = 'RECEIVED';
        returnRequest.status = 'Handed To Seller';
        returnRequest.handedToSellerAt = new Date();
      } else if (result.statusUpdate === 'In Transit' && currWeight < 3) {
        returnRequest.reverseLogisticsStatus = 'IN_TRANSIT';
        returnRequest.status = 'In Transit';
        returnRequest.inTransitAt = new Date();
      } else if ((result.statusUpdate === 'Picked Up' || result.statusUpdate === 'Out for Delivery') && currWeight < 2) {
        returnRequest.reverseLogisticsStatus = 'PICKED_UP';
        returnRequest.status = 'Picked Up';
        returnRequest.pickedUpAt = returnRequest.pickedUpAt || new Date();
      }
      if (result.trackingUrl) returnRequest.reverseTrackingUrl = result.trackingUrl;
      if (result.courierName) returnRequest.courierName = result.courierName;
    }
    await returnRequest.save();

    // Trigger customer return/exchange email update
    import('../orderEmailService').then(({ sendCustomerReturnExchangeEmail }) => {
      sendCustomerReturnExchangeEmail(returnRequest._id.toString(), returnRequest.status).catch((e) =>
        console.error(`[OrderEmailService] Error sending return webhook email:`, e)
      );
    }).catch(() => undefined);
    await completeEvent();
    return result;
  }

  // Match only courier fulfillment groups. A QC/local AWB-shaped value must never
  // allow a carrier callback to mutate local-delivery state.
  const order = await Order.findOne({
    fulfillmentGroups: {
      $elemMatch: {
        fulfillmentType: { $in: ['COURIER_SHIPPING', 'THIRD_PARTY_API'] },
        'shippingDetails.awbNumber': result.awbNumber,
      },
    },
  });

  if (!order || !order.fulfillmentGroups) {
    await completeEvent();
    return {
      ...result,
      ignoredReason: `No order found with AWB ${result.awbNumber}`,
    };
  }

  const group = order.fulfillmentGroups.find(
    (g) =>
      g.shippingDetails?.awbNumber === result.awbNumber &&
      (g.fulfillmentType === 'COURIER_SHIPPING' || g.fulfillmentType === 'THIRD_PARTY_API')
  );

  if (group) {
    // Map carrier status to IFulfillmentGroup status
    const statusMap: Record<string, IFulfillmentGroup['status']> = {
      Manifested: 'Processing',
      // Same group status as In Transit; recording it stores carrier status 'Picked Up',
      // which is what blocks customer cancellation once the courier has the parcel.
      'Picked Up': 'Shipped',
      'In Transit': 'Shipped',
      'Out for Delivery': 'OutForDelivery',
      Delivered: 'Delivered',
      Cancelled: 'Cancelled',
      Returned: 'Cancelled',
      'Action Required': 'ActionRequired',
    };

    const targetGroupStatus = statusMap[result.statusUpdate] || 'Processing';

    // Status hierarchy protection: Do not downgrade from Delivered to lower status
    const HIERARCHY: Record<string, number> = {
      Pending: 0,
      Processing: 1,
      ReadyForPickup: 2,
      Shipped: 3,
      ActionRequired: 3,
      OutForDelivery: 4,
      Delivered: 5,
      Cancelled: 99,
    };

    const currentWeight = HIERARCHY[group.status] || 0;
    const incomingWeight = HIERARCHY[targetGroupStatus] || 0;

    const terminalRegression =
      (group.status === 'Delivered' && targetGroupStatus !== 'Delivered') ||
      (group.status === 'Cancelled' && targetGroupStatus !== 'Cancelled');
    const previousGroupStatus = group.status;

    if (!terminalRegression && incomingWeight >= currentWeight) {
      group.status = targetGroupStatus;
      if (group.thirdPartyOrderDetails) {
        group.thirdPartyOrderDetails.status = result.statusUpdate;
      }
    } else {
      console.log(`ℹ️ [Webhook] Ignored out-of-order status downgrade on group ${group.groupId} from '${group.status}' to '${targetGroupStatus}'`);
    }

    group.shippingDetails = group.shippingDetails || {};
    if (result.courierName) group.shippingDetails.carrier = result.courierName;
    if (result.trackingUrl) group.shippingDetails.trackingUrl = result.trackingUrl;
    if (result.estimatedDelivery) group.shippingDetails.estimatedDelivery = result.estimatedDelivery;
    if (group.thirdPartyOrderDetails) {
      if (result.shipmentId) group.thirdPartyOrderDetails.shipmentId = result.shipmentId;
      group.thirdPartyOrderDetails.providerId = 'shiprocket';
    }

    // The carrier cancelled this shipment just now (e.g. from the Shiprocket dashboard). Its items
    // must be settled (refund / COD reduction / stock) BEFORE the order can complete, so the
    // settlement service decides completion for this event instead of the block below.
    const groupJustCancelled = previousGroupStatus !== 'Cancelled' && group.status === 'Cancelled';

    // If all groups are delivered, update overall order status
    const allDelivered = !groupJustCancelled && areAllFulfillmentGroupsDelivered(order.fulfillmentGroups);
    const wasDelivered = order.status === 'Delivered';
    if (allDelivered) {
      order.status = 'Delivered';
      order.deliveredAt = order.deliveredAt || new Date();
    }

    await order.save();

    if (groupJustCancelled && !['Cancelled', 'Delivered', 'Returned'].includes(String(order.status))) {
      try {
        const { settleCancelledOrderItems } = await import('../orderPartCancellationService');
        const settlement = await settleCancelledOrderItems(
          order._id.toString(),
          (group.items || []).map((itemId: any) => String(itemId)),
          { reason: 'Courier shipment was cancelled' },
        );
        if (!settlement.success) {
          console.error(`[Shipping] Settlement of cancelled shipment failed for order ${order.orderNumber}: ${settlement.message}`);
        }
      } catch (settleErr) {
        console.error(`[Shipping] Settlement of cancelled shipment errored for order ${order.orderNumber}:`, settleErr);
      }
    }

    // Fully delivered: prepaid → escrow settlement; COD → CourierCodSettlement PENDING_REMITTANCE
    // (B-4: Shiprocket "Delivered" never credits sellers; only a verified remittance does).
    if (allDelivered && !wasDelivered) {
      try {
        const { recordDeliveryFinancials } = await import('../commissionService');
        const distRes: any = await recordDeliveryFinancials(order._id.toString());
        if (distRes && distRes.success === false) {
          console.error(`[Shipping] Commission distribution failed for order ${order.orderNumber}: ${distRes.message}`);
        }
      } catch (commErr) {
        console.error(`[Shipping] Commission distribution error for order ${order.orderNumber}:`, commErr);
      }
    }

    // If all groups are delivered, trigger order Delivered notification (which sends customer Delivered email)
    if (allDelivered && order.customer) {
      import('../notificationService').then(({ sendOrderStatusNotification }) => {
        const custId = (order.customer as any)?._id?.toString() || order.customer.toString();
        sendOrderStatusNotification(order._id.toString(), custId, 'Delivered').catch(() => undefined);
      }).catch(() => undefined);
    } else {
      // Trigger customer fulfillment group update email
      import('../orderEmailService').then(({ sendCustomerFulfillmentGroupEmail }) => {
        sendCustomerFulfillmentGroupEmail(order._id.toString(), group.groupId, group.status).catch((e) =>
          console.error(`[OrderEmailService] Error sending group webhook email:`, e)
        );
      }).catch(() => undefined);
    }
  }

  await completeEvent();

  return result;
  } catch (error) {
    // Release only this in-flight claim. A provider retry can then safely process
    // the callback instead of losing it after a transient database failure.
    if (result.eventId && eventClaimed) {
      await ProcessedWebhookEvent.deleteOne({
        eventId: result.eventId,
        processingState: 'PROCESSING',
      }).catch(() => undefined);
    }
    throw error;
  }
}
