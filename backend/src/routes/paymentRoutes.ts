import { Router } from 'express';
import { authenticate, requireUserType } from '../middleware/auth';
import { Request, Response } from 'express';
import { createRazorpayOrder, capturePayment, handleWebhook } from '../services/paymentService';
import Order from '../models/Order';
import { getCommerceChannels } from '../services/commerceChannelService';
import { getOnlineAmountDue } from '../services/financeMath';

const router = Router();

/**
 * Create Razorpay order for payment
 */
router.post('/create-order', authenticate, requireUserType('Customer'), async (req: Request, res: Response) => {
    try {
        const { orderId } = req.body;

        if (!orderId) {
            return res.status(400).json({
                success: false,
                message: 'Order ID is required',
            });
        }

        const order = await Order.findById(orderId);
        if (!order) {
            return res.status(404).json({
                success: false,
                message: 'Order not found',
            });
        }

        // Verify order belongs to customer
        if (order.customer.toString() !== req.user!.userId) {
            return res.status(403).json({
                success: false,
                message: 'Unauthorized access to order',
            });
        }

        const channelSettings = await getCommerceChannels({ bypassCache: true });
        if ((order.orderType === 'QUICK_COMMERCE' || order.orderType === 'MIXED') && !channelSettings.quickCommerceEnabled) {
            return res.status(400).json({
                success: false,
                message: 'Quick Commerce is currently unavailable. Please try again later.',
            });
        }
        if ((order.orderType === 'ECOMMERCE' || order.orderType === 'MIXED') && !channelSettings.ecommerceEnabled) {
            return res.status(400).json({
                success: false,
                message: 'E-Commerce is currently unavailable. Please try again later.',
            });
        }

        if (['Cancelled', 'Returned', 'Delivered'].includes(String(order.status))) {
            return res.status(400).json({
                success: false,
                message: 'This order can no longer be paid online.',
            });
        }
        const isCodOrder = String(order.paymentMethod || '').toUpperCase() === 'COD';

        if (isCodOrder && (order as any).doorstepQrCodeId && !(order as any).qcDoorstepOnlinePaid) {
            try {
                const { reconcileDoorstepQrForCustomerCheckout, DeliveryCodQrError } = await import('../services/deliveryCodQrService');
                try {
                    const qrCheck = await reconcileDoorstepQrForCustomerCheckout(String(order._id), req.app.get('io'));
                    if (qrCheck.alreadyPaidViaQr) {
                        return res.status(400).json({
                            success: false,
                            message: 'Payment was already received via UPI QR. Please refresh this page.',
                        });
                    }
                } catch (qrErr: any) {
                    if (qrErr instanceof DeliveryCodQrError) {
                        return res.status(qrErr.statusCode).json({ success: false, message: qrErr.message });
                    }
                    throw qrErr;
                }
            } catch (reconcileErr: any) {
                console.warn('Doorstep QR reconcile check failed before Pay Now:', reconcileErr?.message || reconcileErr);
            }
        }

        const payableAmount = isCodOrder
            ? Math.round(Number(order.codAmountPending ?? getOnlineAmountDue(order)) * 100) / 100
            : getOnlineAmountDue(order);

        if (order.paymentStatus === 'Paid' || payableAmount <= 0) {
            return res.status(400).json({
                success: false,
                message: 'Order is already fully paid',
            });
        }

        const result = await createRazorpayOrder(
            orderId,
            payableAmount,
            'INR',
            isCodOrder ? { intent: 'COD_PAY_NOW' } : undefined,
        );

        if (!result.success) {
            return res.status(400).json(result);
        }

        if (isCodOrder && result.data?.razorpayOrderId) {
            await Order.updateOne(
                { _id: order._id, paymentMethod: 'COD' },
                { $set: { codPayNowRazorpayOrderId: result.data.razorpayOrderId } },
            );
        }

        return res.status(200).json(result);
    } catch (error: any) {
        console.error('Error creating Razorpay order:', error);
        return res.status(500).json({
            success: false,
            message: error.message || 'Failed to create payment order',
        });
    }
});

/**
 * Verify payment after Razorpay checkout
 */
router.post('/verify', authenticate, requireUserType('Customer'), async (req: Request, res: Response) => {
    try {
        const { orderId, razorpayOrderId, razorpayPaymentId, razorpaySignature } = req.body;

        if (!orderId || !razorpayOrderId || !razorpayPaymentId || !razorpaySignature) {
            return res.status(400).json({
                success: false,
                message: 'Missing required payment verification parameters',
            });
        }

        const order = await Order.findById(orderId);
        if (!order) {
            return res.status(404).json({
                success: false,
                message: 'Order not found',
            });
        }

        // Verify order belongs to customer
        if (order.customer.toString() !== req.user!.userId) {
            return res.status(403).json({
                success: false,
                message: 'Unauthorized access to order',
            });
        }

        const io = req.app.get('io');
        const result = await capturePayment(
            orderId,
            razorpayOrderId,
            razorpayPaymentId,
            razorpaySignature,
            io
        );

        if (!result.success) {
            return res.status(400).json(result);
        }

        return res.status(200).json(result);
    } catch (error: any) {
        console.error('Error verifying payment:', error);
        return res.status(500).json({
            success: false,
            message: error.message || 'Failed to verify payment',
        });
    }
});

/**
 * Razorpay webhook endpoint
 */
router.post('/webhook', async (req: Request, res: Response) => {
    try {
        const signature = req.headers['x-razorpay-signature'] as string;

        if (!signature) {
            return res.status(400).json({
                success: false,
                message: 'Missing webhook signature',
            });
        }

        const io = req.app.get('io');
        const eventId = typeof req.headers['x-razorpay-event-id'] === 'string'
            ? req.headers['x-razorpay-event-id']
            : undefined;
        const result = await handleWebhook(req.body, signature, io, (req as any).rawBody, eventId);

        if (!result.success) {
            const statusCode = (result as any).retryable ? 500 : 400;
            return res.status(statusCode).json(result);
        }

        return res.status(200).json(result);
    } catch (error: any) {
        console.error('Error handling webhook:', error);
        return res.status(500).json({
            success: false,
            message: error.message || 'Failed to handle webhook',
        });
    }
});

export default router;
