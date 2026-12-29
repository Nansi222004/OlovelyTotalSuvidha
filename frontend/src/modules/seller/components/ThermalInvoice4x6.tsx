import React from 'react';
import type { OrderDetail, OrderItem } from '../../../services/api/orderService';
import { formatDeliveryAddress } from '../../../utils/addressUtils';
import { BarcodeGraphic } from '../../admin/components/BarcodeLabel';
import { useShowSellerDetails } from '../../../hooks/useShowSellerDetails';
import { useAppSettings } from '../../../context/AppSettingsContext';
import { getAdminPrintIdentity, joinContactParts } from '../../../utils/supportContact';

export interface ThermalInvoice4x6Props {
  orderDetail: OrderDetail;
  channel?: 'QUICK_COMMERCE' | 'ECOMMERCE';
  className?: string;
}

export const ThermalInvoice4x6 = React.forwardRef<HTMLDivElement, ThermalInvoice4x6Props>(
  ({ orderDetail, channel, className = '' }, ref) => {
    const showSellerDetails = useShowSellerDetails();
    const { settings } = useAppSettings();
    const adminIdentity = getAdminPrintIdentity(settings);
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

    // Filter items by requested channel if specified
    const items = (orderDetail.items || []).filter((item) => {
      if (!channel) return true;
      const isQc =
        item.productType === 'QUICK_COMMERCE' ||
        item.fulfillmentType === 'LOCAL_DELIVERY' ||
        (orderDetail.orderType === 'QUICK_COMMERCE' && item.productType !== 'ECOMMERCE');
      return channel === 'QUICK_COMMERCE' ? isQc : !isQc;
    });

    // Check seller / platform identity
    const isPlatformOwner = items.some(
      (it) => it.ownerType === 'PLATFORM' || (!it.soldBy || it.soldBy === 'N/A')
    );
    const defaultStoreName = isPlatformOwner
      ? 'Olovely Total Suvidha (Platform Central)'
      : 'Olovely Partner Store';
    const sellerStoreName = items[0]?.soldBy && items[0].soldBy !== 'N/A'
      ? items[0].soldBy
      : defaultStoreName;
    const seller = orderDetail.sellerDetails;
    const useAdminDetails = !showSellerDetails || isPlatformOwner;
    const billingEntityName = useAdminDetails
      ? adminIdentity.businessName
      : (seller?.storeName || items[0]?.billingEntityName || sellerStoreName);
    const billingEntityGstin = useAdminDetails
      ? (adminIdentity.gstin || (isPlatformOwner ? (seller?.gstin || items[0]?.billingEntityGstin) : undefined))
      : (seller?.gstin || items[0]?.billingEntityGstin);
    const sellerAddress = useAdminDetails
      ? (adminIdentity.address || (isPlatformOwner ? (seller?.address || '') : ''))
      : (seller?.address || '');
    const sellerPhone = useAdminDetails
      ? (adminIdentity.phoneDisplay || (isPlatformOwner ? (seller?.phone || '') : ''))
      : (seller?.phone || '');
    const sellerEmail = useAdminDetails ? adminIdentity.email : '';

    // Subtotal and tax calculations
    const itemsSubtotal = items.reduce(
      (sum, it) => sum + (it.subtotal || (it.price * (it.qty || 1))),
      0
    );

    // Multi-seller & shipping scoping
    const isMultiSeller = Boolean(
      orderDetail.orderSubtotal &&
      itemsSubtotal > 0 &&
      orderDetail.orderSubtotal > itemsSubtotal + 0.01
    );

    const isScopedChannel = Boolean(
      orderDetail.invoiceChannel ||
      isMultiSeller ||
      (channel && (channel as string) !== 'ALL')
    );

    const sellerGroupShipping = (orderDetail.fulfillmentGroups || []).reduce(
      (sum, g) => sum + (g.shippingFee || 0),
      0
    );
    const shippingCharge = orderDetail.invoiceChannel
      ? (orderDetail.shipping || 0)
      : isMultiSeller
      ? sellerGroupShipping
      : (channel && (channel as string) !== 'ALL')
      ? (orderDetail.fulfillmentGroups || [])
          .filter((g: any) =>
            channel === 'QUICK_COMMERCE'
              ? g.fulfillmentType === 'LOCAL_DELIVERY'
              : g.fulfillmentType === 'COURIER_SHIPPING' || g.fulfillmentType === 'THIRD_PARTY_API'
          )
          .reduce((sum: number, g: any) => sum + (g.shippingFee || 0), 0)
      : (orderDetail.shipping !== undefined ? orderDetail.shipping : 0);

    const scopedPromoDiscount = Number(
      items.reduce((sum, it) => sum + Math.max(0, Number(it.promotion?.promoDiscount) || 0), 0).toFixed(2)
    );
    const platformFee = isScopedChannel ? 0 : (orderDetail.platformFee || 0);
    const smallCartFee = isScopedChannel ? 0 : Math.max(0, Number(orderDetail.smallCartFee) || 0);
    const codCharge = isScopedChannel ? 0 : Math.max(0, Number((orderDetail as any).codCharge) || 0);
    const tipAmount = isScopedChannel ? 0 : Math.max(0, Number(orderDetail.tipAmount) || 0);
    const giftPackagingFee = isScopedChannel ? 0 : Math.max(0, Number(orderDetail.giftPackagingFee) || 0);
    const discount = isScopedChannel ? scopedPromoDiscount : (orderDetail.discount || 0);
    const offerDiscount = isScopedChannel
      ? scopedPromoDiscount
      : Math.min(discount, Math.max(0, Number(orderDetail.promotionDiscount) || 0));
    const couponOnlyDiscount = Math.max(0, Number((discount - offerDiscount).toFixed(2)));

    const grandTotal = isScopedChannel
      ? Math.max(0, itemsSubtotal + shippingCharge - discount)
      : (orderDetail.orderGrandTotal || orderDetail.grandTotal || (
          itemsSubtotal + shippingCharge + platformFee + smallCartFee + codCharge + tipAmount + giftPackagingFee - discount
        ));

    // Courier AWB & carrier (for Ecommerce / Shiprocket orders)
    const courierGroups = (orderDetail.fulfillmentGroups || []).filter(
      (g: any) =>
        (g.fulfillmentType === 'COURIER_SHIPPING' || g.fulfillmentType === 'THIRD_PARTY_API') &&
        g.status !== 'Cancelled'
    );
    const activeCourierGroup = courierGroups.find((g: any) => {
      const awb = String(g.shippingDetails?.awbNumber || g.shippingDetails?.trackingNumber || '').trim();
      return Boolean(awb && awb !== 'N/A' && !awb.startsWith('SR-PENDING-'));
    }) || courierGroups[0];
    const rawAwb = channel === 'QUICK_COMMERCE'
      ? ''
      : String(
          activeCourierGroup?.shippingDetails?.awbNumber ||
          activeCourierGroup?.shippingDetails?.trackingNumber ||
          (orderDetail.orderType !== 'QUICK_COMMERCE' ? orderDetail.trackingNumber : '') ||
          ''
        ).trim();
    const displayAwb = rawAwb && rawAwb !== 'N/A' && !rawAwb.startsWith('SR-PENDING-') ? rawAwb : '';
    const displayCarrier = channel === 'QUICK_COMMERCE'
      ? ''
      : String(activeCourierGroup?.shippingDetails?.carrier || '').trim();

    // Determine document type: Tax Invoice (if delivered & paid or invoiceEnabled) vs Packing Slip / Bill
    const isDeliveredOrCompleted =
      orderDetail.status === 'Delivered' ||
      orderDetail.fulfillmentStatus === 'Delivered' ||
      orderDetail.parentStatus === 'Delivered';
    const isPaymentCompleted =
      orderDetail.paymentStatus === 'Paid' ||
      orderDetail.paymentStatus === 'PAID';
    const isFormalInvoice = Boolean(
      (orderDetail as any).invoiceEnabled ||
      (isDeliveredOrCompleted && isPaymentCompleted)
    );

    const docTitle = isFormalInvoice
      ? (channel === 'QUICK_COMMERCE'
          ? 'TAX INVOICE (QUICK COMMERCE)'
          : channel === 'ECOMMERCE'
          ? 'TAX INVOICE (ECOMMERCE)'
          : 'TAX INVOICE')
      : (channel === 'QUICK_COMMERCE'
          ? 'PACKING SLIP / BILL (QC)'
          : channel === 'ECOMMERCE'
          ? 'PACKING SLIP / BILL (ECOM)'
          : 'PACKING SLIP / BILL');

    const channelSuffix = channel === 'QUICK_COMMERCE' ? '-QC' : channel === 'ECOMMERCE' ? '-ECOM' : '';
    const invoiceNum = orderDetail.invoiceNumber || `INV-${orderDetail.id.slice(-8).toUpperCase()}${channelSuffix}`;

    return (
      <div
        ref={ref}
        className={`thermal-4x6-document bg-white text-black font-sans box-border ${className}`}
        style={{
          width: '4in',
          minHeight: '5.75in',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          // Thermal printers (e.g. XP-460B) cannot print the outer few mm of a 4in label and the
          // label often sits slightly off-centre, so keep a wide safe margin on the left/right.
          padding: '3mm 6mm',
          margin: '0 auto',
          fontSize: '8.5pt',
          lineHeight: '1.18',
          color: '#000000',
          backgroundColor: '#ffffff',
          boxSizing: 'border-box',
          overflowWrap: 'anywhere',
        }}
      >
        {/* Header: Brand & Document Heading */}
        <div className="text-center border-b-2 border-black pb-1 mb-1.5">
          <div className="text-[13.5pt] font-black tracking-tight uppercase leading-tight">
            {adminIdentity.businessName}
          </div>
          <div className="text-[8.5pt] uppercase tracking-wider font-semibold">
            {docTitle}
          </div>
          <div className="text-[7.5pt]">
            Your Trusted Hyperlocal & E-Commerce Partner
          </div>
        </div>

        {/* Metadata Grid: Invoice & Order */}
        {/* One fact per line: long IDs next to the date pushed the date off the label edge */}
        <div className="border border-black p-1 mb-1.5 text-[8pt] space-y-0.5">
          <div style={{ wordBreak: 'break-all' }}>
            <strong className="uppercase">Doc #:</strong>{' '}
            <span className="font-mono font-bold">{invoiceNum}</span>
          </div>
          <div style={{ wordBreak: 'break-all' }}>
            <strong className="uppercase">Order ID:</strong>{' '}
            <span className="font-mono">{orderDetail.orderNumber || orderDetail.id}</span>
          </div>
          <div className="flex justify-between gap-2 border-t border-gray-400 pt-0.5">
            <span>
              <strong>Date:</strong> {formatDate(orderDetail.orderDate)}
            </span>
            <span className="text-right">
              <strong>Pay:</strong>{' '}
              <span className="font-bold uppercase">
                {orderDetail.paymentMethod || 'Prepaid'}{' '}
                ({orderDetail.paymentStatus === 'Paid'
                  ? 'PAID'
                  : String(orderDetail.paymentMethod || '').toUpperCase() === 'COD'
                  ? 'COD'
                  : 'PENDING'})
              </span>
            </span>
          </div>
          {displayAwb && (
            <div className="border-t border-black pt-0.5 flex justify-between items-center gap-2">
              <span style={{ wordBreak: 'break-all' }}>
                <strong className="uppercase">AWB:</strong>{' '}
                <span className="font-mono font-black text-[9.5pt]">{displayAwb}</span>
              </span>
              {displayCarrier && (
                <span className="text-right font-semibold">{displayCarrier}</span>
              )}
            </div>
          )}
        </div>

        {/* Seller & Customer Information Side-by-Side */}
        <div className="grid grid-cols-2 gap-1.5 border border-black p-1 mb-1.5 text-[8pt]">
          {/* Seller / Admin Billing Entity */}
          <div className="border-r border-gray-400 pr-1">
            <div className="font-bold uppercase tracking-wider border-b border-gray-300 pb-0.5 mb-0.5 text-[8.5pt]">
              {useAdminDetails ? 'Sold / Billed By' : 'Sold By (Seller)'}
            </div>
            <div className="font-bold text-[9.5pt]">{billingEntityName}</div>
            {billingEntityGstin && (
              <div>
                GSTIN: <span className="font-mono font-bold">{billingEntityGstin}</span>
              </div>
            )}
            {sellerAddress && <div className="text-gray-700 leading-tight">{sellerAddress}</div>}
            {sellerPhone && <div>Ph: {sellerPhone}</div>}
            {sellerEmail && <div>Email: {sellerEmail}</div>}
          </div>

          {/* Customer / Delivery Details */}
          <div className="pl-1">
            <div className="font-bold uppercase tracking-wider border-b border-gray-300 pb-0.5 mb-0.5 text-[8.5pt]">
              Customer (Ship To)
            </div>
            <div className="font-bold text-[9.5pt]">{orderDetail.customerName || 'Customer'}</div>
            {orderDetail.customerPhone && (
              <div>Phone: {orderDetail.customerPhone}</div>
            )}
            <div className="leading-tight mt-0.5 line-clamp-3">
              {addressInfo.formatted}
            </div>
          </div>
        </div>

        {/* Itemized Products Table */}
        <div className="border border-black mb-1.5">
          {/* Fixed layout + explicit column widths so the price columns can never push past the edge */}
          <table className="w-full text-left text-[8pt] border-collapse" style={{ tableLayout: 'fixed' }}>
            <colgroup>
              <col style={{ width: '6%' }} />
              <col />
              <col style={{ width: '9%' }} />
              <col style={{ width: '19%' }} />
              <col style={{ width: '20%' }} />
            </colgroup>
            <thead>
              <tr className="border-b border-black bg-gray-100 font-bold uppercase text-[7pt]">
                <th className="py-0.5 px-0.5 text-center">#</th>
                <th className="py-0.5 px-0.5">Item</th>
                <th className="py-0.5 px-0.5 text-center">Qty</th>
                <th className="py-0.5 px-0.5 text-right">Price</th>
                <th className="py-0.5 px-0.5 text-right">Total</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item, idx) => {
                const qty = item.qty || 1;
                const price = item.price || 0;
                const total = item.subtotal || price * qty;
                const isWholesale = Boolean(item.isWholesale);

                return (
                  <tr
                    key={item.id || idx}
                    className="border-b border-gray-300 last:border-b-0"
                    style={{ pageBreakInside: 'avoid' }}
                  >
                    <td className="py-0.5 px-0.5 text-center font-mono text-[8pt] align-top">
                      {idx + 1}
                    </td>
                    <td className="py-0.5 px-0.5 align-top">
                      <div className="font-semibold leading-tight">{item.product}</div>
                      <div className="text-[7.5pt] text-gray-700 flex flex-wrap gap-1">
                        {item.unit && item.unit !== 'N/A' && <span>Var: {item.unit}</span>}
                        {isWholesale && (
                          <span className="font-bold uppercase">[Wholesale]</span>
                        )}
                        {(item.promotion?.freeQuantity || 0) > 0 && (
                          <span className="font-bold">[{item.promotion?.freeQuantity} FREE -₹{(item.promotion?.promoDiscount || 0).toFixed(2)}]</span>
                        )}
                      </div>
                    </td>
                    <td className="py-0.5 px-0.5 text-center font-bold align-top">
                      {qty}
                    </td>
                    <td className="py-0.5 px-0.5 text-right font-mono align-top">
                      {formatCurrency(price)}
                    </td>
                    <td className="py-0.5 px-0.5 text-right font-mono font-bold align-top">
                      {formatCurrency(total)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Summary Totals Box */}
        <div className="border border-black p-1 mb-1.5 text-[8.5pt]">
          <div className="flex justify-between py-0.5">
            <span>Items Subtotal:</span>
            <span className="font-mono">{formatCurrency(itemsSubtotal)}</span>
          </div>
          {shippingCharge > 0 && (
            <div className="flex justify-between py-0.5">
              <span>Delivery / Shipping Fee:</span>
              <span className="font-mono">{formatCurrency(shippingCharge)}</span>
            </div>
          )}
          {platformFee > 0 && (
            <div className="flex justify-between py-0.5">
              <span>Platform Fee:</span>
              <span className="font-mono">{formatCurrency(platformFee)}</span>
            </div>
          )}
          {smallCartFee > 0 && (
            <div className="flex justify-between py-0.5">
              <span>Small Cart Fee:</span>
              <span className="font-mono">{formatCurrency(smallCartFee)}</span>
            </div>
          )}
          {codCharge > 0 && (
            <div className="flex justify-between py-0.5">
              <span>COD Charge:</span>
              <span className="font-mono">{formatCurrency(codCharge)}</span>
            </div>
          )}
          {giftPackagingFee > 0 && (
            <div className="flex justify-between py-0.5">
              <span>Gift Packaging:</span>
              <span className="font-mono">{formatCurrency(giftPackagingFee)}</span>
            </div>
          )}
          {tipAmount > 0 && (
            <div className="flex justify-between py-0.5">
              <span>Delivery Tip:</span>
              <span className="font-mono">{formatCurrency(tipAmount)}</span>
            </div>
          )}
          {offerDiscount > 0 && (
            <div className="flex justify-between py-0.5">
              <span>Offer Discount (BOGO):</span>
              <span className="font-mono">-{formatCurrency(offerDiscount)}</span>
            </div>
          )}
          {couponOnlyDiscount > 0 && (
            <div className="flex justify-between py-0.5">
              <span>Coupon{orderDetail.couponCode ? ` (${orderDetail.couponCode})` : ''}:</span>
              <span className="font-mono">-{formatCurrency(couponOnlyDiscount)}</span>
            </div>
          )}
          <div className="flex justify-between py-0.5 border-t border-black mt-0.5 font-bold text-[10pt]">
            <span className="uppercase">Final Total:</span>
            <span className="font-mono">{formatCurrency(grandTotal)}</span>
          </div>
          <div className="text-[7pt] text-gray-600 text-right">
            *All taxes included under applicable GST laws
          </div>
        </div>

        {/* Barcode & Footer: Fast Scanning on XP-460B */}
        <div className="text-center pt-1 border-t border-black">
          <div className="mx-auto" style={{ maxWidth: '85%' }}>
            <BarcodeGraphic value={displayAwb || orderDetail.orderNumber || orderDetail.id} height={28} />
          </div>
          <div className="font-mono text-[8pt] font-bold tracking-wider mt-0.5">
            *{displayAwb || orderDetail.orderNumber || orderDetail.id}*
          </div>
          {displayAwb && (
            <div className="text-[7pt] font-bold uppercase tracking-wide">
              AWB: {displayAwb} • Order: {orderDetail.orderNumber || orderDetail.id}
            </div>
          )}
          <div className="text-[7pt] text-gray-700 mt-0.5 uppercase font-semibold">
            Thank you for shopping on {adminIdentity.businessName}!
          </div>
          <div className="text-[6.5pt] text-gray-500 leading-tight">
            {joinContactParts([
              adminIdentity.phoneDisplay && `Support: ${adminIdentity.phoneDisplay}`,
              adminIdentity.email,
              'Returns valid as per policy',
            ], ' · ')}
          </div>
        </div>
      </div>
    );
  }
);
