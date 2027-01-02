import { useState, useEffect } from 'react';
import { useToast } from '../../../context/ToastContext';
import { getAppSettings, updateAppSettings, AppSettings } from '../../../services/api/admin/adminSettingsService';
import { motion } from 'framer-motion';

interface CodChannelSectionProps {
    title: string;
    subtitle: string;
    allowCodLabel: string;
    allowCod: boolean;
    onAllowCodChange: (val: boolean) => void;
    chargeEnabled: boolean;
    onChargeEnabledChange: (val: boolean) => void;
    chargeType: 'FIXED' | 'PERCENTAGE';
    onChargeTypeChange: (val: 'FIXED' | 'PERCENTAGE') => void;
    chargeValue: number;
    onChargeValueChange: (val: number) => void;
    chargeMin: number;
    onChargeMinChange: (val: number) => void;
    chargeMax: number;
    onChargeMaxChange: (val: number) => void;
    previewValue: number;
    onPreviewValueChange: (val: number) => void;
    exampleItemLabel: string;
    valueHelpPercentage: string;
    valueHelpFixed: string;
    footerNote: string;
}

function CodChannelSection({
    title,
    subtitle,
    allowCodLabel,
    allowCod,
    onAllowCodChange,
    chargeEnabled,
    onChargeEnabledChange,
    chargeType,
    onChargeTypeChange,
    chargeValue,
    onChargeValueChange,
    chargeMin,
    onChargeMinChange,
    chargeMax,
    onChargeMaxChange,
    previewValue,
    onPreviewValueChange,
    exampleItemLabel,
    valueHelpPercentage,
    valueHelpFixed,
    footerNote,
}: CodChannelSectionProps) {
    const value = Math.max(0, previewValue || 0);
    let previewCharge = chargeType === 'PERCENTAGE' ? (value * chargeValue) / 100 : chargeValue;
    if (chargeMin > 0) previewCharge = Math.max(previewCharge, chargeMin);
    if (chargeMax > 0) previewCharge = Math.min(previewCharge, chargeMax);
    previewCharge = Math.round(previewCharge * 100) / 100;

    return (
        <div className="rounded-xl border border-neutral-200 bg-neutral-50/60 p-5 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-neutral-200 pb-4">
                <div>
                    <div className="flex items-center gap-2">
                        <h3 className="text-base font-semibold text-gray-900">{title}</h3>
                        <span className={`px-2 py-0.5 text-[11px] font-bold rounded-full ${
                            allowCod ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'
                        }`}>
                            {allowCod ? 'COD ON' : 'COD OFF'}
                        </span>
                    </div>
                    <p className="text-xs text-gray-500 mt-0.5">{subtitle}</p>
                </div>

                <div className="flex items-center gap-3 self-start sm:self-auto">
                    <span className="text-xs font-medium text-gray-700">{allowCodLabel}</span>
                    <label className="relative inline-flex items-center cursor-pointer select-none">
                        <input
                            type="checkbox"
                            checked={allowCod}
                            onChange={(e) => onAllowCodChange(e.target.checked)}
                            className="sr-only peer"
                        />
                        <div className="w-11 h-6 bg-gray-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-green-600"></div>
                    </label>
                </div>
            </div>

            <div className="flex items-center justify-between">
                <div>
                    <h4 className="text-sm font-semibold text-gray-900">COD charge</h4>
                    <p className="text-xs text-gray-500">
                        Extra charge added when customers choose Cash on Delivery. Never charged on prepaid or fully wallet-paid orders.
                    </p>
                </div>
                <label className="relative inline-flex items-center cursor-pointer select-none">
                    <input
                        type="checkbox"
                        checked={chargeEnabled}
                        onChange={(e) => onChargeEnabledChange(e.target.checked)}
                        className="sr-only peer"
                    />
                    <div className="w-11 h-6 bg-gray-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-green-600"></div>
                </label>
            </div>

            {chargeEnabled && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                    <div className="md:col-span-2">
                        <label className="block text-sm font-medium text-gray-700 mb-1">COD charge type</label>
                        <div className="inline-flex items-center gap-1 bg-neutral-100 p-1 rounded-lg">
                            <button
                                type="button"
                                onClick={() => onChargeTypeChange('FIXED')}
                                className={`px-3 py-1.5 text-sm font-medium rounded-md transition-all ${chargeType === 'FIXED' ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}
                            >
                                Fixed amount
                            </button>
                            <button
                                type="button"
                                onClick={() => onChargeTypeChange('PERCENTAGE')}
                                className={`px-3 py-1.5 text-sm font-medium rounded-md transition-all ${chargeType === 'PERCENTAGE' ? 'bg-white text-green-700 shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}
                            >
                                % of order value
                            </button>
                        </div>
                    </div>

                    <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">
                            {chargeType === 'PERCENTAGE' ? 'COD charge (%)' : 'COD charge (₹)'}
                        </label>
                        <div className="relative">
                            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500">{chargeType === 'PERCENTAGE' ? '%' : '₹'}</span>
                            <input
                                type="number"
                                min="0"
                                max={chargeType === 'PERCENTAGE' ? 100 : undefined}
                                step={chargeType === 'PERCENTAGE' ? '0.1' : '1'}
                                value={chargeValue === 0 ? '' : chargeValue}
                                onChange={(e) => onChargeValueChange(e.target.value === '' ? 0 : Number(e.target.value))}
                                className="w-full pl-8 pr-4 py-2 border border-gray-300 rounded-lg bg-white focus:ring-green-500 focus:border-green-500"
                                placeholder={chargeType === 'PERCENTAGE' ? 'e.g. 2' : 'e.g. 50'}
                            />
                        </div>
                        <p className="mt-1 text-xs text-gray-500">
                            {chargeType === 'PERCENTAGE' ? valueHelpPercentage : valueHelpFixed}
                        </p>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                        <div>
                            <label className="block text-sm font-medium text-gray-700 mb-1">Minimum (₹)</label>
                            <input
                                type="number"
                                min="0"
                                value={chargeMin === 0 ? '' : chargeMin}
                                onChange={(e) => onChargeMinChange(e.target.value === '' ? 0 : Number(e.target.value))}
                                className="w-full px-3 py-2 border border-gray-300 rounded-lg bg-white focus:ring-green-500 focus:border-green-500"
                                placeholder="None"
                            />
                        </div>
                        <div>
                            <label className="block text-sm font-medium text-gray-700 mb-1">Maximum (₹)</label>
                            <input
                                type="number"
                                min="0"
                                value={chargeMax === 0 ? '' : chargeMax}
                                onChange={(e) => onChargeMaxChange(e.target.value === '' ? 0 : Number(e.target.value))}
                                className="w-full px-3 py-2 border border-gray-300 rounded-lg bg-white focus:ring-green-500 focus:border-green-500"
                                placeholder="None"
                            />
                        </div>
                        <p className="col-span-2 -mt-1 text-xs text-gray-500">Limits on the COD charge. Empty = no limit.</p>
                    </div>

                    <div className="md:col-span-2 rounded-lg border border-neutral-200 bg-white p-4 text-sm">
                        <div className="flex flex-wrap items-center gap-2">
                            <span className="font-medium text-gray-800">{exampleItemLabel} ₹</span>
                            <input
                                type="number"
                                min="0"
                                value={previewValue}
                                onChange={(e) => onPreviewValueChange(e.target.value === '' ? 0 : Number(e.target.value))}
                                className="w-24 px-2 py-1 border border-gray-300 rounded-md text-sm"
                            />
                            <span className="font-medium text-gray-800">→ COD charge</span>
                            <span className="font-semibold text-green-700">₹{previewCharge}</span>
                        </div>
                        <p className="mt-2 text-[11px] text-gray-500">{footerNote}</p>
                    </div>
                </div>
            )}
        </div>
    );
}

export default function AdminBillingSettings() {
    const { showToast } = useToast();
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [settings, setSettings] = useState<AppSettings | null>(null);

    // Form State
    const [platformFee, setPlatformFee] = useState<number>(0);
    const [globalCommissionRate, setGlobalCommissionRate] = useState<number>(10);
    const [freeDeliveryThreshold, setFreeDeliveryThreshold] = useState<number>(0);
    const [minimumOrderValue, setMinimumOrderValue] = useState<number>(0);
    const [deliveryCharges, setDeliveryCharges] = useState<number>(0);
    const [firstOrderFreeShippingEnabled, setFirstOrderFreeShippingEnabled] = useState<boolean>(false);
    // Small cart fee (Quick Commerce) and courier (Shiprocket) shipping
    const [smallCartFeeEnabled, setSmallCartFeeEnabled] = useState<boolean>(false);
    const [smallCartFee, setSmallCartFee] = useState<number>(0);
    const [ecommerceShippingFee, setEcommerceShippingFee] = useState<number>(40);
    const [ecommerceFreeShippingThreshold, setEcommerceFreeShippingThreshold] = useState<number>(0);
    const [ecommerceShippingEnabled, setEcommerceShippingEnabled] = useState<boolean>(true);
    // E-Commerce COD (availability + charge)
    const [ecomCodAllowed, setEcomCodAllowed] = useState<boolean>(true);
    const [codChargeEnabled, setCodChargeEnabled] = useState<boolean>(false);
    const [codChargeType, setCodChargeType] = useState<'FIXED' | 'PERCENTAGE'>('FIXED');
    const [codChargeValue, setCodChargeValue] = useState<number>(0);
    const [codChargeMin, setCodChargeMin] = useState<number>(0);
    const [codChargeMax, setCodChargeMax] = useState<number>(0);
    const [codPreviewValue, setCodPreviewValue] = useState<number>(500);
    // Quick Commerce COD (availability + charge)
    const [qcCodAllowed, setQcCodAllowed] = useState<boolean>(true);
    const [qcCodChargeEnabled, setQcCodChargeEnabled] = useState<boolean>(false);
    const [qcCodChargeType, setQcCodChargeType] = useState<'FIXED' | 'PERCENTAGE'>('FIXED');
    const [qcCodChargeValue, setQcCodChargeValue] = useState<number>(0);
    const [qcCodChargeMin, setQcCodChargeMin] = useState<number>(0);
    const [qcCodChargeMax, setQcCodChargeMax] = useState<number>(0);
    const [qcCodPreviewValue, setQcCodPreviewValue] = useState<number>(500);

    // Distance Based Config
    const [isDistanceBased, setIsDistanceBased] = useState(false);
    const [baseCharge, setBaseCharge] = useState<number>(0);
    const [baseDistance, setBaseDistance] = useState<number>(0);
    const [kmRate, setKmRate] = useState<number>(0);
    // Delivery partner pay (own base distance, independent of the customer's)
    const [deliveryBoyBaseCharge, setDeliveryBoyBaseCharge] = useState<number>(0);
    const [deliveryBoyBaseDistance, setDeliveryBoyBaseDistance] = useState<number>(0);
    const [deliveryBoyKmRate, setDeliveryBoyKmRate] = useState<number>(0);
    const [previewKm, setPreviewKm] = useState<number>(5);
    const [googleMapsKey, setGoogleMapsKey] = useState<string>('');

    // Feature Flags
    const [showSellerDetails, setShowSellerDetails] = useState<boolean>(true);

    useEffect(() => {
        fetchSettings();
    }, []);

    const fetchSettings = async () => {
        try {
            setLoading(true);
            const response = await getAppSettings();
            if (response && response.success && response.data) {
                const data = response.data;
                setSettings(data);

                // Initialize State
                setPlatformFee(data.platformFee || 0);
                setGlobalCommissionRate(data.globalCommissionRate ?? 10);
                setFreeDeliveryThreshold(data.freeDeliveryThreshold || 0);
                setMinimumOrderValue(data.minimumOrderValue || 0);
                setDeliveryCharges(data.deliveryCharges || 0);
                setFirstOrderFreeShippingEnabled(data.firstOrderFreeShippingEnabled ?? false);
                setSmallCartFeeEnabled(data.smallCartFeeEnabled ?? false);
                setSmallCartFee(data.smallCartFee || 0);
                setEcommerceShippingFee(data.ecommerceShippingFee ?? 40);
                setEcommerceFreeShippingThreshold(data.ecommerceFreeShippingThreshold || 0);
                setEcommerceShippingEnabled(data.ecommerceShippingEnabled !== false);
                const legacyCod = data.paymentMethods?.cod !== false;
                setEcomCodAllowed(data.codAvailability?.ecommerce !== undefined ? data.codAvailability.ecommerce !== false : legacyCod);
                setQcCodAllowed(data.codAvailability?.quickCommerce !== undefined ? data.codAvailability.quickCommerce !== false : legacyCod);

                setCodChargeEnabled(data.codChargeConfig?.enabled === true);
                setCodChargeType(data.codChargeConfig?.type === 'PERCENTAGE' ? 'PERCENTAGE' : 'FIXED');
                setCodChargeValue(data.codChargeConfig?.value || 0);
                setCodChargeMin(data.codChargeConfig?.minCharge || 0);
                setCodChargeMax(data.codChargeConfig?.maxCharge || 0);

                setQcCodChargeEnabled(data.quickCommerceCodChargeConfig?.enabled === true);
                setQcCodChargeType(data.quickCommerceCodChargeConfig?.type === 'PERCENTAGE' ? 'PERCENTAGE' : 'FIXED');
                setQcCodChargeValue(data.quickCommerceCodChargeConfig?.value || 0);
                setQcCodChargeMin(data.quickCommerceCodChargeConfig?.minCharge || 0);
                setQcCodChargeMax(data.quickCommerceCodChargeConfig?.maxCharge || 0);

                if (data.deliveryConfig) {
                    setIsDistanceBased(data.deliveryConfig.isDistanceBased || false);
                    setBaseCharge(data.deliveryConfig.baseCharge || 0);
                    setBaseDistance(data.deliveryConfig.baseDistance || 0);
                    setKmRate(data.deliveryConfig.kmRate || 0);
                    setDeliveryBoyBaseCharge(data.deliveryConfig.deliveryBoyBaseCharge || 0);
                    setDeliveryBoyBaseDistance(data.deliveryConfig.deliveryBoyBaseDistance || 0);
                    setDeliveryBoyKmRate(data.deliveryConfig.deliveryBoyKmRate || 0);
                    setGoogleMapsKey(data.deliveryConfig.googleMapsKey || import.meta.env.VITE_GOOGLE_MAPS_API_KEY || '');
                } else {
                    // If no config exists, try to pre-fill from env
                    setGoogleMapsKey(import.meta.env.VITE_GOOGLE_MAPS_API_KEY || '');
                }

                if (data.features) {
                    setShowSellerDetails(data.features.showSellerDetails ?? true);
                }
            }
        } catch (error: any) {
            console.error(error);
            showToast(error.message || 'Failed to fetch settings', 'error');
        } finally {
            setLoading(false);
        }
    };

    const validateCodBlock = (
        label: string,
        enabled: boolean,
        type: 'FIXED' | 'PERCENTAGE',
        value: number,
        min: number,
        max: number,
    ): string | null => {
        if (!enabled) return null;
        if (value <= 0 && min <= 0) return `Enter a ${label} charge greater than 0, or turn ${label} charges off.`;
        if (type === 'PERCENTAGE' && value > 100) return `${label} charge percentage cannot exceed 100%.`;
        if (min > 0 && max > 0 && min > max) return `Minimum ${label} charge cannot be more than the maximum.`;
        return null;
    };

    const validateCourierCharges = (): string | null => {
        return (
            validateCodBlock('E-Commerce COD', codChargeEnabled, codChargeType, codChargeValue, codChargeMin, codChargeMax) ||
            validateCodBlock('Quick Commerce COD', qcCodChargeEnabled, qcCodChargeType, qcCodChargeValue, qcCodChargeMin, qcCodChargeMax)
        );
    };

    const handleSave = async () => {
        const chargeError = validateCourierCharges();
        if (chargeError) {
            showToast(chargeError, 'error');
            return;
        }
        if (!Number.isFinite(globalCommissionRate) || globalCommissionRate < 0 || globalCommissionRate > 100) {
            showToast('Global Commission Rate must be between 0% and 100%.', 'error');
            return;
        }
        try {
            setSaving(true);

            const updatePayload: any = {
                platformFee,
                globalCommissionRate,
                freeDeliveryThreshold,
                minimumOrderValue,
                deliveryCharges,
                firstOrderFreeShippingEnabled,
                smallCartFeeEnabled,
                smallCartFee,
                ecommerceShippingFee,
                ecommerceFreeShippingThreshold,
                ecommerceShippingEnabled,
                codAvailability: {
                    quickCommerce: qcCodAllowed,
                    ecommerce: ecomCodAllowed,
                },
                codChargeConfig: {
                    enabled: codChargeEnabled,
                    type: codChargeType,
                    value: codChargeValue,
                    minCharge: codChargeMin,
                    maxCharge: codChargeMax,
                },
                quickCommerceCodChargeConfig: {
                    enabled: qcCodChargeEnabled,
                    type: qcCodChargeType,
                    value: qcCodChargeValue,
                    minCharge: qcCodChargeMin,
                    maxCharge: qcCodChargeMax,
                },
                deliveryConfig: {
                    isDistanceBased,
                    baseCharge,
                    baseDistance,
                    kmRate,
                    deliveryBoyBaseCharge,
                    deliveryBoyBaseDistance,
                    deliveryBoyKmRate,
                    googleMapsKey
                },
                features: {
                    ...(settings?.features || {
                        sellerRegistration: true,
                        productApproval: true,
                        orderTracking: true,
                        wallet: true,
                        coupons: true,
                    }),
                    showSellerDetails: showSellerDetails
                }
            };

            const response = await updateAppSettings(updatePayload);
            if (response.success) {
                showToast('Billing settings updated successfully');
                setSettings(response.data);
                window.dispatchEvent(new CustomEvent('appSettingsUpdated'));
            } else {
                showToast('Failed to update settings', 'error');
            }
        } catch (error: any) {
            console.error(error);
            showToast(error.response?.data?.message || 'Error updating settings', 'error');
        } finally {
            setSaving(false);
        }
    };

    const handleToggleFirstOrderFreeShipping = async (enabled: boolean) => {
        setFirstOrderFreeShippingEnabled(enabled);
        try {
            const response = await updateAppSettings({ firstOrderFreeShippingEnabled: enabled });
            if (response && response.success) {
                showToast(`First Order Free Shipping ${enabled ? 'enabled' : 'disabled'} successfully`, 'success');
                window.dispatchEvent(new CustomEvent('appSettingsUpdated'));
            } else {
                setFirstOrderFreeShippingEnabled(!enabled);
                showToast(response?.message || 'Failed to update free shipping setting', 'error');
            }
        } catch (error: any) {
            setFirstOrderFreeShippingEnabled(!enabled);
            showToast(error.response?.data?.message || 'Failed to update free shipping setting', 'error');
        }
    };

    if (loading) {
        return (
            <div className="flex items-center justify-center p-12">
                <div className="w-8 h-8 border-4 border-green-600 border-t-transparent rounded-full animate-spin"></div>
            </div>
        );
    }

    return (
        <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            className="max-w-4xl mx-auto"
        >
            <div className="flex justify-between items-center mb-6">
                <div>
                    <h1 className="text-2xl font-bold text-gray-900">Billing & Charges</h1>
                    <p className="text-sm text-gray-500">Manage delivery fees, platform charges, and thresholds.</p>
                </div>
                <button
                    onClick={handleSave}
                    disabled={saving}
                    className="px-6 py-2.5 bg-green-600 text-white rounded-lg font-medium hover:bg-green-700 transition-colors flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                    {saving ? (
                        <>
                            <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin"></div>
                            Saving...
                        </>
                    ) : (
                        'Save Changes'
                    )}
                </button>
            </div>

            <div className="space-y-6">
                {/* General Billing Section */}
                <div className="bg-white rounded-xl shadow-sm border border-neutral-200 p-6">
                    <h2 className="text-lg font-semibold text-gray-900 mb-4 pb-2 border-b">General Charges</h2>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                        <div>
                            <label className="block text-sm font-medium text-gray-700 mb-1">
                                Platform/Handling Fee (₹)
                            </label>
                            <div className="relative">
                                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500">₹</span>
                                <input
                                    type="number"
                                    min="0"
                                    value={platformFee === 0 ? '' : platformFee}
                                    onChange={(e) => setPlatformFee(e.target.value === '' ? 0 : Number(e.target.value))}
                                    className="w-full pl-8 pr-4 py-2 border border-gray-300 rounded-lg focus:ring-green-500 focus:border-green-500"
                                    placeholder="e.g. 2"
                                />
                            </div>
                            <p className="mt-1 text-xs text-gray-500">Added to every order as handling charge.</p>
                        </div>

                        <div>
                            <label className="block text-sm font-medium text-gray-700 mb-1">
                                Global Commission Rate (%)
                            </label>
                            <div className="relative">
                                <input
                                    type="number"
                                    min="0"
                                    max="100"
                                    step="0.01"
                                    value={globalCommissionRate}
                                    onChange={(e) => {
                                        const val = e.target.value === '' ? 0 : Number(e.target.value);
                                        setGlobalCommissionRate(Number.isFinite(val) ? val : 0);
                                    }}
                                    className="w-full pl-4 pr-8 py-2 border border-gray-300 rounded-lg focus:ring-green-500 focus:border-green-500"
                                    placeholder="e.g. 10"
                                />
                                <span className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500">%</span>
                            </div>
                            <p className="mt-1 text-xs text-gray-500">Fallback commission used when a seller has no seller-specific or category-specific commission &gt; 0.</p>
                        </div>

                        <div>
                            <label className="block text-sm font-medium text-gray-700 mb-1">
                                Free Delivery Threshold (₹)
                            </label>
                            <div className="relative">
                                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500">₹</span>
                                <input
                                    type="number"
                                    min="0"
                                    value={freeDeliveryThreshold === 0 ? '' : freeDeliveryThreshold}
                                    onChange={(e) => setFreeDeliveryThreshold(e.target.value === '' ? 0 : Number(e.target.value))}
                                    className="w-full pl-8 pr-4 py-2 border border-gray-300 rounded-lg focus:ring-green-500 focus:border-green-500"
                                    placeholder="e.g. 499"
                                />
                            </div>
                            <p className="mt-1 text-xs text-gray-500">Orders above this amount will have free delivery.</p>
                        </div>

                        <div>
                            <label className="block text-sm font-medium text-gray-700 mb-1">
                                {smallCartFeeEnabled ? 'Small Cart Threshold (₹)' : 'Minimum Order Value (₹)'}
                            </label>
                            <div className="relative">
                                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500">₹</span>
                                <input
                                    type="number"
                                    min="0"
                                    value={minimumOrderValue === 0 ? '' : minimumOrderValue}
                                    onChange={(e) => setMinimumOrderValue(e.target.value === '' ? 0 : Number(e.target.value))}
                                    className="w-full pl-8 pr-4 py-2 border border-gray-300 rounded-lg focus:ring-green-500 focus:border-green-500"
                                    placeholder="e.g. 99"
                                />
                            </div>
                            <p className="mt-1 text-xs text-gray-500">
                                {smallCartFeeEnabled
                                    ? 'Quick Commerce items below this amount pay the small cart fee. Orders are never blocked. Set 0 to disable.'
                                    : 'Cart subtotal must reach this amount before an order can be placed. Set 0 to disable.'}
                            </p>
                        </div>

                        {/* Small cart fee: allow small orders but charge a fee instead of blocking them */}
                        <div>
                            <label className="block text-sm font-medium text-gray-700 mb-1">Small Cart Fee (₹)</label>
                            <label className="flex items-center gap-2 mb-2 text-sm text-gray-700 cursor-pointer">
                                <input
                                    type="checkbox"
                                    checked={smallCartFeeEnabled}
                                    onChange={(e) => setSmallCartFeeEnabled(e.target.checked)}
                                    className="w-4 h-4 accent-green-600"
                                />
                                Allow small orders with a fee (instead of blocking them)
                            </label>
                            <div className="relative">
                                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500">₹</span>
                                <input
                                    type="number"
                                    min="0"
                                    disabled={!smallCartFeeEnabled}
                                    value={smallCartFee === 0 ? '' : smallCartFee}
                                    onChange={(e) => setSmallCartFee(e.target.value === '' ? 0 : Number(e.target.value))}
                                    className="w-full pl-8 pr-4 py-2 border border-gray-300 rounded-lg focus:ring-green-500 focus:border-green-500 disabled:bg-gray-100 disabled:text-gray-400"
                                    placeholder="e.g. 40"
                                />
                            </div>
                            <p className="mt-1 text-xs text-gray-500">
                                {smallCartFeeEnabled && smallCartFee > 0 && minimumOrderValue > 0
                                    ? `Example: Quick Commerce cart of ₹20 → customer pays ₹${smallCartFee} small cart fee. ₹${minimumOrderValue} or more → no fee. Courier-only orders never pay it.`
                                    : 'Applies only to Quick Commerce items. Courier (Shiprocket) orders never pay it.'}
                            </p>
                        </div>
                    </div>
                </div>

                {/* Shipping & COD Charges (courier / Shiprocket items) */}
                <div className="bg-white rounded-xl shadow-sm border border-neutral-200 p-6">
                    <h2 className="text-lg font-semibold text-gray-900 mb-1">Shipping &amp; COD Charges</h2>
                    <p className="text-sm text-gray-500 mb-4 pb-2 border-b">
                        What customers pay for courier (E-Commerce / Shiprocket) items. Quick Commerce delivery is set in Delivery Configuration below.
                        Charges are fixed on each order when it is placed: changing them here never changes existing orders.
                    </p>

                    {/* Shipping charge */}
                    <div className="flex items-center justify-between mb-4">
                        <div>
                            <h3 className="text-sm font-semibold text-gray-900">Courier shipping charge</h3>
                            <p className="text-xs text-gray-500">Off = courier shipping is free for customers (the platform pays Shiprocket).</p>
                        </div>
                        <label className="relative inline-flex items-center cursor-pointer select-none">
                            <input
                                type="checkbox"
                                checked={ecommerceShippingEnabled}
                                onChange={(e) => setEcommerceShippingEnabled(e.target.checked)}
                                className="sr-only peer"
                            />
                            <div className="w-11 h-6 bg-gray-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-green-600"></div>
                        </label>
                    </div>

                    {ecommerceShippingEnabled && (
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mb-6">
                            <div>
                                <label className="block text-sm font-medium text-gray-700 mb-1">Shipping charge (₹)</label>
                                <div className="relative">
                                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500">₹</span>
                                    <input
                                        type="number"
                                        min="0"
                                        value={ecommerceShippingFee}
                                        onChange={(e) => setEcommerceShippingFee(e.target.value === '' ? 0 : Number(e.target.value))}
                                        className="w-full pl-8 pr-4 py-2 border border-gray-300 rounded-lg focus:ring-green-500 focus:border-green-500"
                                        placeholder="e.g. 90"
                                    />
                                </div>
                                <p className="mt-1 text-xs text-gray-500">Flat amount the customer pays for courier delivery, once per order.</p>
                            </div>

                            <div>
                                <label className="block text-sm font-medium text-gray-700 mb-1">Free shipping above (₹)</label>
                                <div className="relative">
                                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500">₹</span>
                                    <input
                                        type="number"
                                        min="0"
                                        value={ecommerceFreeShippingThreshold === 0 ? '' : ecommerceFreeShippingThreshold}
                                        onChange={(e) => setEcommerceFreeShippingThreshold(e.target.value === '' ? 0 : Number(e.target.value))}
                                        className="w-full pl-8 pr-4 py-2 border border-gray-300 rounded-lg focus:ring-green-500 focus:border-green-500"
                                        placeholder="e.g. 499"
                                    />
                                </div>
                                <p className="mt-1 text-xs text-gray-500">
                                    {ecommerceFreeShippingThreshold > 0
                                        ? `Courier shipping is free when courier items total ₹${ecommerceFreeShippingThreshold} or more.`
                                        : 'Empty / 0 = uses the Free Delivery Threshold above (whole cart).'}
                                </p>
                            </div>
                        </div>
                    )}

                    {/* Quick Commerce COD & E-Commerce COD */}
                    <div className="border-t pt-5 space-y-5">
                        <CodChannelSection
                            title="Quick Commerce COD"
                            subtitle="Controls Cash on Delivery availability and COD fee for local/hyperlocal Quick Commerce items."
                            allowCodLabel="Allow COD"
                            allowCod={qcCodAllowed}
                            onAllowCodChange={setQcCodAllowed}
                            chargeEnabled={qcCodChargeEnabled}
                            onChargeEnabledChange={setQcCodChargeEnabled}
                            chargeType={qcCodChargeType}
                            onChargeTypeChange={setQcCodChargeType}
                            chargeValue={qcCodChargeValue}
                            onChargeValueChange={setQcCodChargeValue}
                            chargeMin={qcCodChargeMin}
                            onChargeMinChange={setQcCodChargeMin}
                            chargeMax={qcCodChargeMax}
                            onChargeMaxChange={setQcCodChargeMax}
                            previewValue={qcCodPreviewValue}
                            onPreviewValueChange={setQcCodPreviewValue}
                            exampleItemLabel="Example: COD order with Quick Commerce items worth"
                            valueHelpPercentage="Percent of the Quick Commerce items' value (before coupons)."
                            valueHelpFixed="Same amount on every Quick Commerce COD order."
                            footerNote="Collected by the local delivery partner and kept separate from Shiprocket courier settlements."
                        />

                        <CodChannelSection
                            title="E-Commerce COD"
                            subtitle="Controls Cash on Delivery availability and COD fee for Shiprocket courier items."
                            allowCodLabel="Allow COD"
                            allowCod={ecomCodAllowed}
                            onAllowCodChange={setEcomCodAllowed}
                            chargeEnabled={codChargeEnabled}
                            onChargeEnabledChange={setCodChargeEnabled}
                            chargeType={codChargeType}
                            onChargeTypeChange={setCodChargeType}
                            chargeValue={codChargeValue}
                            onChargeValueChange={setCodChargeValue}
                            chargeMin={codChargeMin}
                            onChargeMinChange={setCodChargeMin}
                            chargeMax={codChargeMax}
                            onChargeMaxChange={setCodChargeMax}
                            previewValue={codPreviewValue}
                            onPreviewValueChange={setCodPreviewValue}
                            exampleItemLabel="Example: COD order with courier items worth"
                            valueHelpPercentage="Percent of the courier items' value (before coupons)."
                            valueHelpFixed="Same amount on every courier COD order."
                            footerNote="Shiprocket's COD fee depends on the courier and the COD amount: check your Shiprocket rate card, and the shipping cost recovery on each order's details page. The COD charge only covers the COD fee: set the shipping charge to cover freight."
                        />
                    </div>
                </div>

                {/* First Order Free Shipping Section */}
                <div className="bg-white rounded-xl shadow-sm border border-neutral-200 p-6">
                    <div className="flex items-center justify-between">
                        <div>
                            <div className="flex items-center gap-2">
                                <h2 className="text-lg font-semibold text-gray-900">FREE SHIPPING FOR FIRST ORDER</h2>
                                <span className={`px-2 py-0.5 text-xs font-semibold rounded-full ${
                                    firstOrderFreeShippingEnabled ? 'bg-green-100 text-green-700' : 'bg-neutral-100 text-neutral-600'
                                }`}>
                                    {firstOrderFreeShippingEnabled ? 'ON' : 'OFF'}
                                </span>
                            </div>
                            <p className="mt-1 text-sm text-gray-500">
                                Give new customers free shipping on their first eligible order.
                            </p>
                        </div>
                        <label className="relative inline-flex items-center cursor-pointer">
                            <input
                                type="checkbox"
                                checked={firstOrderFreeShippingEnabled}
                                onChange={(e) => handleToggleFirstOrderFreeShipping(e.target.checked)}
                                className="sr-only peer"
                            />
                            <div className="w-11 h-6 bg-gray-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-green-600"></div>
                        </label>
                    </div>
                </div>

                {/* Delivery Configuration Section */}
                <div className="bg-white rounded-xl shadow-sm border border-neutral-200 p-6">
                    <div className="flex justify-between items-start mb-6 pb-2 border-b">
                        <div>
                            <h2 className="text-lg font-semibold text-gray-900">Delivery Configuration</h2>
                            <p className="text-sm text-gray-500">Choose between fixed or distance-based pricing</p>
                        </div>

                        <div className="flex items-center gap-2 bg-neutral-100 p-1 rounded-lg">
                            <button
                                onClick={() => setIsDistanceBased(false)}
                                className={`px-3 py-1.5 text-sm font-medium rounded-md transition-all ${!isDistanceBased ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-700'
                                    }`}
                            >
                                Fixed Price
                            </button>
                            <button
                                onClick={() => setIsDistanceBased(true)}
                                className={`px-3 py-1.5 text-sm font-medium rounded-md transition-all ${isDistanceBased ? 'bg-white text-green-700 shadow-sm' : 'text-gray-500 hover:text-gray-700'
                                    }`}
                            >
                                Distance Based
                            </button>
                        </div>
                    </div>

                    {!isDistanceBased ? (
                        <motion.div
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            className="max-w-md"
                        >
                            <label className="block text-sm font-medium text-gray-700 mb-1">
                                Fixed Delivery Charge (₹)
                            </label>
                            <div className="relative">
                                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500">₹</span>
                                <input
                                    type="number"
                                    min="0"
                                    value={deliveryCharges === 0 ? '' : deliveryCharges}
                                    onChange={(e) => setDeliveryCharges(e.target.value === '' ? 0 : Number(e.target.value))}
                                    className="w-full pl-8 pr-4 py-2 border border-gray-300 rounded-lg focus:ring-green-500 focus:border-green-500"
                                    placeholder="e.g. 40"
                                />
                            </div>
                            <p className="mt-1 text-xs text-gray-500">Flat fee charged for all deliveries below threshold.</p>
                        </motion.div>
                    ) : (
                        <motion.div
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            className="grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-6"
                        >
                            <div className="md:col-span-2 -mb-2">
                                <h3 className="text-sm font-semibold text-gray-900">Customer delivery charge</h3>
                                <p className="text-xs text-gray-500">What the customer pays for Instant delivery.</p>
                            </div>

                            <div>
                                <label className="block text-sm font-medium text-gray-700 mb-1">
                                    Base Charge (₹)
                                </label>
                                <div className="relative">
                                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500">₹</span>
                                    <input
                                        type="number"
                                        min="0"
                                        value={baseCharge === 0 ? '' : baseCharge}
                                        onChange={(e) => setBaseCharge(e.target.value === '' ? 0 : Number(e.target.value))}
                                        className="w-full pl-8 pr-4 py-2 border border-gray-300 rounded-lg focus:ring-green-500 focus:border-green-500"
                                        placeholder="0"
                                    />
                                </div>
                                <p className="mt-1 text-xs text-gray-500">Min charge for first X kms.</p>
                            </div>

                            <div>
                                <label className="block text-sm font-medium text-gray-700 mb-1">
                                    Base Distance (km)
                                </label>
                                <div className="relative">
                                    <input
                                        type="number"
                                        min="0"
                                        step="0.5"
                                        value={baseDistance === 0 ? '' : baseDistance}
                                        onChange={(e) => setBaseDistance(e.target.value === '' ? 0 : Number(e.target.value))}
                                        className="w-full pl-4 pr-10 py-2 border border-gray-300 rounded-lg focus:ring-green-500 focus:border-green-500"
                                        placeholder="0"
                                    />
                                    <span className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500">km</span>
                                </div>
                                <p className="mt-1 text-xs text-gray-500">Distance covered in base charge.</p>
                            </div>

                            <div>
                                <label className="block text-sm font-medium text-gray-700 mb-1">
                                    Extra per km Charge (₹)
                                </label>
                                <div className="relative">
                                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500">₹</span>
                                    <input
                                        type="number"
                                        min="0"
                                        value={kmRate === 0 ? '' : kmRate}
                                        onChange={(e) => setKmRate(e.target.value === '' ? 0 : Number(e.target.value))}
                                        className="w-full pl-8 pr-4 py-2 border border-gray-300 rounded-lg focus:ring-green-500 focus:border-green-500"
                                        placeholder="0"
                                    />
                                </div>
                                <p className="mt-1 text-xs text-gray-500">Charged for every km after base distance. Each started km counts as a full km (e.g. 1.2 km with a 1 km base = 1 extra km).</p>
                            </div>

                            <div className="md:col-span-2 border-t pt-5 -mb-2">
                                <h3 className="text-sm font-semibold text-gray-900">Delivery partner pay</h3>
                                <p className="text-xs text-gray-500">
                                    What the delivery partner earns per delivery, paid by the platform. Has its own base distance.
                                </p>
                            </div>

                            <div>
                                <label className="block text-sm font-medium text-gray-700 mb-1">
                                    Delivery Boy Base Pay (₹)
                                </label>
                                <div className="relative">
                                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500">₹</span>
                                    <input
                                        type="number"
                                        min="0"
                                        value={deliveryBoyBaseCharge === 0 ? '' : deliveryBoyBaseCharge}
                                        onChange={(e) => setDeliveryBoyBaseCharge(e.target.value === '' ? 0 : Number(e.target.value))}
                                        className="w-full pl-8 pr-4 py-2 border border-gray-300 rounded-lg focus:ring-green-500 focus:border-green-500"
                                        placeholder="0"
                                    />
                                </div>
                                <p className="mt-1 text-xs text-gray-500">Fixed pay for the partner's first X km.</p>
                            </div>

                            <div>
                                <label className="block text-sm font-medium text-gray-700 mb-1">
                                    Delivery Boy Base Distance (km)
                                </label>
                                <div className="relative">
                                    <input
                                        type="number"
                                        min="0"
                                        step="0.5"
                                        value={deliveryBoyBaseDistance === 0 ? '' : deliveryBoyBaseDistance}
                                        onChange={(e) => setDeliveryBoyBaseDistance(e.target.value === '' ? 0 : Number(e.target.value))}
                                        className="w-full pl-4 pr-10 py-2 border border-gray-300 rounded-lg focus:ring-green-500 focus:border-green-500"
                                        placeholder="0"
                                    />
                                    <span className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500">km</span>
                                </div>
                                <p className="mt-1 text-xs text-gray-500">Distance covered by the base pay.</p>
                            </div>

                            <div>
                                <label className="block text-sm font-medium text-gray-700 mb-1">
                                    Delivery Boy Extra per km (₹)
                                </label>
                                <div className="relative">
                                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500">₹</span>
                                    <input
                                        type="number"
                                        min="0"
                                        value={deliveryBoyKmRate === 0 ? '' : deliveryBoyKmRate}
                                        onChange={(e) => setDeliveryBoyKmRate(e.target.value === '' ? 0 : Number(e.target.value))}
                                        className="w-full pl-8 pr-4 py-2 border border-gray-300 rounded-lg focus:ring-green-500 focus:border-green-500"
                                        placeholder="0"
                                    />
                                </div>
                                <p className="mt-1 text-xs text-gray-500">
                                    Paid for every km after the partner's base distance
                                    {deliveryBoyBaseCharge === 0 && deliveryBoyBaseDistance === 0 ? ' (with no base set: per km for the whole ride)' : ''}.
                                    {' '}Each started km counts as a full km.
                                </p>
                            </div>

                            {/* Live example: what each side pays/earns for a ride of N km */}
                            {(() => {
                                const km = Math.max(0, previewKm || 0);
                                // Same rule as the server (backend riderPayService): every started km beyond
                                // the base distance is a full km; the distance is rounded to the metre first.
                                const billableKm = (d: number, base: number) => {
                                    const extra = Math.round((Math.max(0, d) - Math.max(0, base)) * 1000) / 1000;
                                    return extra > 0 ? Math.ceil(extra) : 0;
                                };
                                const customerFee = Math.ceil(
                                    Math.round((baseCharge + billableKm(km, baseDistance) * kmRate) * 100) / 100
                                );
                                const partnerConfigured = deliveryBoyBaseCharge > 0 || deliveryBoyKmRate > 0;
                                const partnerPay = Math.round(
                                    (deliveryBoyBaseCharge + billableKm(km, deliveryBoyBaseDistance) * deliveryBoyKmRate) * 100
                                ) / 100;
                                const platform = Math.round((customerFee - partnerPay) * 100) / 100;
                                return (
                                    <div className="md:col-span-2 rounded-lg border border-neutral-200 bg-neutral-50 p-4 text-sm">
                                        <div className="flex flex-wrap items-center gap-2 mb-2">
                                            <span className="font-medium text-gray-800">Example for a ride of</span>
                                            <input
                                                type="number"
                                                min="0"
                                                step="0.1"
                                                value={previewKm}
                                                onChange={(e) => setPreviewKm(e.target.value === '' ? 0 : Number(e.target.value))}
                                                className="w-20 px-2 py-1 border border-gray-300 rounded-md text-sm"
                                            />
                                            <span className="font-medium text-gray-800">km (road distance)</span>
                                        </div>
                                        {partnerConfigured ? (
                                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                                                <div>
                                                    <p className="text-xs text-gray-500">Customer pays</p>
                                                    <p className="font-semibold text-gray-900">₹{customerFee}</p>
                                                </div>
                                                <div>
                                                    <p className="text-xs text-gray-500">Partner earns</p>
                                                    <p className="font-semibold text-gray-900">₹{partnerPay}</p>
                                                </div>
                                                <div>
                                                    <p className="text-xs text-gray-500">Platform keeps</p>
                                                    <p className={`font-semibold ${platform < 0 ? 'text-red-600' : 'text-green-700'}`}>
                                                        {platform < 0 ? '−' : ''}₹{Math.abs(platform)}
                                                    </p>
                                                </div>
                                            </div>
                                        ) : (
                                            <p className="text-xs text-gray-600">
                                                No partner pay set: partners get their % commission of the order value instead.
                                            </p>
                                        )}
                                        {partnerConfigured && platform < 0 && (
                                            <p className="mt-2 text-xs text-red-600">
                                                The platform pays more to the partner than the customer pays for this distance.
                                            </p>
                                        )}
                                        <p className="mt-2 text-[11px] text-gray-500">
                                            On free-delivery orders the customer pays ₹0 and the platform pays the full partner amount.
                                        </p>
                                    </div>
                                );
                            })()}
                        </motion.div>
                    )}
                </div>

                {/* Display & Visibility Settings Section */}
                <div className="bg-white rounded-xl shadow-sm border border-neutral-200 p-6">
                    <h2 className="text-lg font-semibold text-gray-900 mb-2">Display & Visibility Settings</h2>
                    <p className="text-sm text-gray-500 mb-6">Control what information is visible to the customers on the mobile and web application.</p>
                    
                    <div className="flex items-center justify-between p-4 bg-gray-50 rounded-xl border border-gray-100 hover:bg-gray-100/50 transition-all">
                        <div className="flex-1 pr-4">
                            <h3 className="text-sm font-semibold text-gray-900 mb-0.5">Show Seller Details</h3>
                            <p className="text-xs text-gray-500">When enabled, customer can see store/seller info under the product description. Turn off to hide seller info.</p>
                        </div>
                        
                        <label className="relative inline-flex items-center cursor-pointer select-none">
                            <input 
                                type="checkbox" 
                                checked={showSellerDetails}
                                onChange={(e) => setShowSellerDetails(e.target.checked)}
                                className="sr-only peer"
                            />
                            <div className="w-11 h-6 bg-gray-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-green-600"></div>
                        </label>
                    </div>
                </div>
            </div>
        </motion.div>
    );
}
