import { Server as SocketIOServer } from 'socket.io';
import { Server as HttpServer } from 'http';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import { handleOrderAcceptance, handleOrderRejection } from '../services/orderNotificationService';
import Order from '../models/Order';
import DeliveryTracking from '../models/DeliveryTracking';
import Delivery from '../models/Delivery';

// In-memory cache for order destinations (lat, lng) to avoid DB reads on every update
// Key: orderId, Value: { latitude, longitude }
const orderDestinationsCache = new Map<string, { latitude: number; longitude: number }>();

// Throttler for DB updates
// Key: orderId, Value: last timestamp
const locationUpdateThrottler = new Map<string, number>();
/**
 * Per-rider throttle for saving Delivery.location from live order tracking. Admin "Live Tracking"
 * and rider assignment read Delivery.location; before this it only changed through the
 * background 30 s update, so a rider who had left could still show at the warehouse for minutes.
 */
const riderLocationSaveThrottler = new Map<string, number>();
const RIDER_LOCATION_SAVE_MS = 10000;

// Haversine formula to calculate distance
const calculateDistance = (lat1: number, lon1: number, lat2: number, lon2: number): number => {
    const R = 6371e3; // Earth's radius in meters
    const φ1 = (lat1 * Math.PI) / 180;
    const φ2 = (lat2 * Math.PI) / 180;
    const Δφ = ((lat2 - lat1) * Math.PI) / 180;
    const Δλ = ((lon2 - lon1) * Math.PI) / 180;

    const a =
        Math.sin(Δφ / 2) * Math.sin(Δφ / 2) +
        Math.cos(φ1) * Math.cos(φ2) * Math.sin(Δλ / 2) * Math.sin(Δλ / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

    return R * c; // Distance in meters
};

// Calculate ETA (assuming 30 km/h)
const calculateETA = (distanceInMeters: number): number => {
    const averageSpeedKmh = 30;
    const averageSpeedMs = (averageSpeedKmh * 1000) / 60; // meters per minute
    return Math.ceil(distanceInMeters / averageSpeedMs);
};

export const initializeSocket = (httpServer: HttpServer) => {
    const io = new SocketIOServer(httpServer, {
        cors: {
            origin: (origin, callback) => {
                // Allow requests with no origin (like mobile apps or server-to-server)
                if (!origin) return callback(null, true);

                // Always allow any localhost / loopback port and Capacitor/Ionic native webviews
                if (
                    origin === 'capacitor://localhost' ||
                    origin === 'ionic://localhost' ||
                    origin.startsWith('http://localhost:') ||
                    origin.startsWith('http://127.0.0.1:') ||
                    origin.startsWith('https://localhost:') ||
                    origin.startsWith('https://127.0.0.1:') ||
                    /^https?:\/\/(localhost|127\.0\.0\.1)(:[0-9]+)?$/.test(origin)
                ) {
                    return callback(null, true);
                }

                // In production or custom domains, check against allowed origins
                const envFrontend = process.env.FRONTEND_URL || "";
                const envCors = process.env.CORS_ORIGINS || "";
                const allAllowedOrigins = [
                    ...envFrontend.split(","),
                    ...envCors.split(","),
                    "http://localhost:5173",
                    "http://localhost:5174",
                    "http://localhost:5175",
                    "http://localhost:3000"
                ]
                    .map((url) => url.trim().replace(/^['"]|['"]$/g, ""))
                    .filter((url) => url.length > 0);

                if (allAllowedOrigins.length === 0 || process.env.NODE_ENV !== 'production') {
                    return callback(null, true);
                }

                // Normalize origins for comparison (remove trailing slash, lowercase)
                const normalizeUrl = (url: string) => url.replace(/^['"]|['"]$/g, '').replace(/\/$/, '').toLowerCase();
                const normalizedOrigin = normalizeUrl(origin);

                // Check if origin matches any allowed origin
                const isAllowed = allAllowedOrigins.some((allowedOrigin) => {
                    const normalizedAllowed = normalizeUrl(allowedOrigin);

                    // Exact match
                    if (normalizedOrigin === normalizedAllowed) return true;

                    // Support for www and non-www variants
                    if (normalizedAllowed.includes("www.")) {
                        const nonWww = normalizedAllowed.replace("www.", "");
                        if (normalizedOrigin === nonWww) return true;
                    } else {
                        const withWww = normalizedAllowed.replace(/^(https?:\/\/)/, "$1www.");
                        if (normalizedOrigin === withWww) return true;
                    }
                    return false;
                });

                if (!isAllowed) {
                    console.warn(`⚠️ Socket.io connection rejected from origin: ${origin}. Allowed origins: ${allAllowedOrigins.join(', ')}`);
                    console.warn(`⚠️ Normalized origin: ${normalizedOrigin}`);
                } else {
                    console.log(`✅ Socket.io connection allowed from origin: ${origin}`);
                }

                return callback(null, isAllowed);
            },
            methods: ['GET', 'POST'],
            credentials: true,
        },
        // Production-specific Socket.io configuration
        allowEIO3: true, // Allow Engine.IO v3 clients
        pingTimeout: 60000, // 60 seconds
        pingInterval: 25000, // 25 seconds
        transports: ['websocket', 'polling'], // Allow both transports
        upgradeTimeout: 30000, // 30 seconds for upgrade
    });

    // Authentication middleware
    io.use(async (socket, next) => {
        const token = socket.handshake.auth.token;

        if (!token) {
            return next();
        }

        try {
            const decoded: any = jwt.verify(token, process.env.JWT_SECRET as string);
            if (!decoded?.userId || !mongoose.Types.ObjectId.isValid(String(decoded.userId))) {
                return next(new Error('Authentication error'));
            }

            let resolvedTokenVersion: number | undefined;
            if (decoded.userType === 'Customer') {
                const Customer = (await import('../models/Customer')).default;
                const c = await Customer.findById(decoded.userId).select('status tokenVersion').lean();
                resolvedTokenVersion = c ? Number((c as any).tokenVersion ?? 0) : undefined;
                if (!c || c.status === 'Inactive') return next(new Error('Authentication error'));
            } else if (decoded.userType === 'Delivery') {
                const Delivery = (await import('../models/Delivery')).default;
                const d = await Delivery.findById(decoded.userId).select('status tokenVersion').lean();
                resolvedTokenVersion = d ? Number((d as any).tokenVersion ?? 0) : undefined;
                if (!d) return next(new Error('Authentication error'));
            } else if (decoded.userType === 'Seller') {
                const Seller = (await import('../models/Seller')).default;
                const s = await Seller.findById(decoded.userId).select('status tokenVersion').lean();
                resolvedTokenVersion = s ? Number((s as any).tokenVersion ?? 0) : undefined;
                if (!s) return next(new Error('Authentication error'));
            } else if (decoded.userType === 'Admin') {
                const Admin = (await import('../models/Admin')).default;
                const a = await Admin.findById(decoded.userId).select('role tokenVersion').lean();
                resolvedTokenVersion = a ? Number((a as any).tokenVersion ?? 0) : undefined;
                if (!a || (decoded.role && a.role !== decoded.role)) {
                    return next(new Error('Authentication error'));
                }
            }

            if (
                resolvedTokenVersion !== undefined &&
                ((typeof decoded.tokenVersion === 'number' && decoded.tokenVersion !== resolvedTokenVersion) ||
                    (typeof decoded.tokenVersion !== 'number' && resolvedTokenVersion > 0))
            ) {
                return next(new Error('Authentication error'));
            }

            (socket as any).user = decoded;
            next();
        } catch (error) {
            next(new Error('Authentication error'));
        }
    });

    io.on('connection', (socket) => {
        const authenticatedUser = (socket as any).user;
        if (authenticatedUser?.userType === 'Customer' && authenticatedUser.userId) {
            // The room name is derived exclusively from the verified JWT. Clients
            // cannot subscribe to another customer's private support events.
            socket.join(`customer-${String(authenticatedUser.userId)}`);
            socket.emit('customer-support-ready', { success: true });
        }

        if (process.env.NODE_ENV !== 'production') {
            console.log('✅ Socket connected:', socket.id, 'User:', (socket as any).user?.userId || 'Unauthenticated');
        }

        // Customer / User subscribes to order tracking
        socket.on('track-order', async (orderId: string) => {
            const user = (socket as any).user;

            if (!user) {
                console.warn(`⚠️ Unauthenticated socket tried to track order: ${orderId}`);
                socket.emit('tracking-error', { message: 'Authentication required' });
                return;
            }
            if (!orderId || !mongoose.Types.ObjectId.isValid(orderId)) {
                socket.emit('tracking-error', { message: 'Invalid order ID' });
                return;
            }

            try {
                const order = await Order.findById(orderId);

                if (!order) {
                    console.warn(`⚠️ Socket tracking order not found: ${orderId}`);
                    socket.emit('tracking-error', { message: 'Order not found' });
                    return;
                }

                // Check authorization for Customer owner, assigned Delivery partner, Admin, or Seller
                const userIdStr = String(user.userId);
                const isCustomerOwner = order.customer?.toString() === userIdStr;
                const isAssignedDelivery = order.deliveryBoy?.toString() === userIdStr;
                const isAdmin = user.userType === 'Admin' || user.role === 'admin';
                const isSellerOwner = order.acceptedSellerIds?.some((sId: any) => sId.toString() === userIdStr);

                if (!isCustomerOwner && !isAssignedDelivery && !isAdmin && !isSellerOwner) {
                    console.warn(`⚠️ User ${user.userId} (${user.userType}) unauthorized for order: ${orderId}`);
                    socket.emit('tracking-error', { message: 'Unauthorized or order not found' });
                    return;
                }

                console.log(`📦 User ${user.userId} (${user.userType}) tracking order: ${orderId}`);
                socket.join(`order-${orderId}`);

                // Send acknowledgment
                socket.emit('tracking-started', {
                    orderId,
                    message: 'Live tracking started',
                });

                // Send the rider's last known position right away. Live updates only reach
                // viewers already in the room, so a customer opening tracking saw no rider until
                // the next GPS update (none at all while the rider app was in the background).
                // The timestamp is the real fix time, so the map's "weak GPS" notice still works.
                const isActiveDelivery = !['Delivered', 'Cancelled', 'Rejected', 'Returned'].includes(String(order.status));
                if (isActiveDelivery && order.deliveryBoy) {
                    const tracking: any = await DeliveryTracking.findOne({ order: orderId }).lean();
                    const loc = tracking?.currentLocation;
                    const fixTime = loc?.timestamp ? new Date(loc.timestamp).getTime() : 0;
                    if (loc?.latitude && loc?.longitude && Date.now() - fixTime < 30 * 60 * 1000) {
                        socket.emit('location-update', {
                            orderId,
                            location: { latitude: loc.latitude, longitude: loc.longitude, timestamp: loc.timestamp },
                            eta: tracking.eta ?? 0,
                            distance: tracking.distance ?? 0,
                            status: tracking.status || 'in_transit',
                        });
                    }
                }
            } catch (error) {
                console.error(`❌ Error in track-order for order ${orderId}:`, error);
                socket.emit('tracking-error', { message: 'Internal server error' });
            }
        });

        // Customer unsubscribes from order tracking
        socket.on('stop-tracking', (orderId: string) => {
            console.log(`🛑 Stopped tracking order: ${orderId}`);
            socket.leave(`order-${orderId}`);
        });

        // Delivery / authorized users subscribe to order-status room updates
        socket.on('join-order-room', async (orderId: string) => {
            const user = (socket as any).user;
            if (!user || !orderId || !mongoose.Types.ObjectId.isValid(String(orderId))) {
                return;
            }
            try {
                const order = await Order.findById(orderId).select('customer deliveryBoy acceptedSellerIds status').lean();
                if (!order) return;
                const userIdStr = String(user.userId);
                const isAllowed =
                    user.userType === 'Admin' ||
                    user.role === 'admin' ||
                    order.customer?.toString() === userIdStr ||
                    order.deliveryBoy?.toString() === userIdStr ||
                    // Unassigned riders are NOT admitted: this room later carries the customer's delivery OTP
                    order.acceptedSellerIds?.some((sId: any) => sId.toString() === userIdStr);
                if (!isAllowed) return;
                socket.join(`order-${orderId}`);
            } catch (err) {
                console.error(`Error in join-order-room for order ${orderId}:`, err);
            }
        });

        // Delivery partner joins their active deliveries room (strictly scoped to own JWT userId)
        socket.on('join-delivery-room', (deliveryPartnerId: string) => {
            const user = (socket as any).user;
            const targetId = String(deliveryPartnerId || '').trim();
            if (!user || user.userType !== 'Delivery' || String(user.userId) !== targetId) {
                return;
            }
            socket.join(`delivery-${targetId}`);
        });

        // Admin joins their notification room
        socket.on('join-admin-room', () => {
            const user = (socket as any).user;
            if (!user || user.userType !== 'Admin') {
                console.warn(`⚠️ Non-admin socket ${socket.id} attempted to join the admin room`);
                socket.emit('joined-admin-room', {
                    success: false,
                    message: 'Admin authentication required',
                });
                return;
            }

            socket.join('admin');
            if (process.env.NODE_ENV !== 'production') {
                console.log(`🛡️ Admin ${user.userId} joined notifications room: socket ${socket.id}`);
            }
            socket.emit('joined-admin-room', {
                success: true,
                message: 'Successfully joined admin notifications room',
            });
        });

        // Seller joins their notification room (strictly scoped to own JWT userId)
        socket.on('join-seller-room', (sellerId: string) => {
            const user = (socket as any).user;
            const normalizedSellerId = String(sellerId || '').trim();
            if (!user || user.userType !== 'Seller' || String(user.userId) !== normalizedSellerId) {
                socket.emit('joined-seller-room', {
                    success: false,
                    message: 'Unauthorized',
                });
                return;
            }
            socket.join(`seller-${normalizedSellerId}`);

            socket.emit('joined-seller-room', {
                success: true,
                message: 'Successfully joined seller notifications room',
                sellerId: normalizedSellerId
            });
        });

        // Delivery boy joins notification room (strictly scoped to own JWT userId)
        socket.on('join-delivery-notifications', (deliveryBoyId: string) => {
            const user = (socket as any).user;
            const normalizedDeliveryBoyId = String(deliveryBoyId || '').trim();
            if (!user || user.userType !== 'Delivery' || String(user.userId) !== normalizedDeliveryBoyId) {
                socket.emit('joined-notifications-room', {
                    success: false,
                    message: 'Unauthorized',
                });
                return;
            }

            socket.join('delivery-notifications');
            socket.join(`delivery-${normalizedDeliveryBoyId}`);

            socket.emit('joined-notifications-room', {
                success: true,
                message: 'Successfully joined delivery notifications room',
                deliveryBoyId: normalizedDeliveryBoyId
            });
        });

        // Handle order acceptance (verified against authenticated Delivery userId)
        socket.on('accept-order', async (data: { orderId: string; deliveryBoyId: string }) => {
            const user = (socket as any).user;
            const targetId = String(data?.deliveryBoyId || '').trim();
            if (!user || user.userType !== 'Delivery' || String(user.userId) !== targetId) {
                socket.emit('accept-order-response', { success: false, message: 'Unauthorized' });
                return;
            }
            try {
                const result = await handleOrderAcceptance(io, data.orderId, targetId);
                socket.emit('accept-order-response', result);
            } catch (error) {
                console.error('❌ Error in accept-order handler:', error);
                socket.emit('accept-order-response', { success: false, message: 'Internal server error' });
            }
        });

        // Handle order rejection (verified against authenticated Delivery userId)
        socket.on('reject-order', async (data: { orderId: string; deliveryBoyId: string }) => {
            const user = (socket as any).user;
            const targetId = String(data?.deliveryBoyId || '').trim();
            if (!user || user.userType !== 'Delivery' || String(user.userId) !== targetId) {
                socket.emit('reject-order-response', { success: false, message: 'Unauthorized', allRejected: false });
                return;
            }
            try {
                const result = await handleOrderRejection(io, data.orderId, targetId);
                socket.emit('reject-order-response', result);
            } catch (error) {
                console.error('❌ Error in reject-order handler:', error);
                socket.emit('reject-order-response', { success: false, message: 'Internal server error', allRejected: false });
            }
        });

        // Handle delivery location update (optimized)
        socket.on('update-location', async (data: { orderId: string; latitude: number; longitude: number }) => {
            if (!data || typeof data !== 'object') return;
            const { orderId, latitude, longitude } = data;
            const deliveryBoyId = (socket as any).user?.userId;
            const latNum = latitude === null || (latitude as unknown) === '' ? NaN : Number(latitude);
            const lngNum = longitude === null || (longitude as unknown) === '' ? NaN : Number(longitude);

            if (
                !deliveryBoyId ||
                !orderId ||
                !mongoose.Types.ObjectId.isValid(orderId) ||
                !Number.isFinite(latNum) ||
                !Number.isFinite(lngNum) ||
                latNum < -90 ||
                latNum > 90 ||
                lngNum < -180 ||
                lngNum > 180
            ) return;

            try {
                // 1. Verify Delivery Boy is assigned to this order
                const order = await Order.findOne({ _id: orderId, deliveryBoy: deliveryBoyId }).select('deliveryAddress status');
                if (!order) {
                    console.warn(`⚠️ Unauthorized location update attempt from ${deliveryBoyId} for order ${orderId}`);
                    return;
                }

                // 2. Get Destination (from cache or DB)
                let destination = orderDestinationsCache.get(orderId);

                if (!destination && order.deliveryAddress) {
                    destination = {
                        latitude: order.deliveryAddress.latitude || 0,
                        longitude: order.deliveryAddress.longitude || 0
                    };
                    orderDestinationsCache.set(orderId, destination);

                    // Clear cache after 2 hours (cleanup)
                    setTimeout(() => orderDestinationsCache.delete(orderId), 2 * 60 * 60 * 1000);
                }

                // 3. Calculate Distance & ETA
                let distance = 0;
                let eta = 0;
                if (destination) {
                    distance = calculateDistance(latitude, longitude, destination.latitude, destination.longitude);
                    eta = calculateETA(distance);
                }

                // 4. Determine Status (Simplified)
                let status = 'in_transit';
                if (distance < 100) status = 'nearby';
                // Note: We don't change to 'picked_up'/'delivered' here as those are state transitions, not just location updates

                // 5. Broadcast Immediately (Fast Path)
                const locationUpdatePayload = {
                    orderId,
                    location: { latitude, longitude, timestamp: new Date() },
                    eta,
                    distance,
                    status
                };

                io.to(`order-${orderId}`).emit('location-update', locationUpdatePayload);

                // 5b. Keep the rider's own saved location current (admin tracking map, assignment)
                const riderKey = String(deliveryBoyId);
                const lastRiderSave = riderLocationSaveThrottler.get(riderKey) || 0;
                const lat = Number(latitude);
                const lng = Number(longitude);
                if (
                    Date.now() - lastRiderSave > RIDER_LOCATION_SAVE_MS &&
                    Number.isFinite(lat) && Number.isFinite(lng) &&
                    Math.abs(lat) <= 90 && Math.abs(lng) <= 180
                ) {
                    riderLocationSaveThrottler.set(riderKey, Date.now());
                    Delivery.updateOne(
                        { _id: deliveryBoyId },
                        { $set: { location: { type: 'Point', coordinates: [lng, lat] } } },
                    ).catch((e: any) => console.error('Error saving rider location:', e?.message || e));
                }

                // 6. Throttled DB Update (Slow Path)
                const lastUpdate = locationUpdateThrottler.get(orderId) || 0;
                const now = Date.now();

                if (now - lastUpdate > 30000) { // 30 seconds throttle
                    locationUpdateThrottler.set(orderId, now);

                    try {
                        let tracking = await DeliveryTracking.findOne({ order: orderId });

                        if (!tracking) {
                            tracking = new DeliveryTracking({
                                order: orderId,
                                deliveryBoy: deliveryBoyId,
                                latitude,
                                longitude,
                                currentLocation: { latitude, longitude, timestamp: new Date() },
                                route: [{ lat: latitude, lng: longitude }],
                                status: status as any
                            });
                        } else {
                            tracking.currentLocation = { latitude, longitude, timestamp: new Date() };
                            tracking.latitude = latitude;
                            tracking.longitude = longitude;
                            tracking.route.push({ lat: latitude, lng: longitude });
                            if (tracking.route.length > 50) tracking.route = tracking.route.slice(-50);
                            tracking.distance = distance;
                            tracking.eta = eta;
                            // Only update status if it's a spatial status (nearby/in_transit), don't override Delivered/Picked Up
                            if (tracking.status !== 'delivered' && tracking.status !== 'picked_up' && tracking.status !== 'idle') {
                                tracking.status = status as any;
                            }
                        }
                        await tracking.save();
                    } catch (dbError) {
                        console.error('Error syncing location to DB:', dbError);
                    }
                }
            } catch (err) {
                console.error('Error in socket location update:', err);
            }
        });

        // Handle disconnection
        socket.on('disconnect', (reason) => {
            const isNormalDisconnect = ['transport close', 'client namespace disconnect', 'ping timeout', 'transport error'].includes(reason);
            if (!isNormalDisconnect || process.env.NODE_ENV !== 'production') {
                console.log(`🔌 Socket disconnected: ${socket.id} (Reason: ${reason})`);
            }
        });

        // Error handling
        socket.on('error', (error) => {
            console.error('Socket error:', error);
        });

        // Handle connection errors
        socket.on('connect_error', (error) => {
            console.error('Socket connection error:', error.message);
        });
    });

    console.log('🔌 Socket.io initialized');
    return io;
};

// Helper function to clear order cache when status changes
export const clearOrderCache = (orderId: string) => {
    orderDestinationsCache.delete(orderId);
    locationUpdateThrottler.delete(orderId);
};

// Helper function to emit location updates
export const emitLocationUpdate = (
    io: SocketIOServer,
    orderId: string,
    data: {
        location: { latitude: number; longitude: number; timestamp: Date };
        eta: number;
        distance: number;
        status: string;
    }
) => {
    io.to(`order-${orderId}`).emit('location-update', {
        orderId,
        ...data,
        timestamp: new Date(),
    });
};
