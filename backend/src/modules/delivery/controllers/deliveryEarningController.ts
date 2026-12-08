import { Request, Response } from "express";
import { asyncHandler } from "../../../utils/asyncHandler";

import mongoose from "mongoose";
import WithdrawRequest from "../../../models/WithdrawRequest";
import Delivery from "../../../models/Delivery";
import AppSettings from "../../../models/AppSettings";
import { createWithdrawalRequest } from "../../../services/walletManagementService";

/**
 * Get Earnings History
 */
export const getEarningsHistory = asyncHandler(async (req: Request, res: Response) => {
    const deliveryId = req.user?.userId;
    const objectId = new mongoose.Types.ObjectId(deliveryId);

    const { default: Commission } = await import("../../../models/Commission");

    // Aggregation to group earnings by day
    // Use Commission Model
    const earnings = await Commission.aggregate([
        {
            $match: {
                deliveryBoy: objectId,
                type: "DELIVERY_BOY",
                // Same basis as the delivery dashboard (rider earnings are credited when created)
                status: { $ne: "Cancelled" }
            }
        },
        {
            $group: {
                _id: {
                    // IST business day (UTC grouping put 00:00–05:30 IST deliveries on the previous day)
                    $dateToString: { format: "%Y-%m-%d", date: "$createdAt", timezone: "Asia/Kolkata" }
                },
                amount: { $sum: '$commissionAmount' },
                deliveries: { $sum: 1 }
            }
        },
        { $sort: { _id: -1 } }, // Sort by date descending
        { $limit: 30 } // Last 30 days
    ]);

    // B-1 tips are credited to the wallet separately from commissions. Include them per IST day
    // so the earnings list adds up to what reached the wallet.
    const { default: Order } = await import("../../../models/Order");
    const tipDays = await Order.aggregate([
        { $match: { tipCreditedTo: objectId, tipCreditedAt: { $ne: null }, tipAmount: { $gt: 0 } } },
        {
            $group: {
                _id: { $dateToString: { format: "%Y-%m-%d", date: "$tipCreditedAt", timezone: "Asia/Kolkata" } },
                tips: { $sum: "$tipAmount" },
            },
        },
        { $sort: { _id: -1 } },
        { $limit: 30 },
    ]);
    const r2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
    const byDay = new Map<string, { commission: number; tips: number; deliveries: number }>();
    for (const d of earnings) byDay.set(String(d._id), { commission: Number(d.amount) || 0, tips: 0, deliveries: Number(d.deliveries) || 0 });
    for (const t of tipDays) {
        const row = byDay.get(String(t._id)) || { commission: 0, tips: 0, deliveries: 0 };
        row.tips += Number(t.tips) || 0;
        byDay.set(String(t._id), row);
    }
    const days = [...byDay.entries()]
        .sort((a, b) => (a[0] < b[0] ? 1 : a[0] > b[0] ? -1 : 0))
        .slice(0, 30);

    // Labels use the same IST calendar day as the grouping above. Comparing against the server
    // clock (UTC) made today's earnings show as "1 days ago" between 00:00 and 05:30 IST.
    const istDayKey = (d: Date) =>
        new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
    const dayNumber = (key: string) => Math.round(Date.UTC(+key.slice(0, 4), +key.slice(5, 7) - 1, +key.slice(8, 10)) / 86400000);
    const todayNumber = dayNumber(istDayKey(new Date()));

    const formattedEarnings = days.map(([key, day]) => {
        // Humanize date labels like "Today", "Yesterday", "3 days ago"
        const diffDays = todayNumber - dayNumber(key);
        let dateLabel = key;
        if (diffDays === 0) dateLabel = "Today";
        else if (diffDays === 1) dateLabel = "Yesterday";
        else if (diffDays > 1 && diffDays <= 7) dateLabel = `${diffDays} days ago`;

        return {
            date: dateLabel,
            rawDate: key, // Keep raw date for sorting/logic if needed
            // amount = commission + tips (what reached the wallet that day)
            amount: r2(day.commission + day.tips),
            commission: r2(day.commission),
            tips: r2(day.tips),
            deliveries: day.deliveries
        };
    });

    return res.status(200).json({
        success: true,
        data: formattedEarnings
    });
});

/**
 * Request Withdrawal
 */
export const requestWithdrawal = asyncHandler(async (req: Request, res: Response) => {
    // Delegates to the shared withdrawal service used by /delivery/wallet/withdraw and sellers.
    // Previously this endpoint debited the balance at REQUEST time while admin "Complete" debits
    // again (double debit), and a rejected request was never refunded.
    const deliveryId = req.user?.userId as string;
    const deliveryBoy = await Delivery.findById(deliveryId).select("balance");
    if (!deliveryBoy) {
        return res.status(404).json({ success: false, message: "Delivery profile not found" });
    }

    // Amount defaults to the full available balance (existing behaviour of this endpoint)
    const raw = req.body?.amount;
    const withdrawalAmount = Math.round(Number(raw === undefined || raw === null || raw === "" ? deliveryBoy.balance : raw) * 100) / 100;
    if (!Number.isFinite(withdrawalAmount) || withdrawalAmount <= 0) {
        return res.status(400).json({ success: false, message: "Invalid withdrawal amount" });
    }

    const result = await createWithdrawalRequest(deliveryId, "DELIVERY_BOY", withdrawalAmount, "Bank Transfer");
    if (!result.success) {
        return res.status(400).json(result);
    }
    return res.status(201).json({
        success: true,
        message: "Withdrawal request submitted successfully",
        data: (result as any).data,
    });
});
