import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { io } from 'socket.io-client';
import { getOrderDetails, updateOrderStatus, getSellerLocationsForOrder, sendDeliveryOtp, verifyDeliveryOtp, updateDeliveryLocation, checkSellerProximity, confirmSellerPickup, checkCustomerProximity, createDeliveryCodQr, getDeliveryCodQrStatus, closeDeliveryCodQr, DeliveryOrderDetails, DeliveryCodQr } from '../../../services/api/delivery/deliveryService';
import deliveryIcon from '@assets/deliveryboy/deliveryIcon.png';
import GoogleMapsTracking from '../../../components/GoogleMapsTracking';
import { useToast } from '../../../context/ToastContext';
import { useLanguage } from '../../../context/LanguageContext';
import { useAuth } from '../../../context/AuthContext';
import { acceptOrder, rejectOrder } from '../../../services/api/delivery/deliveryOrderNotificationService';
import { getTranslatedDeliveryStatus } from '../utils/deliveryStatusHelper';
import { getSocketBaseURL, getAuthToken } from '../../../services/api/config';
import { useRingtoneAlert } from '../../../hooks/useRingtoneAlert';

// Helper to get delivery icon URL (works in both dev and production)
const getDeliveryIconUrl = () => {
    // Try imported path first (Vite will process this in production)
    if (deliveryIcon && typeof deliveryIcon === 'string') {
        return deliveryIcon;
    }
    // Fallback to public path
    return '/assets/deliveryboy/deliveryIcon.png';
};

// Icons components to avoid external dependency issues
const Icons = {
    ChevronLeft: ({ size = 24, className = "" }) => (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}>
            <path d="M15 18l-6-6 6-6" />
        </svg>
    ),
    MapPin: ({ size = 24, className = "" }) => (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}>
            <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" />
            <circle cx="12" cy="10" r="3" />
        </svg>
    ),
    User: ({ size = 24, className = "" }) => (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}>
            <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
            <circle cx="12" cy="7" r="4" />
        </svg>
    ),
    Phone: ({ size = 24, className = "" }) => (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}>
            <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z" />
        </svg>
    ),
    Clock: ({ size = 24, className = "" }) => (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}>
            <circle cx="12" cy="12" r="10" />
            <polyline points="12 6 12 12 16 14" />
        </svg>
    ),
    CheckCircle: ({ size = 24, className = "" }) => (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}>
            <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
            <polyline points="22 4 12 14.01 9 11.01" />
        </svg>
    ),
    Truck: ({ size = 24, className = "" }) => (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}>
            <rect x="1" y="3" width="15" height="13" />
            <polygon points="16 8 20 8 23 11 23 16 16 16 16 8" />
            <circle cx="5.5" cy="18.5" r="2.5" />
            <circle cx="18.5" cy="18.5" r="2.5" />
        </svg>
    ),
    ShoppingBag: ({ size = 24, className = "" }) => (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}>
            <path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z" />
            <line x1="3" y1="6" x2="21" y2="6" />
            <path d="M16 10a4 4 0 0 1-8 0" />
        </svg>
    ),
    Navigation: ({ size = 24, className = "" }) => (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}>
            <polygon points="3 11 22 2 13 21 11 13 3 11" />
        </svg>
    ),
    Store: ({ size = 24, className = "" }) => (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}>
            <path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
            <polyline points="9 22 9 12 15 12 15 22" />
        </svg>
    ),
    AlertTriangle: ({ size = 24, className = "" }) => (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}>
            <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
            <line x1="12" y1="9" x2="12" y2="13" />
            <line x1="12" y1="17" x2="12.01" y2="17" />
        </svg>
    )
};

type DeliveryOrderStatus = 'Pending' | 'Ready for pickup' | 'Picked up' | 'Out for Delivery' | 'Delivered' | 'Cancelled' | 'Returned';

