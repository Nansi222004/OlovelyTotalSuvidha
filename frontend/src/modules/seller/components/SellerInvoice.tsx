import React from 'react';
import type { OrderDetail, OrderItem } from '../../../services/api/orderService';
import { formatDeliveryAddress } from '../../../utils/addressUtils';
import { useAppSettings } from '../../../context/AppSettingsContext';
import { useShowSellerDetails } from '../../../hooks/useShowSellerDetails';
import olovelyLogo from '@assets/olovelylogo.jpeg';
import { getAdminPrintIdentity, getSupportContact, joinContactParts } from '../../../utils/supportContact';

export interface SellerInvoiceProps {
  orderDetail: OrderDetail;
  className?: string;
}

export const SellerInvoice = React.forwardRef<HTMLDivElement, SellerInvoiceProps>(
  ({ orderDetail, className = '' }, ref) => {
    const { settings: appSettings } = useAppSettings();
    const showSellerDetails = useShowSellerDetails();
    const supportContact = getSupportContact(appSettings);
    const adminIdentity = getAdminPrintIdentity(appSettings);
    const formatDate = (dateString?: string) => {
      if (!dateString) return 'N/A';
      const date = new Date(dateString);
      if (isNaN(date.getTime())) return dateString;
      return date.toLocaleDateString('en-IN', {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
      });
    };

    const formatCurrency = (amount?: number) => {
      const val = amount !== undefined && !isNaN(amount) ? amount : 0;
      return `₹${val.toFixed(2)}`;
    };

    const addressInfo = formatDeliveryAddress(orderDetail.deliveryAddress);
    const rawEmail = orderDetail.customerEmail || '';
    const cleanEmail = rawEmail.endsWith('@olovely.temp') ? '' : rawEmail;

    // Segment items into Quick Commerce and E-Commerce groups
    const qcItems: OrderItem[] = [];
    const ecomItems: OrderItem[] = [];

    (orderDetail.items || []).forEach((item) => {
      const isQc =
        item.productType === 'QUICK_COMMERCE' ||
        item.fulfillmentType === 'LOCAL_DELIVERY' ||
        (orderDetail.orderType === 'QUICK_COMMERCE' && item.productType !== 'ECOMMERCE');

      if (isQc) {
        qcItems.push(item);
      } else {
        ecomItems.push(item);
      }
    });

    const isHybrid = qcItems.length > 0 && ecomItems.length > 0;
    const isPlatformOwner = (orderDetail.items || []).some(
      (it) => it.ownerType === 'PLATFORM'
    );
    const defaultStoreName = isPlatformOwner
      ? 'Olovely Total Suvidha (Platform Central)'
      : 'Olovely Partner Store';
    const sellerStoreName = orderDetail.items?.[0]?.soldBy && orderDetail.items[0].soldBy !== 'N/A'
      ? orderDetail.items[0].soldBy
      : defaultStoreName;
    const billingEntityName = orderDetail.items?.[0]?.billingEntityName || sellerStoreName;
    const billingEntityGstin = orderDetail.items?.[0]?.billingEntityGstin;

    // Financial snapshot calculations
    const itemsSubtotal = (orderDetail.items || []).reduce(
      (sum, it) => sum + (it.subtotal || (it.price * (it.qty || 1))),
      0
    );

    // Detect if this order contains items from multiple distinct sellers
    const isMultiSeller = Boolean(
      orderDetail.orderSubtotal &&
      itemsSubtotal > 0 &&
      orderDetail.orderSubtotal > itemsSubtotal + 0.01
    );

    // In multi-seller orders, shipping is scoped to seller's fulfillment groups if available
    const sellerGroupShipping = (orderDetail.fulfillmentGroups || []).reduce(
      (sum, g) => sum + (g.shippingFee || 0),
      0
    );
    const shippingCharge = orderDetail.invoiceChannel
      ? (orderDetail.shipping || 0)
      : isMultiSeller
      ? sellerGroupShipping
      : (orderDetail.shipping !== undefined ? orderDetail.shipping : 0);

    const isFirstOrderFree = Boolean(orderDetail.firstOrderFreeShippingApplied);
    const normalShipping = orderDetail.invoiceChannel || isMultiSeller
      ? shippingCharge
      : (orderDetail.normalShippingAmount || shippingCharge);
    
    const scopedPromoDiscount = Number(
      (orderDetail.items || [])
        .reduce((sum, it) => sum + Math.max(0, Number(it.promotion?.promoDiscount) || 0), 0)
        .toFixed(2)
    );

    // In multi-seller orders, platform fee and global coupons are platform-level and not allocated to sellers,
    // while item-level Buy X Get Y offer discounts apply to the items on this bill.
    const platformFee = orderDetail.invoiceChannel || isMultiSeller ? 0 : (orderDetail.platformFee || 0);
    const discount = orderDetail.invoiceChannel || isMultiSeller ? scopedPromoDiscount : (orderDetail.discount || 0);
    const offerDiscount = orderDetail.invoiceChannel || isMultiSeller
      ? scopedPromoDiscount
      : Math.min(discount, Math.max(0, Number(orderDetail.promotionDiscount) || 0));
    const couponOnlyDiscount = Math.max(0, Number((discount - offerDiscount).toFixed(2)));
    const taxAmount = orderDetail.taxIncluded ?? (isMultiSeller ? 0 : (orderDetail.tax || 0));
    // Tip and gift packaging are part of order.total (order-level, not seller-scoped)
    const tipAmount = orderDetail.invoiceChannel || isMultiSeller ? 0 : Math.max(0, Number(orderDetail.tipAmount) || 0);
    const giftPackagingFee = orderDetail.invoiceChannel || isMultiSeller ? 0 : Math.max(0, Number(orderDetail.giftPackagingFee) || 0);
    const smallCartFee = orderDetail.invoiceChannel || isMultiSeller ? 0 : Math.max(0, Number((orderDetail as any).smallCartFee) || 0);
    const codCharge = orderDetail.invoiceChannel || isMultiSeller ? 0 : Math.max(0, Number((orderDetail as any).codCharge) || 0);

    // Authoritative grand total: strictly seller-scoped for multi-seller, order-snapshot for single-seller.
    // GST is inclusive in item prices, so it is never added.
    const computedGrandTotal = orderDetail.invoiceChannel || isMultiSeller
      ? Math.max(0, itemsSubtotal + shippingCharge - discount)
      : (orderDetail.orderGrandTotal || orderDetail.grandTotal || (
          itemsSubtotal + shippingCharge + platformFee + smallCartFee + codCharge + tipAmount + giftPackagingFee - discount
        ));

    const renderItemRows = (items: OrderItem[], startIndex: number) => {
      return items.map((item, idx) => {
        const sNo = startIndex + idx;
        const qty = item.qty || 1;
        const unitPrice = item.price || 0;
        const total = item.subtotal || unitPrice * qty;
        const isQcItem =
          item.productType === 'QUICK_COMMERCE' ||
          item.fulfillmentType === 'LOCAL_DELIVERY';

        return (
          <tr key={item.id || idx} className="border-b border-neutral-200 text-xs text-neutral-800">
            <td className="py-2.5 px-3 text-center text-neutral-500 font-mono">{sNo}</td>
            <td className="py-2.5 px-3">
              <div className="font-semibold text-neutral-900">{item.product}</div>
              <div className="flex flex-wrap items-center gap-2 mt-0.5 text-[11px] text-neutral-500">
                {item.unit && item.unit !== 'N/A' && <span>Variant: {item.unit}</span>}
                {item.isWholesale && (
                  <span className="px-1.5 py-0.2 bg-amber-100 text-amber-800 rounded font-semibold text-[10px]">
                    Wholesale {item.wholesaleMinimumQuantity ? `(MOQ: ${item.wholesaleMinimumQuantity})` : ''}
                  </span>
                )}
                {(item.promotion?.freeQuantity || 0) > 0 && (
                  <span className="px-1.5 py-0.2 bg-emerald-50 text-emerald-700 border border-emerald-200 rounded font-semibold text-[10px]">
                    🎁 {item.promotion?.freeQuantity} FREE (−{formatCurrency(item.promotion?.promoDiscount || 0)})
                  </span>
                )}
              </div>
            </td>
            <td className="py-2.5 px-3 text-center">
              <span
                className={`inline-block px-2 py-0.5 rounded text-[10px] font-bold ${
                  isQcItem ? 'bg-amber-50 text-amber-800 border border-amber-200' : 'bg-blue-50 text-blue-800 border border-blue-200'
                }`}
              >
                {isQcItem ? '⚡ Quick Commerce' : '📦 E-Commerce'}
              </span>
            </td>
            <td className="py-2.5 px-3 text-center font-medium">{qty}</td>
            <td className="py-2.5 px-3 text-right">{formatCurrency(unitPrice)}</td>
            <td className="py-2.5 px-3 text-right text-neutral-500">
              {item.tax ? formatCurrency(item.tax) : '₹0.00'}
            </td>
            <td className="py-2.5 px-3 text-right font-semibold text-neutral-900">
              {formatCurrency(total)}
            </td>
          </tr>
        );
      });
    };

    return (
      <div
        ref={ref}
        className={`bg-white text-neutral-900 max-w-[850px] mx-auto p-6 sm:p-8 font-sans border border-neutral-200 shadow-sm print:border-none print:shadow-none print:p-0 print:max-w-none ${className}`}
        style={{ colorScheme: 'light' }}
      >
        {/* Top Header: Brand & Document Title */}
        <div className="border-b-2 border-emerald-600 pb-4 mb-5">
          <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
            <div className="flex items-center gap-3">
              {/* Brand logo (bundled asset, so it also renders in the PDF export) */}
              <img
                src={olovelyLogo}
                alt="Olovely Total Suvidha"
                className="w-14 h-14 object-contain rounded-lg border border-neutral-200 bg-white flex-shrink-0"
              />
              <div>
                <h1 className="text-xl sm:text-2xl font-black tracking-tight text-neutral-900 leading-tight">
                  {adminIdentity.businessName.toUpperCase()}
                </h1>
                <p className="text-xs text-neutral-500 font-medium">
                  Hyperlocal Quick Commerce & E-Commerce Platform
                </p>
                <p className="text-[11px] text-emerald-700 font-semibold mt-0.5">
                  {!showSellerDetails || isPlatformOwner ? 'Sold / Billed by: ' : 'Sold by: '}
                  <span className="font-bold">
                    {!showSellerDetails || isPlatformOwner
                      ? adminIdentity.businessName
                      : (orderDetail.sellerDetails?.storeName || billingEntityName)}
                  </span>
                </p>
                {(!showSellerDetails || isPlatformOwner) ? (
                  <>
                    {adminIdentity.address && (
                      <p className="text-[11px] text-neutral-600 mt-0.5">{adminIdentity.address}</p>
                    )}
                    {(adminIdentity.phoneDisplay || adminIdentity.email) && (
                      <p className="text-[11px] text-neutral-600 mt-0.5">
                        {joinContactParts([
                          adminIdentity.phoneDisplay && `Phone: ${adminIdentity.phoneDisplay}`,
                          adminIdentity.email && `Email: ${adminIdentity.email}`,
                        ], ' · ')}
                      </p>
                    )}
                    {adminIdentity.gstin && (
                      <p className="text-[11px] text-neutral-700 font-semibold mt-0.5">
                        GSTIN: <span className="font-mono font-bold">{adminIdentity.gstin}</span>
                      </p>
                    )}
                  </>
                ) : (
                  <>
                    {orderDetail.sellerDetails?.address && (
                      <p className="text-[11px] text-neutral-600 mt-0.5">{orderDetail.sellerDetails.address}</p>
                    )}
                    {(orderDetail.sellerDetails?.phone || orderDetail.sellerDetails?.email) && (
                      <p className="text-[11px] text-neutral-600 mt-0.5">
                        {orderDetail.sellerDetails?.phone && <>Phone: {orderDetail.sellerDetails.phone}</>}
                        {orderDetail.sellerDetails?.phone && orderDetail.sellerDetails?.email && " · "}
                        {orderDetail.sellerDetails?.email && <>Email: {orderDetail.sellerDetails.email}</>}
                      </p>
                    )}
                    {(orderDetail.sellerDetails?.gstin || billingEntityGstin) && (
                      <p className="text-[11px] text-neutral-700 font-semibold mt-0.5">
                        GSTIN: <span className="font-mono font-bold">{orderDetail.sellerDetails?.gstin || billingEntityGstin}</span>
                      </p>
                    )}
                    {orderDetail.sellerDetails?.fssaiLicNo && (
                      <p className="text-[11px] text-neutral-700 font-semibold mt-0.5">
                        FSSAI Lic. No: <span className="font-mono font-bold">{orderDetail.sellerDetails.fssaiLicNo}</span>
                      </p>
                    )}
                  </>
                )}
              </div>
            </div>

            <div className="text-left sm:text-right bg-neutral-50 sm:bg-transparent p-3 sm:p-0 rounded-lg sm:rounded-none w-full sm:w-auto">
              <div className="inline-block px-3 py-1 bg-emerald-100 text-emerald-900 font-black text-xs uppercase tracking-wider rounded border border-emerald-300 mb-1">
                {orderDetail.invoiceChannel === 'QUICK_COMMERCE'
                  ? 'QUICK COMMERCE TAX INVOICE'
                  : orderDetail.invoiceChannel === 'ECOMMERCE'
                    ? 'ECOMMERCE TAX INVOICE'
                    : 'TAX INVOICE'}
              </div>
              <div className="text-xs text-neutral-600">
                <span className="font-semibold text-neutral-800">Invoice #: </span>
                <span className="font-mono font-bold text-neutral-900">
                  {orderDetail.invoiceNumber || (orderDetail.id ? `INV-${orderDetail.id.slice(-8).toUpperCase()}` : 'N/A')}
                </span>
              </div>
              <div className="text-xs text-neutral-600 mt-0.5">
                <span className="font-semibold text-neutral-800">Order ID: </span>
                <span className="font-mono text-neutral-800">{orderDetail.id}</span>
              </div>
              <div className="text-xs text-neutral-600 mt-0.5">
                <span className="font-semibold text-neutral-800">Date: </span>
                <span>{formatDate(orderDetail.orderDate)}</span>
              </div>
            </div>
          </div>
        </div>

        {/* Info Grid: Customer Details, Order Meta, Payment State */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-6 text-xs break-inside-avoid">
          {/* Customer / Delivery Address */}
          <div className="bg-neutral-50 border border-neutral-200 rounded-lg p-3.5">
            <h2 className="font-bold text-neutral-900 uppercase tracking-wider text-[11px] mb-2 text-emerald-800 flex items-center gap-1.5">
              <span>📍</span> Customer & Delivery Details
            </h2>
            <div className="space-y-1 text-neutral-700">
              <p className="font-bold text-sm text-neutral-900">{orderDetail.customerName || 'Valued Customer'}</p>
              {orderDetail.customerPhone && (
                <p className="flex items-center gap-1.5 text-neutral-800 font-medium">
                  <span className="text-neutral-500">Phone:</span> {orderDetail.customerPhone}
                </p>
              )}
              {cleanEmail && (
                <p className="flex items-center gap-1.5 text-neutral-600">
                  <span className="text-neutral-500">Email:</span> {cleanEmail}
                </p>
              )}
              <div className="mt-2 pt-2 border-t border-neutral-200">
                <span className="text-neutral-500 font-semibold block text-[10px] uppercase">Delivery Address:</span>
                <p className="text-neutral-800 font-medium leading-relaxed mt-0.5">
                  {addressInfo.formatted}
                </p>
              </div>
            </div>
          </div>

          {/* Order & Payment Metadata */}
          <div className="bg-neutral-50 border border-neutral-200 rounded-lg p-3.5 flex flex-col justify-between">
            <div>
              <h2 className="font-bold text-neutral-900 uppercase tracking-wider text-[11px] mb-2 text-emerald-800 flex items-center gap-1.5">
                <span>💳</span> Payment & Order Status
              </h2>
              <div className="space-y-1.5 text-neutral-700">
                <div className="flex justify-between items-center py-0.5">
                  <span className="text-neutral-600">Payment Mode:</span>
                  <span className="font-bold text-neutral-900 uppercase tracking-wide">
                    {orderDetail.paymentMethod || 'Online'}
                  </span>
                </div>
                <div className="flex justify-between items-center py-0.5">
                  <span className="text-neutral-600">Payment Status:</span>
                  <span
                    className={`px-2 py-0.5 rounded text-[11px] font-bold ${
                      orderDetail.paymentStatus === 'Paid'
                        ? 'bg-green-100 text-green-800 border border-green-300'
                        : 'bg-amber-100 text-amber-800 border border-amber-300'
                    }`}
                  >
                    {orderDetail.paymentStatus || 'Pending'}
                  </span>
                </div>
                <div className="flex justify-between items-center py-0.5">
                  <span className="text-neutral-600">
                    {orderDetail.invoiceChannel ? 'Fulfillment Status:' : 'Order Status:'}
                  </span>
                  <span className="font-semibold text-neutral-800">{orderDetail.status || 'Received'}</span>
                </div>
                {orderDetail.invoiceChannel && orderDetail.parentStatus && (
                  <div className="flex justify-between items-center py-0.5">
                    <span className="text-neutral-600">Parent Order Status:</span>
                    <span className="font-semibold text-neutral-800">{orderDetail.parentStatus}</span>
                  </div>
                )}
                {orderDetail.orderType && (
                  <div className="flex justify-between items-center py-0.5">
                    <span className="text-neutral-600">Fulfillment Model:</span>
                    <span className="font-semibold text-neutral-800">
                      {isHybrid ? 'Hybrid (QC + E-Commerce)' : orderDetail.orderType === 'QUICK_COMMERCE' ? 'Quick Commerce' : 'E-Commerce'}
                    </span>
                  </div>
                )}
              </div>
            </div>

            <div className="mt-2 pt-2 border-t border-neutral-200 text-[11px] text-neutral-500">
              Delivery Type: <span className="font-semibold text-neutral-700">{orderDetail.deliveryOption || 'Standard Delivery'}</span>
            </div>
          </div>
        </div>

        {/* Product Items Table(s) */}
        <div className="mb-6 space-y-5">
          {/* Quick Commerce Section */}
          {qcItems.length > 0 && (
            <div className="border border-neutral-200 rounded-lg overflow-hidden break-inside-avoid">
              <div className="bg-amber-50 px-3.5 py-2 border-b border-amber-200 flex items-center justify-between">
                <span className="text-xs font-bold text-amber-900 flex items-center gap-1.5">
                  <span>⚡</span> QUICK COMMERCE ITEMS ({qcItems.length})
                </span>
                <span className="text-[10px] text-amber-800 font-medium">
                  Hyperlocal Fast Delivery
                </span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-neutral-100 border-b border-neutral-200 text-[11px] font-bold text-neutral-700 uppercase">
                      <th className="py-2 px-3 text-center w-12">#</th>
                      <th className="py-2 px-3">Product Name</th>
                      <th className="py-2 px-3 text-center w-36">Channel</th>
                      <th className="py-2 px-3 text-center w-16">Qty</th>
                      <th className="py-2 px-3 text-right w-24">Unit Price</th>
                      <th className="py-2 px-3 text-right w-20">Tax</th>
                      <th className="py-2 px-3 text-right w-24">Amount</th>
                    </tr>
                  </thead>
                  <tbody>{renderItemRows(qcItems, 1)}</tbody>
                </table>
              </div>
            </div>
          )}

          {/* E-Commerce Section */}
          {ecomItems.length > 0 && (
            <div className="border border-neutral-200 rounded-lg overflow-hidden break-inside-avoid">
              <div className="bg-blue-50 px-3.5 py-2 border-b border-blue-200 flex items-center justify-between">
                <span className="text-xs font-bold text-blue-900 flex items-center gap-1.5">
                  <span>📦</span> E-COMMERCE ITEMS ({ecomItems.length})
                </span>
                <span className="text-[10px] text-blue-800 font-medium">
                  Standard Courier Delivery
                </span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-neutral-100 border-b border-neutral-200 text-[11px] font-bold text-neutral-700 uppercase">
                      <th className="py-2 px-3 text-center w-12">#</th>
                      <th className="py-2 px-3">Product Name</th>
                      <th className="py-2 px-3 text-center w-36">Channel</th>
                      <th className="py-2 px-3 text-center w-16">Qty</th>
                      <th className="py-2 px-3 text-right w-24">Unit Price</th>
                      <th className="py-2 px-3 text-right w-20">Tax</th>
                      <th className="py-2 px-3 text-right w-24">Amount</th>
                    </tr>
                  </thead>
                  <tbody>{renderItemRows(ecomItems, qcItems.length + 1)}</tbody>
                </table>
              </div>
            </div>
          )}
        </div>

        {/* Totals & Breakdown */}
        <div className="flex flex-col sm:flex-row justify-end mb-6 break-inside-avoid">
          <div className="w-full sm:w-80 border border-neutral-200 rounded-lg p-3.5 bg-neutral-50 text-xs space-y-2">
            <div className="flex justify-between text-neutral-700">
              <span>Items Subtotal:</span>
              <span className="font-semibold text-neutral-900">{formatCurrency(itemsSubtotal)}</span>
            </div>

            {/* Delivery / Shipping Line */}
            <div className="flex justify-between items-center text-neutral-700">
              <span>
                Shipping / Delivery:
                {isFirstOrderFree && (
                  <span className="block text-[10px] text-emerald-600 font-semibold">
                    First Order Free Shipping Applied
                  </span>
                )}
              </span>
              <div className="text-right">
                {isFirstOrderFree ? (
                  <span className="font-bold text-emerald-700">FREE</span>
                ) : shippingCharge === 0 ? (
                  <span className="font-bold text-emerald-700">₹0.00</span>
                ) : (
                  <span className="font-semibold text-neutral-900">{formatCurrency(shippingCharge)}</span>
                )}
                {isFirstOrderFree && normalShipping > 0 && (
                  <span className="block line-through text-[10px] text-neutral-400">
                    {formatCurrency(normalShipping)}
                  </span>
                )}
              </div>
            </div>

            {/* Platform / Handling fee if applicable */}
            {platformFee > 0 && (
              <div className="flex justify-between text-neutral-700">
                <span>Platform / Handling Fee:</span>
                <span className="font-semibold text-neutral-900">{formatCurrency(platformFee)}</span>
              </div>
            )}

            {/* Small cart fee (order-level, platform income) */}
            {smallCartFee > 0 && (
              <div className="flex justify-between text-neutral-700">
                <span>Small Cart Fee:</span>
                <span className="font-semibold text-neutral-900">{formatCurrency(smallCartFee)}</span>
              </div>
            )}

            {/* COD charge (order-level, platform income) */}
            {codCharge > 0 && (
              <div className="flex justify-between text-neutral-700">
                <span>COD Charge:</span>
                <span className="font-semibold text-neutral-900">{formatCurrency(codCharge)}</span>
              </div>
            )}

            {/* Offer & Coupon Discounts if applicable */}
            {offerDiscount > 0 && (
              <div className="flex justify-between text-emerald-700 font-medium">
                <span>Offer Discount (BOGO):</span>
                <span>-{formatCurrency(offerDiscount)}</span>
              </div>
            )}
            {couponOnlyDiscount > 0 && (
              <div className="flex justify-between text-emerald-700 font-medium">
                <span>
                  Coupon Discount {orderDetail.couponCode ? `(${orderDetail.couponCode})` : ''}:
                </span>
                <span>-{formatCurrency(couponOnlyDiscount)}</span>
              </div>
            )}

            {tipAmount > 0 && (
              <div className="flex justify-between text-neutral-700">
                <span>Delivery Partner Tip:</span>
                <span className="font-semibold text-neutral-900">{formatCurrency(tipAmount)}</span>
              </div>
            )}

            {giftPackagingFee > 0 && (
              <div className="flex justify-between text-neutral-700">
                <span>Gift Packaging:</span>
                <span className="font-semibold text-neutral-900">{formatCurrency(giftPackagingFee)}</span>
              </div>
            )}

            {/* Tax is already included in immutable item prices. */}
            {taxAmount > 0 && (
              <div className="flex justify-between text-neutral-700">
                <span>GST included in item prices:</span>
                <span className="font-semibold text-neutral-900">{formatCurrency(taxAmount)}</span>
              </div>
            )}

            {/* Grand Total */}
            <div className="pt-2 border-t-2 border-neutral-300 flex justify-between items-center text-sm font-black text-neutral-900">
              <span className="uppercase tracking-wide text-xs">Grand Total:</span>
              <span className="text-base text-emerald-800">{formatCurrency(computedGrandTotal)}</span>
            </div>
          </div>
        </div>

        {/* Professional Footer */}
        <div className="border-t border-neutral-200 pt-4 text-center text-[11px] text-neutral-500 break-inside-avoid">
          <p className="font-semibold text-neutral-700">Thank you for ordering with Olovely Total Suvidha!</p>
          <p className="mt-0.5">
            This is an authoritative computer-generated tax invoice. No physical signature is required.
          </p>
          {(supportContact.email || supportContact.phoneDisplay) && (
            <p className="text-[10px] text-neutral-400 mt-1">
              Questions? Contact support:{' '}
              {joinContactParts([
                supportContact.email,
                supportContact.phoneDisplay && `Helpline: ${supportContact.phoneDisplay}`,
              ])}
            </p>
          )}
        </div>
      </div>
    );
  }
);

SellerInvoice.displayName = 'SellerInvoice';
export default SellerInvoice;
