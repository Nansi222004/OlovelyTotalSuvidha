import React from 'react';
import type { ShippingLabelData } from '../../../services/api/orderService';
import { formatDeliveryAddress } from '../../../utils/addressUtils';
import { BarcodeGraphic } from '../../admin/components/BarcodeLabel';
import { useShowSellerDetails } from '../../../hooks/useShowSellerDetails';
import { useAppSettings } from '../../../context/AppSettingsContext';
import { getAdminPrintIdentity } from '../../../utils/supportContact';

export interface ThermalShippingLabel4x6Props {
  label: ShippingLabelData;
  className?: string;
}

export const ThermalShippingLabel4x6 = React.forwardRef<HTMLDivElement, ThermalShippingLabel4x6Props>(
  ({ label, className = '' }, ref) => {
    const showSellerDetails = useShowSellerDetails();
    const { settings } = useAppSettings();
    const adminIdentity = getAdminPrintIdentity(settings);
    const isQc = label.channel === 'QUICK_COMMERCE' || label.type === 'INTERNAL_THERMAL';
    const isPlatformPickup =
      label.isPlatformPickup !== undefined
        ? Boolean(label.isPlatformPickup)
        : /platform|olovely total suvidha/i.test(String(label.pickupStoreName || ''));
    const showAdminDispatch = !showSellerDetails || isPlatformPickup;
    const deliveryAddr = label.deliveryAddress || {};
    const addressInfo = formatDeliveryAddress(deliveryAddr);
    const city = deliveryAddr.city || adminIdentity.city || '';
    const state = deliveryAddr.state || '';
    const pincode = deliveryAddr.pincode || adminIdentity.pincode || '';
    const landmark = deliveryAddr.landmark || '';
    const rawAddress = deliveryAddr.address || addressInfo.cleanAddress || addressInfo.formatted;
    const isCod = Boolean(label.isCod && label.codAmount && label.codAmount > 0);

    const formatDate = (dateString?: string) => {
      if (!dateString) return 'N/A';
      const date = new Date(dateString);
      if (isNaN(date.getTime())) return dateString;
      return date.toLocaleDateString('en-IN', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      });
    };

    if (!isQc) {
      // Ecommerce Courier Label View
      if (!label.available || !label.labelUrl) {
        return (
          <div
            ref={ref}
            className={`thermal-4x6-document bg-white text-black p-4 border border-black font-sans ${className}`}
            style={{ width: '4in', minHeight: '6in', boxSizing: 'border-box' }}
          >
            <div className="text-center border-b-2 border-black pb-2 mb-3">
              <div className="text-base font-black tracking-tight uppercase">{adminIdentity.businessName}</div>
              <div className="text-[8pt] font-bold uppercase tracking-wider">ECOMMERCE SHIPPING LABEL</div>
            </div>

            <div className="border border-black p-3 mb-4 text-center">
              <div className="text-2xl mb-1">⏳</div>
              <div className="font-bold text-[9pt] uppercase text-black mb-1">
                Official Courier Label Pending
              </div>
              <p className="text-[7.5pt] text-gray-700 leading-normal">
                {label.reason ||
                  'The courier shipping label is currently pending generation. It will be available once the carrier confirms pickup and assigns the official AWB.'}
              </p>
            </div>

            <div className="border border-black p-2 text-[7.5pt] space-y-1">
              <div><strong>Carrier:</strong> {label.carrier || 'Shiprocket Courier'}</div>
              <div><strong>Order #:</strong> {label.orderNumber}</div>
              <div><strong>Package:</strong> {label.packageIndex} of {label.totalPackages}</div>
              {label.awbNumber && <div><strong>AWB:</strong> {label.awbNumber}</div>}
              <div><strong>Recipient:</strong> {label.customerName}</div>
              <div><strong>Destination:</strong> {city} ({pincode})</div>
            </div>
          </div>
        );
      }

      // If official courier label URL is available
      return (
        <div
          ref={ref}
          className={`thermal-4x6-document bg-white text-black p-2 font-sans ${className}`}
          style={{ width: '4in', minHeight: '6in', boxSizing: 'border-box' }}
        >
          <div className="text-center border-b border-black pb-1 mb-2">
            <div className="text-xs font-bold uppercase">Official Courier Shipping Label</div>
            <div className="text-[7pt] text-gray-600">AWB: {label.awbNumber} • Courier: {label.carrier}</div>
            <a
              href={label.labelUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="print:hidden inline-block mt-1 text-[10px] font-semibold text-blue-600 underline"
            >
              Open / Download PDF Label
            </a>
          </div>
          <iframe
            src={label.labelUrl}
            title={`Courier Label ${label.awbNumber}`}
            className="w-full border-none"
            style={{ width: '100%', height: '5.5in' }}
          />
        </div>
      );
    }

    // Quick Commerce Internal Local Delivery Thermal Label (4x6 format for XP-460B)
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
          padding: '3mm 6mm', // safe margin: thermal printers clip the outer edge of a 4in label
          margin: '0 auto',
          fontSize: '9pt',
          lineHeight: '1.25',
          color: '#000000',
          backgroundColor: '#ffffff',
          boxSizing: 'border-box',
        }}
      >
        {/* Top Header */}
        <div className="flex justify-between items-center border-b-2 border-black pb-1.5 mb-1.5">
          <div>
            <div className="text-sm font-black tracking-tight leading-tight uppercase">
              {adminIdentity.businessName}
            </div>
            {(adminIdentity.phoneDisplay || adminIdentity.email) && (
              <div className="text-[6.5pt] font-semibold text-gray-700 leading-tight">
                {adminIdentity.phoneDisplay || adminIdentity.email}
              </div>
            )}
          </div>
          <div className="text-right">
            <div className="text-[7.5pt] font-black uppercase border border-black px-1.5 py-0.5 inline-block">
              ⚡ QUICK COMMERCE
            </div>
            <div className="text-[6.5pt] font-bold mt-0.5">
              PKG {label.packageIndex} OF {label.totalPackages}
            </div>
          </div>
        </div>

        {/* Large COD / Prepaid Prominent Banner */}
        <div className="mb-1.5">
          {isCod ? (
            <div className="bg-black text-white text-center py-1 px-1.5 font-black uppercase text-[10pt] tracking-wide border-2 border-black">
              ★ COLLECT COD: ₹{Number(label.codAmount || 0).toFixed(2)} ★
            </div>
          ) : (
            <div className="border-2 border-black text-black text-center py-1 px-1.5 font-black uppercase text-[9.5pt] tracking-wide">
              ✓ PREPAID ORDER — DO NOT COLLECT CASH
            </div>
          )}
        </div>

        {/* Deliver To Customer Box */}
        <div className="border-2 border-black p-1.5 mb-1.5">
          <div className="text-[6.5pt] font-black uppercase tracking-wider border-b border-black pb-0.5 mb-1 text-gray-700">
            DELIVER TO CUSTOMER
          </div>
          <div className="text-[10.5pt] font-black leading-tight uppercase">
            {label.customerName || 'Valued Customer'}
          </div>
          {label.customerPhone && (
            <div className="text-[9pt] font-bold font-mono mt-0.5">
              📞 {label.customerPhone}
            </div>
          )}
          <div className="text-[8pt] font-medium leading-snug mt-1 border-t border-gray-300 pt-1">
            {rawAddress && <div>{rawAddress}</div>}
            {landmark && (
              <div className="text-[7.5pt] italic">Landmark: {landmark}</div>
            )}
            <div className="flex flex-wrap items-center justify-between gap-1 mt-0.5">
              <span>
                {city}
                {state ? `, ${state}` : ''}
              </span>
              {pincode && (
                <span className="font-mono font-black text-[8.5pt] border border-black px-1.5 py-0.2">
                  PIN: {pincode}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Dispatch / Admin & Rider Routing Info */}
        <div className="grid grid-cols-2 gap-1.5 border border-black p-1.5 mb-1.5 text-[7pt]">
          {/* Dispatch / Admin or Pickup Store */}
          <div className="border-r border-gray-400 pr-1">
            <div className="font-bold uppercase tracking-wider text-[6.5pt] border-b border-gray-300 pb-0.5 mb-0.5">
              {showAdminDispatch ? 'Dispatched By (Admin)' : 'Pickup Store'}
            </div>
            <div className="font-bold text-[7.5pt] leading-tight truncate">
              {showAdminDispatch ? adminIdentity.businessName : (label.pickupStoreName || adminIdentity.businessName)}
            </div>
            <div className="text-[6.5pt] text-gray-700 mt-0.5 line-clamp-2">
              {showAdminDispatch
                ? (adminIdentity.address || [adminIdentity.city, adminIdentity.state, adminIdentity.pincode].filter(Boolean).join(', '))
                : (label.pickupAddress || adminIdentity.address)}
            </div>
            {showAdminDispatch && adminIdentity.phoneDisplay && (
              <div className="font-mono text-[6.5pt] mt-0.5">
                Ph: {adminIdentity.phoneDisplay}
              </div>
            )}
          </div>

          {/* Rider / Delivery Info */}
          <div className="pl-1">
            <div className="font-bold uppercase tracking-wider text-[6.5pt] border-b border-gray-300 pb-0.5 mb-0.5">
              Routing / Delivery
            </div>
            <div>
              <strong>Mode:</strong> <span className="font-bold uppercase">{label.deliveryOption || 'Standard'}</span>
            </div>
            <div>
              <strong>Rider:</strong>{' '}
              <span className="font-semibold">
                {label.deliveryBoy?.name ? label.deliveryBoy.name : 'Pending Rider Assignment'}
              </span>
            </div>
            {label.deliveryBoy?.mobile && (
              <div className="font-mono text-[6.5pt]">
                Ph: {label.deliveryBoy.mobile}
              </div>
            )}
          </div>
        </div>

        {/* Item Packing Checklist */}
        <div className="border border-black mb-1.5 text-[7pt]">
          <div className="bg-gray-100 font-bold uppercase px-1.5 py-0.5 border-b border-black text-[6.5pt] flex justify-between">
            <span>Package Contents ({label.itemCount || label.items.length} Units)</span>
            <span>Check</span>
          </div>
          <div className="p-1 space-y-0.5">
            {label.items.map((it, idx) => (
              <div key={idx} className="flex justify-between items-center text-[7pt] leading-tight border-b border-gray-200 pb-0.5 last:border-b-0">
                <span className="truncate pr-1">
                  <strong>{it.quantity}x</strong> {it.productName}
                  {it.variant && it.variant !== 'Default' && it.variant !== 'N/A' ? ` (${it.variant})` : ''}
                </span>
                <span className="inline-block w-3 h-3 border border-black text-center font-mono text-[6pt]"></span>
              </div>
            ))}
          </div>
        </div>

        {/* Scannable Code 128 Barcode for XP-460B (203 DPI optimized) */}
        <div className="text-center pt-1 border-t-2 border-black">
          <div className="mx-auto" style={{ maxWidth: '88%' }}>
            <BarcodeGraphic value={label.barcodeValue || label.orderNumber} height={34} />
          </div>
          <div className="font-mono text-[8pt] font-black tracking-widest mt-0.5">
            *{label.barcodeValue || label.orderNumber}*
          </div>
          <div className="text-[6pt] text-gray-600 uppercase font-semibold mt-0.5">
            Date: {formatDate(label.orderDate)} • Order ID: {label.orderNumber}
          </div>
        </div>
      </div>
    );
  }
);