export default function DeliveryOrderDetail() {
    const { id } = useParams();
    const idRef = useRef(id);
    idRef.current = id;
    const navigate = useNavigate();
    const { showToast } = useToast();
    const { t } = useLanguage();
    const { user } = useAuth();
    const [order, setOrder] = useState<DeliveryOrderDetails | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [acceptingOrder, setAcceptingOrder] = useState(false);
    const [rejectingOrder, setRejectingOrder] = useState(false);
    const [sellerLocations, setSellerLocations] = useState<any[]>([]);
    const [showOtpInput, setShowOtpInput] = useState(false);
    const [otpValue, setOtpValue] = useState('');
    const [otpSending, setOtpSending] = useState(false);
    const [otpVerifying, setOtpVerifying] = useState(false);
    const locationIntervalRef = useRef<NodeJS.Timeout | null>(null);
    const [deliveryBoyLocation, setDeliveryBoyLocation] = useState<{ lat: number; lng: number } | undefined>(undefined);
    const [lastUpdate, setLastUpdate] = useState<Date | null>(null);
    const [routeInfo, setRouteInfo] = useState<{ distance: string; duration: string } | null>(null);
    const [locationError, setLocationError] = useState<string | null>(null);

    // New state for seller proximity and pickup tracking
    const [sellerProximity, setSellerProximity] = useState<Record<string, { withinRange: boolean; distance: number }>>({});
    const [pickupLoading, setPickupLoading] = useState<Record<string, boolean>>({});

    // New state for customer proximity
    const [customerProximity, setCustomerProximity] = useState<{ withinRange: boolean; distance: number } | null>(null);
    const [getOtpEnabled, setGetOtpEnabled] = useState(false);
    const [isTestMode, setIsTestMode] = useState(false);

    // Doorstep COD collection mode: Cash (existing) or Online (Razorpay UPI QR -> direct to Admin)
    const [codCollectionMode, setCodCollectionMode] = useState<'CASH' | 'ONLINE'>('CASH');
    const [upiQr, setUpiQr] = useState<DeliveryCodQr | null>(null);
    const [upiLoading, setUpiLoading] = useState(false);
    const [upiChecking, setUpiChecking] = useState(false);
    const [upiPaid, setUpiPaid] = useState<{ paymentId?: string; amountPaid: number } | null>(null);
    const [upiCheckError, setUpiCheckError] = useState('');

    const fetchOrder = async () => {
        if (!id) return;
        try {
            setLoading(true);
            const data = await getOrderDetails(id);
            setOrder(data);
        } catch (err: any) {
            setError(err?.response?.data?.message || err.message || 'Failed to load order details');
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        fetchOrder();
    }, [id]);

    const orderRoomSocketRef = useRef<ReturnType<typeof io> | null>(null);

    // Socket.IO listener for real-time order acceptance and status synchronization
    useEffect(() => {
        if (!id) return;
        const socketUrl = getSocketBaseURL();
        const token = getAuthToken();
        const socket = io(socketUrl, {
            auth: { token },
            transports: ['websocket', 'polling'],
        });
        orderRoomSocketRef.current = socket;

        socket.on('connect', () => {
            socket.emit('join-order-room', id);
        });

        socket.on('order-updated', (data: any) => {
            if (data?.orderId === id || data?.id === id) {
                if (data?.qcDoorstepOnlinePaid) {
                    setUpiPaid({
                        paymentId: data.paymentId,
                        amountPaid: Number(data.amountPaid || 0),
                    });
                    setCodCollectionMode('ONLINE');
                    setUpiCheckError('');
                } else if (data?.paymentStatus === 'Paid' || String(data?.paymentMethod || '').toUpperCase() === 'ONLINE') {
                    setUpiQr(null);
                    setUpiCheckError('');
                    if (data?.paidViaOrderCheckout) {
                        showToast('Customer paid online in the app! Do NOT collect cash.', 'success');
                    }
                }
                fetchOrder();
            }
        });

        socket.on('delivery-cod-qr-paid', (data: any) => {
            if (data?.orderId === id) {
                setUpiPaid({
                    paymentId: data.paymentId,
                    amountPaid: Number(data.amountPaid || 0),
                });
                setCodCollectionMode('ONLINE');
                setUpiCheckError('');
                showToast('Online UPI payment received directly by Admin!', 'success');
                fetchOrder();
            }
        });

        socket.on('order-accepted', (data: any) => {
            if (data?.orderId === id || data?.id === id) {
                fetchOrder();
            }
        });

        return () => {
            orderRoomSocketRef.current = null;
            socket.disconnect();
        };
    }, [id]);

    // Fetch seller locations when order is assigned — never for cancelled/returned/delivered
    useEffect(() => {
        const fetchSellerLocations = async () => {
            if (!id || !order) return;
            const skipStatuses = ['Picked up', 'Delivered', 'Cancelled', 'Returned'];
            if (order.status && !skipStatuses.includes(order.status)) {
                try {
                    const locations = await getSellerLocationsForOrder(id);
                    setSellerLocations(locations || []);
                } catch (err) {
                    console.error('Failed to fetch seller locations:', err);
                }
            } else if (order.status === 'Cancelled' || order.status === 'Returned') {
                setSellerLocations([]);
            }
        };
        fetchSellerLocations();
    }, [id, order?.status]);

    // Clean up when component unmounts
    useEffect(() => {
        return () => {
            if (locationIntervalRef.current) {
                clearInterval(locationIntervalRef.current);
            }
        };
    }, []);

    // Filter to Quick Commerce items assigned to this delivery
    const qcItems = Array.isArray(order?.items)
        ? order.items.filter((item: any) => !item.fulfillmentType || item.fulfillmentType === 'LOCAL_DELIVERY')
        : [];
    const hasQcItems = qcItems.length > 0;

    // Scoped QC subtotal: prefer backend-provided assignedSubtotal, then subtotal, then calculate from scoped QC items
    const displayedSubtotal = typeof order?.assignedSubtotal === 'number'
        ? order.assignedSubtotal
        : typeof order?.subtotal === 'number'
            ? order.subtotal
            : qcItems.reduce((sum: number, item: any) => {
                const lineTotal = typeof item.total === 'number'
                    ? item.total
                    : ((Number(item.unitPrice ?? item.price ?? 0)) * (Number(item.quantity ?? 1)));
                return sum + lineTotal;
            }, 0);
    const displayedShipping = typeof order?.assignedShippingFee === 'number'
        ? order.assignedShippingFee
        : 0;
    const displayedTotal = typeof order?.assignedTotal === 'number'
        ? order.assignedTotal
        : displayedSubtotal + displayedShipping;
    // Order-level charges the customer also pays (sent by the API only when part of this rider's share)
    const handlingFee = Number(order?.handlingFee) || 0;
    const tipAmount = Number(order?.tipAmount) || 0;
    const smallCartFee = Number(order?.smallCartFee) || 0;
    const qcCodCharge = Number(order?.qcCodCharge) || 0;
    const giftPackagingFee = Number(order?.giftPackagingFee) || 0;
    const promotionDiscount = Number(order?.promotionDiscount) || 0;
    const couponDiscount = Number(order?.couponDiscount) || 0;
    const walletUsed = Number(order?.walletUsed) || 0;
    const customerTotal = Math.max(0, displayedTotal + handlingFee + smallCartFee + qcCodCharge + tipAmount + giftPackagingFee - couponDiscount);
    const cashToCollect = order?.qcDoorstepOnlinePaid
        ? 0
        : order?.codAmountToCollect != null
            ? Number(order.codAmountToCollect)
            : Math.max(0, customerTotal - walletUsed);
    const isDoorstepCod = Boolean(order && order.paymentMethod === 'COD' && !order.qcDoorstepOnlinePaid && cashToCollect >= 1);
    const isOnlineDoorstepPaid = Boolean(order?.qcDoorstepOnlinePaid || upiPaid);
    // Anything in the cash amount not explained by the lines above (older API / unusual split orders)
    const unexplainedCash = order?.qcDoorstepOnlinePaid ? 0 : cashToCollect - (customerTotal - walletUsed);

    // Sync paid state if order reloads with qcDoorstepOnlinePaid already settled (e.g. via webhook)
    useEffect(() => {
        if (order?.qcDoorstepOnlinePaid && !upiPaid) {
            setUpiPaid({
                amountPaid: Number(order.qcDoorstepOnlineAmountPaid || 0),
            });
            setCodCollectionMode('ONLINE');
        }
    }, [order?.qcDoorstepOnlinePaid, order?.qcDoorstepOnlineAmountPaid, upiPaid]);

    // Clear any open doorstep QR if the customer paid online via app checkout ("Pay now")
    useEffect(() => {
        if (order && !isDoorstepCod && upiQr) {
            setUpiQr(null);
            setUpiCheckError('');
        }
    }, [order, isDoorstepCod, upiQr]);

    // If rider generated a QR earlier and refreshed/reopened the page before payment finished,
    // rehydrate the active QR (or settle immediately if the customer already paid it).
    const restoredQrIdRef = useRef<string | null>(null);
    useEffect(() => {
        if (!id || !isDoorstepCod || !order?.doorstepQrCodeId || upiQr || isOnlineDoorstepPaid) return;
        if (restoredQrIdRef.current === order.doorstepQrCodeId) return;
        restoredQrIdRef.current = order.doorstepQrCodeId;
        setCodCollectionMode('ONLINE');
        createDeliveryCodQr(id)
            .then((qr) => {
                if (qr.alreadyPaid) {
                    setUpiPaid({ paymentId: qr.paymentId, amountPaid: qr.amount });
                    fetchOrder();
                } else {
                    setUpiQr(qr);
                }
            })
            .catch(() => {
                // Leave cash option available if the old QR expired/couldn't be fetched
            });
    }, [id, isDoorstepCod, order?.doorstepQrCodeId, upiQr, isOnlineDoorstepPaid]);

    // Poll Razorpay QR payment status every 3s while an unpaid QR is active
    useEffect(() => {
        if (!id || !upiQr || isOnlineDoorstepPaid || !isDoorstepCod) return;
        let stopped = false;
        const check = async () => {
            try {
                const status = await getDeliveryCodQrStatus(id, upiQr.qrCodeId);
                if (stopped) return;
                setUpiCheckError('');
                if ((status as any).paidViaCustomerCheckout) {
                    setUpiQr(null);
                    showToast('Customer paid online in the app! Do NOT collect cash.', 'success');
                    await fetchOrder();
                } else if (status.paid) {
                    setUpiPaid({ paymentId: status.paymentId, amountPaid: status.amountPaid });
                    showToast(`₹${status.amountPaid.toFixed(2)} received online! Proceed with OTP.`, 'success');
                    await fetchOrder();
                } else if (status.qrStatus === 'closed') {
                    const paymentComing = status.closeReason === 'paid' || Boolean(status.paymentsReceived);
                    if (paymentComing) return;
                    setUpiQr(null);
                    showToast('The UPI QR expired before payment. Generate a new QR or collect cash.', 'info');
                }
            } catch (err: any) {
                if (!stopped) {
                    setUpiCheckError(err?.message || 'Could not verify payment status');
                }
            }
        };
        const timer = setInterval(check, 3000);
        check();
        return () => {
            stopped = true;
            clearInterval(timer);
        };
    }, [id, upiQr?.qrCodeId, isOnlineDoorstepPaid, isDoorstepCod]);

    const handleSelectCollectionMode = async (mode: 'CASH' | 'ONLINE') => {
        if (mode === codCollectionMode || isOnlineDoorstepPaid) return;
        if (mode === 'CASH' && upiQr && id) {
            try {
                setUpiLoading(true);
                const res = await closeDeliveryCodQr(id, upiQr.qrCodeId);
                if (res.alreadyPaid) {
                    setUpiPaid({ paymentId: res.paymentId, amountPaid: Number(res.amountPaid || upiQr.amount) });
                    setCodCollectionMode('ONLINE');
                    showToast('Payment already received online! Do not collect cash.', 'success');
                    await fetchOrder();
                    return;
                }
                setUpiQr(null);
                setUpiCheckError('');
            } catch (err: any) {
                showToast(err?.message || 'Unable to cancel QR right now', 'error');
                return;
            } finally {
                setUpiLoading(false);
            }
        }
        setCodCollectionMode(mode);
    };

    const handleGenerateUpiQr = async () => {
        if (!id) return;
        try {
            setUpiLoading(true);
            setUpiCheckError('');
            const qr = await createDeliveryCodQr(id);
            if (qr.alreadyPaid) {
                setUpiPaid({ paymentId: qr.paymentId, amountPaid: qr.amount });
                showToast('Online payment already received for this order!', 'success');
                await fetchOrder();
                return;
            }
            setUpiQr(qr);
        } catch (err: any) {
            showToast(err?.message || 'Failed to generate UPI QR', 'error');
        } finally {
            setUpiLoading(false);
        }
    };

    const handleCheckUpiNow = async () => {
        if (!id || !upiQr || isOnlineDoorstepPaid) return;
        try {
            setUpiChecking(true);
            setUpiCheckError('');
            const status = await getDeliveryCodQrStatus(id, upiQr.qrCodeId);
            if ((status as any).paidViaCustomerCheckout) {
                setUpiQr(null);
                showToast('Customer paid online in the app! Do NOT collect cash.', 'success');
                await fetchOrder();
            } else if (status.paid) {
                setUpiPaid({ paymentId: status.paymentId, amountPaid: status.amountPaid });
                showToast(`₹${status.amountPaid.toFixed(2)} received online!`, 'success');
                await fetchOrder();
            } else if (status.closeReason === 'paid' || status.paymentsReceived) {
                showToast('UPI payment is settling. Checking again in a moment...', 'info');
            } else {
                showToast('Payment not received yet. Ask customer to complete UPI scan.', 'info');
            }
        } catch (err: any) {
            setUpiCheckError(err?.message || 'Could not check payment status');
        } finally {
            setUpiChecking(false);
        }
    };

    const isAssignedToMe = Boolean(
        order &&
        order.deliveryBoy &&
        (typeof order.deliveryBoy === 'object'
            ? (order.deliveryBoy._id?.toString() === user?.id || order.deliveryBoy.id?.toString() === user?.id)
            : order.deliveryBoy?.toString() === user?.id)
    );

    // The server only admits the assigned rider to the order room, so re-join once this rider is assigned
    useEffect(() => {
        const socket = orderRoomSocketRef.current;
        if (id && isAssignedToMe && socket?.connected) {
            socket.emit('join-order-room', id);
        }
    }, [id, isAssignedToMe]);

    const isOfferPending = Boolean(
        order &&
        hasQcItems &&
        !isAssignedToMe &&
        order.status !== 'Delivered' &&
        order.status !== 'Cancelled' &&
        order.status !== 'Returned'
    );

    // Play ringtone while this offer is pending acceptance
    useRingtoneAlert('/assets/sound/delivery-alert.mp3', isOfferPending);

    const handleSendOtp = async () => {
        if (!id) return;
        try {
            setOtpSending(true);
            const coords = deliveryBoyLocation ? { latitude: deliveryBoyLocation.lat, longitude: deliveryBoyLocation.lng } : undefined;
            await sendDeliveryOtp(id, coords);
            setShowOtpInput(true);
            showToast('OTP sent to customer successfully', 'success');
        } catch (err: any) {
            showToast(err.message || 'Failed to send OTP', 'error');
        } finally {
            setOtpSending(false);
        }
    };

    const handleVerifyOtp = async () => {
        if (!id || !otpValue) {
            showToast('Please enter OTP', 'info');
            return;
        }
        try {
            setOtpVerifying(true);
            const result = await verifyDeliveryOtp(id, otpValue);
            showToast(result.message || 'OTP verified successfully. Order marked as delivered.', 'success');
            await fetchOrder(); // Refresh order data
            setShowOtpInput(false);
            setOtpValue('');
        } catch (err: any) {
            showToast(err.message || 'Failed to verify OTP', 'error');
        } finally {
            setOtpVerifying(false);
        }
    };

    const handleAcceptUnassigned = async () => {
        if (!id || !user?.id) return;
        setAcceptingOrder(true);
        try {
            const res = await acceptOrder(null, id, user.id);
            if (res.success) {
                showToast('Order accepted successfully', 'success');
                // Immediately transition local state so pending offer disappears without waiting
                setOrder((prev: any) => prev ? {
                    ...prev,
                    deliveryBoy: user.id,
                    deliveryBoyStatus: 'Assigned',
                    status: 'Processed'
                } : prev);
                await fetchOrder();
            } else {
                showToast(res.message || 'Failed to accept order', 'error');
            }
        } catch (err: any) {
            showToast(err.message || 'Error accepting order', 'error');
        } finally {
            setAcceptingOrder(false);
        }
    };

    const handleRejectUnassigned = async () => {
        if (!id || !user?.id) return;
        setRejectingOrder(true);
        try {
            const res = await rejectOrder(null, id, user.id);
            if (res.success) {
                showToast('Order rejected', 'info');
                navigate('/delivery');
            } else {
                showToast(res.message || 'Failed to reject order', 'error');
            }
        } catch (err: any) {
            showToast(err.message || 'Error rejecting order', 'error');
        } finally {
            setRejectingOrder(false);
        }
    };

    // Handle seller pickup confirmation
    const handleSellerPickup = async (sellerId: string) => {
        if (!id || !deliveryBoyLocation) {
            showToast('Location not available', 'error');
            return;
        }

        try {
            setPickupLoading(prev => ({ ...prev, [sellerId]: true }));
            const result = await confirmSellerPickup(id, sellerId, deliveryBoyLocation.lat, deliveryBoyLocation.lng);
            showToast(result.message || 'Pickup confirmed successfully', 'success');
            await fetchOrder(); // Refresh order data
        } catch (err: any) {
            showToast(err.message || 'Failed to confirm pickup', 'error');
        } finally {
            setPickupLoading(prev => ({ ...prev, [sellerId]: false }));
        }
    };

    const deliveryBoyLocationRef = useRef(deliveryBoyLocation);
    useEffect(() => {
        deliveryBoyLocationRef.current = deliveryBoyLocation;
    }, [deliveryBoyLocation]);
    const hasDeliveryLocation = Boolean(deliveryBoyLocation);

    // Check proximity to sellers (runs periodically)
    useEffect(() => {
        const checkSellersProximity = async () => {
            const loc = deliveryBoyLocationRef.current;
            if (!id || !loc || !sellerLocations.length) return;
            if (order?.status === 'Out for Delivery' || order?.status === 'Delivered') return;

            const proximityChecks: Record<string, { withinRange: boolean; distance: number }> = {};

            for (const seller of sellerLocations) {
                try {
                    const response = await checkSellerProximity(
                        id,
                        seller.sellerId,
                        loc.lat,
                        loc.lng
                    );
                    if (response.success && response.data) {
                        proximityChecks[seller.sellerId] = {
                            withinRange: response.data.withinRange,
                            distance: response.data.distanceMeters
                        };
                    }
                } catch (error) {
                    console.error(`Failed to check proximity for seller ${seller.sellerId}:`, error);
                }
            }

            setSellerProximity(proximityChecks);
        };

        if (sellerLocations.length > 0 && hasDeliveryLocation) {
            checkSellersProximity();
            const interval = setInterval(checkSellersProximity, 4000); // Check every 4 seconds
            return () => clearInterval(interval);
        }
    }, [id, hasDeliveryLocation, sellerLocations, order?.status]);

    // Check proximity to customer (runs periodically; also checks testMode even if GPS is unavailable)
    useEffect(() => {
        const checkCustomerProx = async () => {
            const loc = deliveryBoyLocationRef.current;
            if (!id) return;
            if (order?.status !== 'Out for Delivery') return;

            try {
                const lat = loc?.lat ?? 0;
                const lng = loc?.lng ?? 0;
                const response = await checkCustomerProximity(id, lat, lng);
                if (response.success && response.data) {
                    if (response.data.testMode) {
                        setIsTestMode(true);
                        setGetOtpEnabled(true);
                    } else if (loc?.lat != null && loc?.lng != null) {
                        setIsTestMode(false);
                        setCustomerProximity({
                            withinRange: response.data.withinRange,
                            distance: response.data.distanceMeters
                        });
                        setGetOtpEnabled(response.data.withinRange);
                    }
                }
            } catch (error) {
                console.error('Failed to check customer proximity:', error);
            }
        };

        if (order?.status === 'Out for Delivery') {
            checkCustomerProx();
            const interval = setInterval(checkCustomerProx, 4000); // Check every 4 seconds
            return () => clearInterval(interval);
        }
    }, [id, hasDeliveryLocation, order?.status]);

    // Track if location permission was denied
    const locationPermissionDeniedRef = useRef<boolean>(false);

    // Get delivery boy's current location
    useEffect(() => {
        const getCurrentLocation = () => {
            if (!navigator.geolocation) {
                console.warn('Geolocation is not supported by this browser');
                return;
            }

            if (locationPermissionDeniedRef.current) {
                // Don't retry if permission was denied
                return;
            }

            navigator.geolocation.getCurrentPosition(
                (position) => {
                    setDeliveryBoyLocation({
                        lat: position.coords.latitude,
                        lng: position.coords.longitude,
                    });
                    locationPermissionDeniedRef.current = false; // Reset on success
                    setLocationError(null);
                },
                (error: GeolocationPositionError) => {
                    // Handle different error types
                    switch (error.code) {
                        case error.PERMISSION_DENIED:
                            locationPermissionDeniedRef.current = true;
                            setLocationError('Location permission denied. Please enable location access in your browser settings to track delivery.');
                            console.warn('Location permission denied. Please enable location access in your browser settings.');
                            break;
                        case error.POSITION_UNAVAILABLE:
                            setLocationError('Location information unavailable. Please check your device settings.');
                            console.warn('Location information unavailable. Please check your device settings.');
                            break;
                        case error.TIMEOUT:
                            setLocationError('Location request timed out. Please try again.');
                            console.warn('Location request timed out. Please try again.');
                            break;
                        default:
                            setLocationError(`Error getting location: ${error.message}`);
                            console.warn('Error getting location:', error.message);
                            break;
                    }
                },
                { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
            );
        };

        getCurrentLocation();
    }, []);



    // Socket.io connection
    const socketRef = useRef<any>(null);
    const [socketConnected, setSocketConnected] = useState(false);

    // Initialize Socket
    useEffect(() => {
        let isMounted = true;
        let socket: any = null;

        const initializeSocket = async () => {
            try {
                const [{ io }, { getSocketBaseURL, getAuthToken }] = await Promise.all([
                    import('socket.io-client'),
                    import('../../../services/api/config')
                ]);

                if (!isMounted) return;

                const baseURL = getSocketBaseURL();
                const token = getAuthToken();

                socket = io(baseURL, {
                    auth: { token },
                    transports: ['websocket', 'polling'],
                    reconnection: true,
                    reconnectionAttempts: 5,
                    reconnectionDelay: 2000
                });

                socket.on('connect', () => {
                    if (isMounted) {
                        console.log('✅ Delivery Socket Connected:', socket.id);
                        setSocketConnected(true);
                    }
                });

                socket.on('disconnect', (reason: string) => {
                    if (isMounted) {
                        console.log('❌ Delivery Socket Disconnected:', reason);
                        setSocketConnected(false);
                    }
                });

                socket.on('connect_error', (error: any) => {
                    if (isMounted && error.message !== 'Invalid namespace') {
                        console.warn('⚠️ Delivery Socket Connection Notice:', error.message);
                    }
                });

                // Listen for order cancellation — delivery boy should know and become available for next order
                socket.on('order-cancelled', (data: any) => {
                    if (isMounted && data.orderId === idRef.current) {
                        console.log('Order cancelled event received:', data);
                        setOrder((prev: any) => prev ? { ...prev, status: 'Cancelled' } : null);
                        setSellerLocations([]);
                        showToast(data.message || 'Order has been cancelled. You are now available for the next order.', 'info');
                        setTimeout(() => navigate('/delivery'), 500);
                    }
                });

                socketRef.current = socket;
            } catch (err) {
                console.error('Failed to initialize socket:', err);
            }
        };

        initializeSocket();

        return () => {
            isMounted = false;
            if (socket) {
                console.log('🔌 Disconnecting delivery socket...');
                socket.disconnect();
                socketRef.current = null;
            }
        };
    }, []);

    // Helper to get socket (for use in other effects)
    const getSocket = useCallback(() => socketRef.current, []);


    // Update delivery boy location from geolocation updates (Socket)
    useEffect(() => {
        if (!id || !order) return;

        const shouldTrack = order.status && order.status !== 'Delivered' && order.status !== 'Cancelled' && order.status !== 'Returned';
        const socket = socketRef.current;

        if (shouldTrack && socketConnected && socket) {
            const updateLocation = async () => {
                if (!navigator.geolocation) return;
                if (locationPermissionDeniedRef.current) return;

                navigator.geolocation.getCurrentPosition(
                    (position) => {
                        const newLocation = {
                            lat: position.coords.latitude,
                            lng: position.coords.longitude,
                        };
                        setDeliveryBoyLocation(newLocation);
                        setLastUpdate(new Date());

                        // Emit via Socket
                        socket.emit('update-location', {
                            orderId: id,
                            latitude: position.coords.latitude,
                            longitude: position.coords.longitude
                        });

                        locationPermissionDeniedRef.current = false;
                    },
                    (error: GeolocationPositionError) => {
                        // ... error handling ...
                        if (error.code === error.PERMISSION_DENIED) {
                            if (!locationPermissionDeniedRef.current) {
                                locationPermissionDeniedRef.current = true;
                                console.warn('Location permission denied.');
                            }
                        }
                    },
                    { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
                );
            };

            // Initial update
            updateLocation();

            // Interval (4 seconds)
            locationIntervalRef.current = setInterval(updateLocation, 4000);

            return () => {
                if (locationIntervalRef.current) {
                    clearInterval(locationIntervalRef.current);
                    locationIntervalRef.current = null;
                }
            };
        } else {
            if (locationIntervalRef.current) {
                clearInterval(locationIntervalRef.current);
                locationIntervalRef.current = null;
            }
        }
    }, [id, order?.status, socketConnected]);


    if (loading) {
        return (
            <div className="min-h-screen bg-neutral-100 flex items-center justify-center">
                <p className="text-neutral-500">Loading order...</p>
            </div>
        );
    }

    if (error || !order) {
        return (
            <div className="min-h-screen bg-neutral-100 flex items-center justify-center flex-col">
                <p className="text-red-500 mb-4">{error || 'Order not found'}</p>
                <button
                    onClick={() => navigate(-1)}
                    className="px-4 py-2 bg-neutral-200 rounded-lg text-neutral-700 font-medium"
                >
                    Go Back
                </button>
            </div>
        );
    }

    const statusFlow: DeliveryOrderStatus[] = ['Pending', 'Ready for pickup', 'Picked up', 'Out for Delivery', 'Delivered'];

    let currentStatusIndex = statusFlow.indexOf(order.status as DeliveryOrderStatus);
    if (currentStatusIndex === -1 && order.status === 'Processed') {
        currentStatusIndex = 1; // Treat Processed (assigned/packed) as Ready for pickup
    }
    // Handle cases where status might not be in the flow (e.g. Cancelled)
    if (currentStatusIndex === -1 && (order.status === 'Cancelled' || order.status === 'Returned')) {
        // Maybe show a different UI for cancelled/returned orders
        currentStatusIndex = -1;
    }

    const handleStatusChange = async (newStatus: DeliveryOrderStatus) => {
        if (!id) return;
        try {
            setLoading(true);
            const updatedOrder = await updateOrderStatus(id, newStatus);
            if (updatedOrder?.success !== false) {
                await fetchOrder();
            } else {
                showToast(updatedOrder?.message || "Failed to update status", "error");
            }
        } catch (err: any) {
            showToast(err.message || "Failed to update status", "error");
        } finally {
            setLoading(false);
        }
    };

    const getNextStatus = () => {
        if (currentStatusIndex !== -1 && currentStatusIndex < statusFlow.length - 1) {
            return statusFlow[currentStatusIndex + 1];
        }
        return null;
    };

    const nextStatus = getNextStatus();
    const isCancelledOrReturned = order.status === 'Cancelled' || order.status === 'Returned';
    const isMapVisible = hasQcItems && !isCancelledOrReturned && (order.status === 'Out for Delivery' || order.status === 'Picked up' || (sellerLocations.length > 0 && order.status !== 'Delivered'));
    const showSellerLocations = hasQcItems && !isCancelledOrReturned && sellerLocations.length > 0 && order.status !== 'Picked up' && order.status !== 'Out for Delivery' && order.status !== 'Delivered';
    const showCustomerLocation = hasQcItems && (order.status === 'Picked up' || order.status === 'Out for Delivery');

    // Check if we have valid customer coordinates
    const customerLat = order.deliveryAddress?.latitude || (order.address as any)?.latitude;
    const customerLng = order.deliveryAddress?.longitude || (order.address as any)?.longitude;
    const hasValidCustomerLocation = !!(customerLat && customerLng && customerLat !== 0 && customerLng !== 0);

    return (
        <div className="min-h-screen bg-neutral-50 pb-32 relative">

            {/* Top Bar with Back Button */}
            <div className="sticky top-0 z-20 bg-white border-b border-neutral-100 px-4 py-3 flex items-center shadow-sm">
                <button
                    onClick={() => navigate(-1)}
                    className="p-2 -ml-2 text-neutral-600 hover:bg-neutral-100 rounded-full transition-colors"
                >
                    <Icons.ChevronLeft size={24} />
                </button>
                <span className="ml-2 font-semibold text-lg text-neutral-800">{t("delivery.orderDetails", "Order Details")}</span>

                <div className="ml-auto">
                    <span className={`px-3 py-1 rounded-full text-xs font-semibold ${order.status === 'Delivered' ? 'bg-green-100 text-green-700' :
                        order.status === 'Cancelled' || order.status === 'Returned' ? 'bg-red-100 text-red-700' :
                            order.status === 'Picked up' ? 'bg-indigo-100 text-indigo-700' :
                                order.status === 'Ready for pickup' ? 'bg-yellow-100 text-yellow-700' :
                                    'bg-orange-100 text-orange-700'
                        }`}>
                        {getTranslatedDeliveryStatus(order.status, t)}
                    </span>
                </div>
            </div>

            {/* Empty state: Order has no QC items assigned to this delivery partner */}
            {order && !hasQcItems && (
                <div className="mx-4 mt-6 p-6 bg-amber-50 border border-amber-200 rounded-2xl text-center shadow-xs">
                    <div className="w-12 h-12 rounded-full bg-amber-100 flex items-center justify-center mx-auto mb-3 text-amber-700">
                        <Icons.AlertTriangle size={24} />
                    </div>
                    <h4 className="font-bold text-amber-900 text-base mb-1">
                        No Quick Commerce items assigned to you for this delivery.
                    </h4>
                    <p className="text-xs text-amber-700 max-w-sm mx-auto">
                        This order contains no local Quick Commerce items assigned to your account.
                    </p>
                    <button
                        onClick={() => navigate('/delivery')}
                        className="mt-4 px-4 py-2 bg-neutral-800 hover:bg-neutral-900 text-white text-xs font-semibold rounded-lg transition-colors"
                    >
                        Back to Orders
                    </button>
                </div>
            )}

            {/* Unassigned / Pending Order Acceptance Prompt */}
            {isOfferPending && (
                <div className="mx-4 mt-4 p-4 bg-amber-50 border-2 border-amber-400 rounded-xl shadow-md">
                    <div className="flex items-center justify-between mb-2">
                        <h4 className="font-bold text-amber-900 text-base">New Delivery Offer Pending</h4>
                        <span className="text-xs bg-amber-200 text-amber-900 px-2 py-0.5 rounded font-semibold">Action Required</span>
                    </div>
                    <p className="text-sm text-amber-800 mb-4 leading-snug">
                        This order is not accepted by you yet. Please explicitly accept or reject this delivery request.
                    </p>
                    <div className="flex gap-3">
                        <button
                            onClick={handleRejectUnassigned}
                            disabled={rejectingOrder || acceptingOrder}
                            className="flex-1 py-2.5 bg-neutral-200 hover:bg-neutral-300 active:bg-neutral-400 text-neutral-800 font-semibold rounded-lg text-sm transition-colors disabled:opacity-50"
                        >
                            {rejectingOrder ? 'Rejecting...' : 'Reject Order'}
                        </button>
                        <button
                            onClick={handleAcceptUnassigned}
                            disabled={acceptingOrder || rejectingOrder}
                            className="flex-1 py-2.5 bg-teal-600 hover:bg-teal-700 active:bg-teal-800 text-white font-semibold rounded-lg text-sm transition-colors shadow-md disabled:opacity-50"
                        >
                            {acceptingOrder ? 'Accepting...' : 'Accept Order'}
                        </button>
                    </div>
                </div>
            )}

            {/* Order cancelled / returned — no locations shown, delivery boy available for next order */}
            {isCancelledOrReturned && (
                <div className="mx-4 mt-4 p-5 bg-red-50 border border-red-200 rounded-xl">
                    <p className="font-semibold text-red-800">This order has been {String(order.status || "").toLowerCase()}.</p>
                    <p className="text-sm text-red-700 mt-1">You are now available for the next order.</p>
                    <button
                        onClick={() => navigate('/delivery')}
                        className="mt-4 w-full py-3 bg-red-600 text-white font-semibold rounded-lg hover:bg-red-700"
                    >
                        Back to Dashboard
                    </button>
                </div>
            )}

            {/* Location Error Warning */}
            {locationError && (
                <div className="mx-4 mt-4 bg-red-50 border border-red-100 rounded-xl p-4 flex items-start gap-3">
                    <Icons.AlertTriangle size={20} className="text-red-500 shrink-0 mt-0.5" />
                    <div>
                        <p className="text-sm font-medium text-red-800">Location Access Required</p>
                        <p className="text-xs text-red-600 mt-0.5">{locationError}</p>
                    </div>
                </div>
            )}

            {/* Google Maps View - Shared Component for Parity */}
            {isMapVisible && (() => {
                const validSellerLocations = sellerLocations.filter(
                    (s) => Number.isFinite(Number(s?.latitude)) && Number.isFinite(Number(s?.longitude))
                );
                const addressDisplay = typeof order.address === 'string'
                    ? order.address.split(',')[0]
                    : (order.address as any)?.address || (order.deliveryAddress as any)?.address || undefined;
                return (
                <GoogleMapsTracking
                    sellerLocations={
                        (order.status === 'Out for Delivery' || order.status === 'Picked up')
                            ? []  // Hide seller markers when delivering to customer
                            : validSellerLocations.map(s => ({
                                lat: Number(s.latitude),
                                lng: Number(s.longitude),
                                name: s.storeName
                            }))
                    }
                    customerLocation={{
                        lat: order.deliveryAddress?.latitude || (order.address as any)?.latitude || 0,
                        lng: order.deliveryAddress?.longitude || (order.address as any)?.longitude || 0
                    }}
                    deliveryLocation={deliveryBoyLocation || undefined}
                    isTracking={!!deliveryBoyLocation}
                    showRoute={!!deliveryBoyLocation && (
                        ((order.status === 'Picked up' || order.status === 'Out for Delivery') && hasValidCustomerLocation) ||
                        (validSellerLocations.length > 0 && order.status !== 'Delivered' && order.status !== 'Picked up' && order.status !== 'Out for Delivery')
                    )}
                    routeOrigin={deliveryBoyLocation || undefined}
                    routeDestination={
                        order.status === 'Picked up' || order.status === 'Out for Delivery'
                            ? (hasValidCustomerLocation ? {
                                lat: customerLat!,
                                lng: customerLng!
                            } : undefined)
                            : validSellerLocations.length > 0
                                ? { lat: Number(validSellerLocations[validSellerLocations.length - 1].latitude), lng: Number(validSellerLocations[validSellerLocations.length - 1].longitude) }
                                : undefined
                    }
                    routeWaypoints={
                        order.status === 'Picked up' || order.status === 'Out for Delivery'
                            ? []
                            : validSellerLocations.length > 1
                                ? validSellerLocations.slice(0, -1).map(s => ({ lat: Number(s.latitude), lng: Number(s.longitude) }))
                                : []
                    }
                    destinationName={
                        order.status === 'Picked up' || order.status === 'Out for Delivery'
                            ? addressDisplay
                            : validSellerLocations.length > 0
                                ? validSellerLocations[0].storeName
                                : undefined
                    }
                    onRouteInfoUpdate={setRouteInfo}
                    lastUpdate={lastUpdate}
                />
                );
            })()}

            {/* Seller Locations Card with Pickup Buttons (before all sellers picked up) */}
            {showSellerLocations && sellerLocations.length > 0 && (
                <div className="p-4">
                    <div className="bg-white rounded-2xl p-5 shadow-sm border border-neutral-100">
                        <div className="flex items-center justify-between mb-4">
                            <h3 className="font-semibold text-neutral-900 flex items-center gap-2">
                                <Icons.Store size={18} className="text-neutral-500" />
                                {t("delivery.sellerPickupLocations", "Seller Pickup Locations")}
                            </h3>
                            {sellerLocations.length > 1 && (
                                <span className="text-xs font-semibold px-2 py-0.5 bg-neutral-100 text-neutral-600 rounded-full">
                                    {order?.sellerPickups?.filter((p: any) => p.pickedUpAt)?.length || 0} / {sellerLocations.length} Picked Up
                                </span>
                            )}
                        </div>
                        <div className="space-y-3">
                            {sellerLocations.map((seller: any, idx: number) => {
                                const isPickedUp = order?.sellerPickups?.some(
                                    (p: any) => (p.seller?._id?.toString() || p.seller?.toString()) === (seller.sellerId?.toString() || seller._id?.toString()) && p.pickedUpAt
                                );
                                const proximity = sellerProximity[seller.sellerId];
                                const withinRange = proximity?.withinRange || false;
                                const distance = proximity?.distance;
                                const isLoading = pickupLoading[seller.sellerId] || false;

                                return (
                                    <div key={idx} className="p-4 bg-neutral-50 rounded-xl border border-neutral-200">
                                        <div className="flex items-start justify-between mb-3">
                                            <div className="flex-1">
                                                <div className="flex items-center gap-2 mb-1">
                                                    {sellerLocations.length > 1 && (
                                                        <span className="text-xs font-bold px-1.5 py-0.5 bg-neutral-200 text-neutral-700 rounded">
                                                            #{idx + 1}
                                                        </span>
                                                    )}
                                                    <p className="font-semibold text-neutral-900">{seller.storeName}</p>
                                                    {isPickedUp && (
                                                        <span className="flex items-center gap-1 px-2 py-0.5 bg-green-100 text-green-700 rounded-full text-xs font-medium">
                                                            <Icons.CheckCircle size={12} />
                                                            {t("delivery.pickedUp", "Picked Up")}
                                                        </span>
                                                    )}
                                                </div>
                                                <p className="text-sm text-neutral-600">{seller.address}, {seller.city}</p>
                                                {distance !== undefined && (
                                                    <p className={`text-xs mt-1 font-medium ${withinRange ? 'text-green-600' :
                                                        distance < 1000 ? 'text-yellow-600' : 'text-red-600'
                                                        }`}>
                                                        {distance < 1000 ? `${distance}m away` : `${(distance / 1000).toFixed(1)}km away`} (straight line)
                                                    </p>
                                                )}
                                            </div>
                                        </div>

                                        {isOfferPending ? (
                                            <div className="w-full py-2 bg-amber-50 text-amber-800 border border-amber-200 text-center rounded-lg font-medium text-xs">
                                                Accept delivery offer above to enable pickup
                                            </div>
                                        ) : !isPickedUp ? (
                                            <button
                                                onClick={() => handleSellerPickup(seller.sellerId)}
                                                disabled={!withinRange || isLoading}
                                                className={`w-full py-2.5 rounded-lg font-semibold text-sm transition-all ${withinRange && !isLoading
                                                    ? 'bg-green-600 text-white hover:bg-green-700 active:scale-[0.98]'
                                                    : 'bg-neutral-200 text-neutral-400 cursor-not-allowed'
                                                    }`}
                                            >
                                                {isLoading
                                                    ? t("common.loading", "Confirming...")
                                                    : withinRange
                                                        ? (sellerLocations.length > 1 ? `Confirm Pickup (${idx + 1} of ${sellerLocations.length})` : t("delivery.confirmPickup", "Confirm Pickup"))
                                                        : 'Move within 500m to pickup'}
                                            </button>
                                        ) : null}
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                </div>
            )}

            <div className="p-4 space-y-4 max-w-lg mx-auto">

                {/* Status Stepper Card */}
                {currentStatusIndex !== -1 && (
                    <div className="bg-white rounded-2xl p-5 shadow-sm border border-neutral-100">
                        <div className="flex justify-between items-start mb-6">
                            <div>
                                <p className="text-neutral-500 text-xs font-medium uppercase tracking-wider mb-1">{t("delivery.process", "Process")}</p>
                                <h2 className="text-lg font-bold text-neutral-900">{t("delivery.orderProgress", "Order Progress")}</h2>
                            </div>
                        </div>

                        {/* Status Progress Bar */}
                        <div className="relative">
                            <div className="flex justify-between mb-2 relative z-10">
                                {statusFlow.map((step, idx) => (
                                    <div key={idx} className="flex flex-col items-center flex-1">
                                        <div className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold border-2 transition-all duration-300 ${idx <= currentStatusIndex
                                            ? 'bg-blue-600 border-blue-600 text-white'
                                            : 'bg-white border-neutral-200 text-neutral-300'
                                            }`}>
                                            {idx <= currentStatusIndex ? <Icons.CheckCircle size={14} /> : idx + 1}
                                        </div>
                                    </div>
                                ))}
                            </div>
                            {/* Connecting Line */}
                            <div className="absolute top-4 left-0 w-full h-0.5 bg-neutral-100 -z-0">
                                <div
                                    className="h-full bg-blue-600 transition-all duration-500"
                                    style={{ width: `${(currentStatusIndex / (statusFlow.length - 1)) * 100}%` }}
                                ></div>
                            </div>
                            <div className="flex justify-between text-[10px] text-neutral-500 font-medium mt-2">
                                {statusFlow.map((step, idx) => (
                                    <span key={idx} className={`text-center flex-1 transition-colors ${idx === currentStatusIndex ? 'text-blue-600 font-bold' : ''}`}>
                                        {getTranslatedDeliveryStatus(step, t)}
                                    </span>
                                ))}
                            </div>
                        </div>
                    </div>
                )}


                {/* Customer Details */}
                <div className="bg-white rounded-2xl p-5 shadow-sm border border-neutral-100">
                    <h3 className="font-semibold text-neutral-900 mb-4 flex items-center gap-2">
                        <Icons.User size={18} className="text-neutral-500" />
                        {t("delivery.customerDetails", "Customer Details")}
                    </h3>
                    <div className="space-y-4">
                        <div className="flex items-start gap-3">
                            <div className="w-10 h-10 rounded-full bg-blue-50 flex items-center justify-center flex-shrink-0 text-blue-600">
                                <Icons.User size={20} />
                            </div>
                            <div>
                                <p className="font-medium text-neutral-900">{order.customerName}</p>
                                <p className="text-sm text-neutral-500">{t("delivery.customer", "Customer")}</p>
                            </div>
                            <button
                                onClick={() => window.open(`tel:${order.customerPhone}`, '_system')}
                                className="ml-auto p-3 bg-green-500 text-white rounded-full hover:bg-green-600 shadow-md transition-transform hover:scale-105 active:scale-95"
                            >
                                <Icons.Phone size={20} />
                            </button>
                        </div>
                        <div className="flex items-start gap-3 pt-3 border-t border-neutral-50">
                            <div className="w-10 h-10 rounded-full bg-orange-50 flex items-center justify-center flex-shrink-0 text-orange-600">
                                <Icons.MapPin size={20} />
                            </div>
                            <div className="flex-1">
                                <p className="text-sm text-neutral-800 leading-relaxed font-medium">
                                    {(() => {
                                        // Prefer the rich deliveryAddress snapshot from the order over the flat address string
                                        if (order.deliveryAddress && typeof order.deliveryAddress === 'object') {
                                            const addr = order.deliveryAddress as any;
                                            const raw = (addr.address || addr.street || '').replace(/^Current Location,?\s*/i, '').trim();
                                            const city = (addr.city || '').trim();
                                            const pincode = (addr.pincode || '').trim();
                                            const lc = raw.toLowerCase();
                                            const extras = [];
                                            if (city && !lc.includes(city.toLowerCase())) extras.push(city);
                                            if (pincode && !lc.includes(pincode)) extras.push(pincode);
                                            return [raw, ...extras].filter(Boolean).join(', ') || 'N/A';
                                        }
                                        const rawAddr = typeof order.address === 'string'
                                            ? order.address
                                            : ((order.address as any)?.address || (order.address as any)?.street || '');
                                        return (rawAddr || 'N/A').replace(/^Current Location,?\s*/i, '');
                                    })()}
                                </p>
                                {/* Trip distance by road (store → customer): the distance the delivery charge and
                                    your pay are based on. The live "km from customer" below is a straight line from you. */}
                                {typeof (order as any).deliveryDistanceKm === 'number' && Number.isFinite((order as any).deliveryDistanceKm) && (
                                    <p className="mt-1 text-xs font-semibold text-teal-700">
                                        🛣️ Trip by road: {(order as any).deliveryDistanceKm.toFixed(2)} km (store → customer)
                                    </p>
                                )}
                                {customerLat && customerLng && customerLat !== 0 && (
                                    <div className="mt-2 flex items-center justify-between gap-2">
                                        <span className="text-[11px] font-mono text-neutral-500">
                                            📍 {Number(customerLat).toFixed(6)}, {Number(customerLng).toFixed(6)}
                                        </span>
                                        <a
                                            href={`https://www.google.com/maps/search/?api=1&query=${customerLat},${customerLng}`}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            className="inline-flex items-center gap-1 px-2.5 py-1 bg-blue-600 hover:bg-blue-700 text-white rounded-md font-semibold text-[11px] transition-colors shadow-xs"
                                        >
                                            <span>Open in Maps</span>
                                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                                                <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
                                                <polyline points="15 3 21 3 21 9" />
                                                <line x1="10" y1="14" x2="21" y2="3" />
                                            </svg>
                                        </a>
                                    </div>
                                )}
                            </div>
                        </div>
                    </div>
                </div>

                {/* Delivery Earning Card - Show only if delivered or has earning */}
                {(order.status === 'Delivered' || Number(order.deliveryEarning || 0) > 0) && (
                    <div className="bg-gradient-to-r from-green-500 to-green-600 rounded-2xl p-5 shadow-sm text-white mb-4">
                        <div className="flex justify-between items-center">
                            <div>
                                <p className="text-green-100 text-xs font-medium mb-1">{t("delivery.yourEarning", "Your Earning")}</p>
                                <h3 className="text-2xl font-bold">₹ {Number(order.deliveryEarning || 0).toFixed(2)}</h3>
                                {Number((order as any).deliveryTip || 0) > 0 && (
                                    <p className="text-green-100 text-xs mt-0.5">Includes tip ₹ {Number((order as any).deliveryTip).toFixed(2)}</p>
                                )}
                            </div>
                            <div className="bg-white/20 p-2 rounded-lg">
                                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                                    <path d="M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                                </svg>
                            </div>
                        </div>
                    </div>
                )}

                {/* Order Items */}
                <div className="bg-white rounded-2xl p-5 shadow-sm border border-neutral-100">
                    <div className="flex justify-between items-center mb-4">
                        <h3 className="font-semibold text-neutral-900 flex items-center gap-2">
                            <Icons.ShoppingBag size={18} className="text-neutral-500" />
                            {t("delivery.orderSummary", "Order Summary")}
                        </h3>
                        <span className="text-xs font-medium text-neutral-500 px-2 py-1 bg-neutral-100 rounded-md">
                            {qcItems.length} {qcItems.length === 1 ? t("delivery.item", "item") : t("delivery.items", "items")}
                        </span>
                    </div>

                    {qcItems.length === 0 ? (
                        <div className="py-6 text-center text-sm text-neutral-500 bg-neutral-50 rounded-xl">
                            No Quick Commerce items assigned to you for this delivery.
                        </div>
                    ) : (
                        <div className="space-y-3">
                            {qcItems.map((item: any, idx: number) => {
                                const unitPrice = Number(item.unitPrice ?? item.price ?? 0);
                                const quantity = Number(item.quantity ?? 1);
                                const lineTotal = typeof item.total === 'number' ? item.total : unitPrice * quantity;
                                const freeQty = Number(item?.promotion?.freeQuantity || 0);
                                const freeGrams = Number(item?.promotion?.freeWeightGrams || 0);
                                const promoDisc = Math.max(0, Number(item?.promotion?.promoDiscount || 0));
                                const netLineTotal = Math.max(0, lineTotal - promoDisc);

                                return (
                                    <div key={idx} className="flex justify-between items-center py-2 border-b border-neutral-50 last:border-0">
                                        <div className="flex items-center gap-3">
                                            <span className="w-6 h-6 rounded bg-neutral-100 flex items-center justify-center text-xs font-bold text-neutral-600">{quantity}x</span>
                                            <div className="flex flex-col">
                                                <div className="flex items-center gap-1.5 flex-wrap">
                                                    <span className="text-sm text-neutral-700 font-medium">{item.name}</span>
                                                    {freeQty > 0 && (
                                                        <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-bold">
                                                            🎁 {freeQty} FREE
                                                        </span>
                                                    )}
                                                    {freeGrams >= 50 && (
                                                        <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-bold">
                                                            🎁 +{freeGrams >= 1000 ? `${Number((freeGrams / 1000).toFixed(2))}kg` : `${freeGrams}g`} FREE
                                                        </span>
                                                    )}
                                                </div>
                                                {item.unitPrice && (
                                                    <span className="text-[11px] text-neutral-400">₹{unitPrice} each</span>
                                                )}
                                            </div>
                                        </div>
                                        <div className="text-right">
                                            {promoDisc > 0 && (
                                                <div className="text-[11px] text-neutral-400 line-through">₹{lineTotal.toFixed(2)}</div>
                                            )}
                                            <span className="text-sm font-semibold text-neutral-900">₹{netLineTotal.toFixed(2)}</span>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                    <div className="mt-4 pt-4 border-t border-dashed border-neutral-200 space-y-2">
                        <div className="flex justify-between items-center text-sm">
                            <span className="font-medium text-neutral-600">QC item subtotal</span>
                            <span className="font-semibold text-neutral-900">₹{displayedSubtotal.toFixed(2)}</span>
                        </div>
                        {promotionDiscount > 0 && (
                            <div className="flex justify-between items-center text-xs text-emerald-700">
                                <span>Offer discount applied in subtotal</span>
                                <span className="font-medium">−₹{promotionDiscount.toFixed(2)} (included)</span>
                            </div>
                        )}
                        <div className="flex justify-between items-center text-sm">
                            <span className="font-medium text-neutral-600">QC delivery / shipping</span>
                            <span className="font-semibold text-neutral-900">₹{displayedShipping.toFixed(2)}</span>
                        </div>
                        {handlingFee > 0 && (
                            <div className="flex justify-between items-center text-sm">
                                <span className="font-medium text-neutral-600">Handling fee</span>
                                <span className="font-semibold text-neutral-900">₹{handlingFee.toFixed(2)}</span>
                            </div>
                        )}
                        {smallCartFee > 0 && (
                            <div className="flex justify-between items-center text-sm">
                                <span className="font-medium text-neutral-600">Small cart fee</span>
                                <span className="font-semibold text-neutral-900">₹{smallCartFee.toFixed(2)}</span>
                            </div>
                        )}
                        {qcCodCharge > 0 && (
                            <div className="flex justify-between items-center text-sm">
                                <span className="font-medium text-neutral-600">COD charge</span>
                                <span className="font-semibold text-neutral-900">₹{qcCodCharge.toFixed(2)}</span>
                            </div>
                        )}
                        {giftPackagingFee > 0 && (
                            <div className="flex justify-between items-center text-sm">
                                <span className="font-medium text-neutral-600">Gift packaging</span>
                                <span className="font-semibold text-neutral-900">₹{giftPackagingFee.toFixed(2)}</span>
                            </div>
                        )}
                        {tipAmount > 0 && (
                            <div className="flex justify-between items-center text-sm">
                                <span className="font-medium text-green-700">Tip for you 💚</span>
                                <span className="font-semibold text-green-700">₹{tipAmount.toFixed(2)}</span>
                            </div>
                        )}
                        {couponDiscount > 0 && (
                            <div className="flex justify-between items-center text-sm">
                                <span className="font-medium text-neutral-600">Coupon discount</span>
                                <span className="font-semibold text-neutral-900">−₹{couponDiscount.toFixed(2)}</span>
                            </div>
                        )}
                        <div className="flex justify-between items-center pt-2 border-t border-neutral-100">
                            <span className="font-semibold text-neutral-700">{t("delivery.totalAmount", "Total Amount")}</span>
                            <span className="text-xl font-bold text-neutral-900">₹{customerTotal.toFixed(2)}</span>
                        </div>
                    </div>

                    {/* Payment & Cash Collection Scoping */}
                    <div className="mt-3 pt-3 border-t border-neutral-100 flex justify-between items-center text-sm">
                        <span className="text-neutral-500 font-medium">Payment Mode</span>
                        <span className={`px-2 py-0.5 rounded text-xs font-bold ${
                            isOnlineDoorstepPaid
                                ? 'bg-green-100 text-green-800'
                                : order.paymentMethod === 'COD'
                                    ? 'bg-amber-100 text-amber-800'
                                    : 'bg-green-100 text-green-800'
                        }`}>
                            {isOnlineDoorstepPaid
                                ? 'Paid Online (UPI QR)'
                                : order.paymentMethod === 'COD'
                                    ? 'Cash on Delivery'
                                    : 'Prepaid / Online'}
                        </span>
                    </div>
                    {isOnlineDoorstepPaid ? (
                        <div className="mt-2 p-3 bg-green-50 border border-green-200 rounded-xl text-xs text-green-800 font-medium text-center">
                            ✅ ₹{Number(order.qcDoorstepOnlineAmountPaid || upiPaid?.amountPaid || 0).toFixed(2)} paid online directly to Admin via UPI QR. No cash to hand over.
                        </div>
                    ) : order.paymentMethod === 'COD' ? (
                        <div className="mt-2 p-3 bg-amber-50/80 border border-amber-200 rounded-xl flex justify-between items-center">
                            <div>
                                <p className="text-xs text-amber-800 font-bold uppercase tracking-wider">Collect Cash from Customer</p>
                                <p className="text-[11px] text-amber-600">QC assigned delivery responsibility</p>
                                {walletUsed > 0 && (
                                    <p className="text-[11px] text-amber-700 font-semibold">
                                        ₹{walletUsed.toFixed(2)} already paid from customer wallet
                                    </p>
                                )}
                                {tipAmount > 0 && (
                                    <p className="text-[11px] text-green-700 font-semibold">
                                        Includes your tip ₹{tipAmount.toFixed(2)}
                                    </p>
                                )}
                                {Math.abs(unexplainedCash) > 0.005 && (
                                    <p className="text-[11px] text-amber-700 font-semibold">
                                        {unexplainedCash > 0 ? 'Includes other charges' : 'After adjustments'} ₹{Math.abs(unexplainedCash).toFixed(2)}
                                    </p>
                                )}
                            </div>
                            <span className="text-xl font-extrabold text-amber-900">
                                ₹{cashToCollect.toFixed(2)}
                            </span>
                        </div>
                    ) : (
                        <div className="mt-2 p-2.5 bg-green-50 border border-green-200 rounded-xl text-xs text-green-800 font-medium text-center">
                            ✅ Order is prepaid online. Do NOT collect any cash from the customer.
                        </div>
                    )}
                </div>

                {/* Order Info */}
                <div className="bg-white rounded-2xl p-5 shadow-sm border border-neutral-100 mb-20">
                    <div className="grid grid-cols-2 gap-4">
                        <div className="p-3 bg-neutral-50 rounded-lg">
                            <p className="text-xs text-neutral-500 mb-1">{t("delivery.orderNumber", "Order Number")}</p>
                            <p className="text-sm font-bold text-neutral-900">{order.orderId}</p>
                        </div>
                        <div className="p-3 bg-neutral-50 rounded-lg">
                            <p className="text-xs text-neutral-500 mb-1">{t("delivery.orderDate", "Order Date")}</p>
                            <p className="text-sm font-bold text-neutral-900">
                                {new Date(order.createdAt).toLocaleDateString()}
                            </p>
                        </div>
                    </div>
                </div>

            </div>

            {/* Customer Delivery OTP & COD Collection Section (only when order is Out for Delivery and has QC items) */}
            {order.status === 'Out for Delivery' && hasQcItems && (
                <div className="fixed bottom-24 left-6 right-6 z-30">
                    <div className="bg-white rounded-2xl p-4 shadow-2xl border border-neutral-200 max-h-[75vh] overflow-y-auto">
                        {isTestMode && (
                            <div className="mb-3 px-3 py-2 bg-amber-50 border border-amber-200 text-amber-900 rounded-xl text-xs font-semibold flex items-center justify-between shadow-sm">
                                <span>⚡ Development Test Mode</span>
                                <span className="text-[11px] text-amber-700">GPS verification bypassed</span>
                            </div>
                        )}

                        {/* Cash vs Online QR Selector for COD orders */}
                        {(isDoorstepCod || isOnlineDoorstepPaid) && !showOtpInput && (
                            <div className="mb-3 pb-3 border-b border-neutral-100">
                                {isOnlineDoorstepPaid ? (
                                    <div className="p-3 bg-green-50 border border-green-200 rounded-xl text-xs text-green-900">
                                        <p className="font-bold text-sm text-green-800">✅ Paid Online to Admin</p>
                                        <p className="mt-0.5 text-green-700">
                                            ₹{Number(order.qcDoorstepOnlineAmountPaid || upiPaid?.amountPaid || 0).toFixed(2)} received via UPI QR. No cash collection or handover needed. Now verify OTP to finish delivery.
                                        </p>
                                    </div>
                                ) : (
                                    <>
                                        <div className="flex items-center justify-between mb-2">
                                            <span className="text-xs font-bold uppercase tracking-wider text-neutral-600">
                                                Collect ₹{cashToCollect.toFixed(2)} via
                                            </span>
                                            <span className="text-[11px] text-neutral-500">Customer choice at door</span>
                                        </div>
                                        <div className="grid grid-cols-2 gap-2">
                                            <button
                                                type="button"
                                                disabled={upiLoading}
                                                onClick={() => handleSelectCollectionMode('CASH')}
                                                className={`py-2 px-3 rounded-xl text-xs font-bold border transition-all ${
                                                    codCollectionMode === 'CASH'
                                                        ? 'bg-amber-600 text-white border-amber-600 shadow-xs'
                                                        : 'bg-neutral-50 text-neutral-700 border-neutral-200 hover:bg-neutral-100'
                                                }`}
                                            >
                                                💵 Cash
                                            </button>
                                            <button
                                                type="button"
                                                disabled={upiLoading}
                                                onClick={() => handleSelectCollectionMode('ONLINE')}
                                                className={`py-2 px-3 rounded-xl text-xs font-bold border transition-all ${
                                                    codCollectionMode === 'ONLINE'
                                                        ? 'bg-teal-600 text-white border-teal-600 shadow-xs'
                                                        : 'bg-neutral-50 text-neutral-700 border-neutral-200 hover:bg-neutral-100'
                                                }`}
                                            >
                                                📱 Online (UPI QR)
                                            </button>
                                        </div>

                                        {codCollectionMode === 'ONLINE' && (
                                            <div className="mt-3">
                                                {!upiQr ? (
                                                    <button
                                                        type="button"
                                                        onClick={handleGenerateUpiQr}
                                                        disabled={upiLoading}
                                                        className="w-full py-2.5 rounded-xl bg-teal-600 hover:bg-teal-700 text-white font-semibold text-sm transition-colors disabled:opacity-50"
                                                    >
                                                        {upiLoading ? 'Generating QR...' : `Generate Payment QR (₹${cashToCollect.toFixed(2)})`}
                                                    </button>
                                                ) : (
                                                    <div className="p-3 bg-teal-50/70 border border-teal-200 rounded-xl text-center">
                                                        <p className="text-xs font-bold text-teal-900">
                                                            Customer scans to pay Admin ₹{Number(upiQr.amount ?? 0).toFixed(2)}
                                                        </p>
                                                        {upiQr.imageUrl ? (
                                                            <div className="my-2.5 flex justify-center">
                                                                <img
                                                                    src={upiQr.imageUrl}
                                                                    alt="UPI Payment QR"
                                                                    className="w-44 h-44 rounded-lg border border-teal-200 bg-white p-1.5 object-contain"
                                                                />
                                                            </div>
                                                        ) : (
                                                            <p className="my-2 text-xs text-teal-700">QR ID: {upiQr.qrCodeId}</p>
                                                        )}
                                                        <p className="text-[11px] text-teal-700 font-medium mb-2">
                                                            ⏳ Waiting for UPI confirmation (auto-checks every 3s)...
                                                        </p>
                                                        {upiCheckError && (
                                                            <p className="text-[11px] text-red-600 mb-2">{upiCheckError}</p>
                                                        )}
                                                        <div className="flex gap-2">
                                                            <button
                                                                type="button"
                                                                onClick={handleCheckUpiNow}
                                                                disabled={upiChecking || upiLoading}
                                                                className="flex-1 py-2 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-xs font-semibold disabled:opacity-50"
                                                            >
                                                                {upiChecking ? 'Checking...' : 'Check Payment'}
                                                            </button>
                                                            <button
                                                                type="button"
                                                                onClick={() => handleSelectCollectionMode('CASH')}
                                                                disabled={upiLoading}
                                                                className="flex-1 py-2 rounded-lg bg-white border border-neutral-300 text-neutral-700 hover:bg-neutral-100 text-xs font-semibold disabled:opacity-50"
                                                            >
                                                                Switch to Cash
                                                            </button>
                                                        </div>
                                                    </div>
                                                )}
                                            </div>
                                        )}
                                    </>
                                )}
                            </div>
                        )}

                        <p className="text-sm font-semibold text-neutral-900 mb-3">{t("delivery.customerDeliveryOtp", "Customer Delivery OTP")}</p>

                        {/* Distance indicator */}
                        {customerProximity && (
                            <p className={`text-xs mb-2 font-medium ${customerProximity.withinRange ? 'text-green-600' :
                                customerProximity.distance < 1000 ? 'text-yellow-600' : 'text-red-600'
                                }`}>
                                {customerProximity.distance < 1000
                                    ? `${customerProximity.distance}m from customer`
                                    : `${(customerProximity.distance / 1000).toFixed(1)}km from customer`}
                                {' '}(straight line, live)
                            </p>
                        )}
                        {/* Road distance (store → customer), the same figure admin shows and the fee / pay use */}
                        {typeof (order as any).deliveryDistanceKm === 'number' && Number.isFinite((order as any).deliveryDistanceKm) && (
                            <p className="text-xs mb-2 font-semibold text-teal-700">
                                🛣️ Trip by road: {(order as any).deliveryDistanceKm.toFixed(2)} km (store → customer)
                            </p>
                        )}

                        {/* 4-digit OTP Input - Always visible but disabled until OTP is sent */}
                        <input
                            type="text"
                            value={otpValue}
                            onChange={(e) => setOtpValue(e.target.value.replace(/\D/g, '').slice(0, 4))}
                            placeholder="Enter 4-digit OTP"
                            disabled={!showOtpInput}
                            className={`w-full px-4 py-3 border rounded-xl text-lg font-semibold text-center mb-3 focus:outline-none focus:ring-2 focus:ring-blue-500 ${showOtpInput ? 'border-neutral-300 bg-white' : 'border-neutral-200 bg-neutral-100 text-neutral-400'
                                }`}
                            maxLength={4}
                        />

                        <div className="flex gap-3">
                            {!showOtpInput ? (
                                <button
                                    onClick={handleSendOtp}
                                    disabled={!getOtpEnabled || otpSending || (isDoorstepCod && codCollectionMode === 'ONLINE' && !isOnlineDoorstepPaid)}
                                    className={`flex-1 py-3 rounded-xl font-semibold transition-all ${getOtpEnabled && !otpSending && !(isDoorstepCod && codCollectionMode === 'ONLINE' && !isOnlineDoorstepPaid)
                                        ? 'bg-green-600 text-white hover:bg-green-700 active:scale-[0.98]'
                                        : 'bg-neutral-200 text-neutral-400 cursor-not-allowed'
                                        }`}
                                >
                                    {otpSending
                                        ? t("delivery.sending", "Sending...")
                                        : (isDoorstepCod && codCollectionMode === 'ONLINE' && !isOnlineDoorstepPaid)
                                            ? 'Complete UPI payment or switch to Cash'
                                            : getOtpEnabled
                                                ? t("delivery.getOtp", "Get OTP")
                                                : 'Move within 500m to get OTP'}
                                </button>
                            ) : (
                                <>
                                    <button
                                        onClick={() => {
                                            setShowOtpInput(false);
                                            setOtpValue('');
                                        }}
                                        className="flex-1 py-3 rounded-xl bg-neutral-200 text-neutral-700 font-semibold hover:bg-neutral-300 transition-colors"
                                    >
                                        {t("delivery.cancel", "Cancel")}
                                    </button>
                                    <button
                                        onClick={handleVerifyOtp}
                                        className="flex-1 py-3 rounded-xl bg-blue-600 text-white font-semibold hover:bg-blue-700 transition-colors"
                                        disabled={otpVerifying || otpValue.length !== 4}
                                    >
                                        {otpVerifying ? t("delivery.verifying", "Verifying...") : t("delivery.verifyOtp", "Verify OTP")}
                                    </button>
                                </>
                            )}
                        </div>
                    </div>
                </div>
            )}

            {/* Floating Glassmorphic Action Button Dock - Order Taken button or status update */}
            {/* Hide this button when order is "Out for Delivery" because OTP section is shown instead */}
            {/* "Picked up" set by admin/seller: rider continues with "Start Delivery" (-> Out for Delivery -> OTP) */}
            {!isOfferPending && nextStatus && hasQcItems && order.status !== 'Out for Delivery' && !showOtpInput && (
                <div className="fixed bottom-24 left-6 right-6 z-30">
                    <button
                        onClick={() => handleStatusChange(nextStatus)}
                        className="w-full py-4 rounded-2xl bg-black/75 backdrop-blur-md border border-white/20 shadow-[0_8px_32px_0_rgba(0,0,0,0.3)] text-white font-bold text-lg transition-transform active:scale-[0.98] flex items-center justify-center gap-3 overflow-hidden group"
                        disabled={loading}
                    >
                        <span className="relative z-10">
                            {loading ? 'Updating...' : nextStatus === 'Picked up' ? t("delivery.orderTaken", "Order Taken") : nextStatus === 'Out for Delivery' ? t("delivery.startDelivery", "Start Delivery") : `Mark as ${getTranslatedDeliveryStatus(nextStatus, t)}`}
                        </span>
                        {!loading && <div className="w-8 h-8 rounded-full bg-white/20 flex items-center justify-center relative z-10 group-hover:bg-white/30 transition-colors">
                            <Icons.ChevronLeft className="rotate-180" size={18} />
                        </div>}
                        <div className="absolute inset-0 bg-gradient-to-tr from-white/5 to-transparent pointer-events-none"></div>
                    </button>
                </div>
            )}
        </div>
    );
}
