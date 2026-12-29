import { Request, Response } from "express";
import { asyncHandler } from "../../../utils/asyncHandler";
import Notification from "../../../models/Notification";
// import mongoose from "mongoose";

/**
 * Get Notifications
 * Fetches notifications for the logged-in delivery partner
 */
export const getNotifications = asyncHandler(async (req: Request, res: Response) => {
    const deliveryId = req.user?.userId;

    const notifications = await Notification.find({
        recipientType: "Delivery",
        $or: [
            { recipientId: deliveryId },
            { recipientId: null } // Broadcasts to all delivery partners
        ]
    })
        .sort({ createdAt: -1 })
        .limit(50)
        .lean();

    const mapped = notifications.map((n: any) => ({
        ...n,
        isRead: Boolean(
            n.isRead ||
            (Array.isArray(n.readBy) && n.readBy.some((id: any) => String(id) === String(deliveryId)))
        ),
    }));

    return res.status(200).json({
        success: true,
        data: mapped
    });
});

/**
 * Mark Notification as Read
 */
export const markNotificationRead = asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params;
    const deliveryId = req.user?.userId;

    const notification = await Notification.findOne({
        _id: id,
        recipientType: "Delivery",
        $or: [
            { recipientId: deliveryId },
            { recipientId: null },
            { recipientId: { $exists: false } }
        ]
    });

    if (!notification) {
        return res.status(404).json({
            success: false,
            message: "Notification not found or access denied"
        });
    }

    if (notification.recipientId && notification.recipientId.toString() === String(deliveryId)) {
        notification.isRead = true;
        notification.readAt = new Date();
        await notification.save();
    } else {
        await Notification.updateOne(
            { _id: notification._id },
            { $addToSet: { readBy: deliveryId } }
        );
    }

    return res.status(200).json({
        success: true,
        message: "Notification marked as read"
    });
});
