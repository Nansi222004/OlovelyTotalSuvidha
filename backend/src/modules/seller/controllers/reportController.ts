import { Request, Response } from "express";
import Order from "../../../models/Order";
import OrderItem from "../../../models/OrderItem";
import { applySellerItemChannelFilter } from "../../../utils/sellerChannelItemFilter";
import { asyncHandler } from "../../../utils/asyncHandler";
import { resolveAuthorizedSellerChannel } from "../../../utils/sellerChannelHelper";

/**
 * Get seller's sales report with filters, sorting, and pagination
 */
export const getSalesReport = asyncHandler(
    async (req: Request, res: Response) => {
        const sellerId = (req as any).user.userId;
        const {
            fromDate,
            toDate,
            search,
            channel,
            page = "1",
            limit = "10",
            sortBy = "createdAt",
            sortOrder = "desc",
        } = req.query;

        // Validate optional channel against seller vendorType
        let reportChannel: string | null = null;
        if (channel) {
            const resolution = await resolveAuthorizedSellerChannel(sellerId, String(channel));
            if (resolution.error) {
                return res.status(resolution.statusCode || 400).json({
                    success: false,
                    message: resolution.error,
                });
            }
            reportChannel = resolution.data?.activeChannel || null;
        }

        // Build query - filter by authenticated seller; channel by the item's checkout snapshot
        // so sales for deleted/changed products stay in the report
        const query: any = { seller: sellerId };
        await applySellerItemChannelFilter(query, sellerId, reportChannel);

        // Date range filter (validate parsed dates)
        if (fromDate || toDate) {
            const createdFilter: Record<string, Date> = {};
            if (fromDate) {
                const startDay = new Date(String(fromDate));
                if (!isNaN(startDay.getTime())) createdFilter.$gte = startDay;
            }
            if (toDate) {
                const endDay = new Date(String(toDate));
                if (!isNaN(endDay.getTime())) {
                    if (!/T\d{2}:/.test(String(toDate))) {
                        endDay.setHours(23, 59, 59, 999);
                    }
                    createdFilter.$lte = endDay;
                }
            }
            if (Object.keys(createdFilter).length > 0) {
                query.createdAt = createdFilter;
            }
        }

        // Search filter (product name or order number)
        if (search) {
            const escaped = String(search).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            const matchingOrderIds = await Order.find({
                orderNumber: { $regex: escaped, $options: "i" },
            }).distinct("_id");
            query.$or = [
                { productName: { $regex: escaped, $options: "i" } },
                { order: { $in: matchingOrderIds } },
            ];
        }

        // Pagination (clamped safely against NaN or non-positive values)
        const pageNum = Math.max(1, parseInt(String(page || "1"), 10) || 1);
        const limitNum = Math.min(1000, Math.max(1, parseInt(String(limit || "10"), 10) || 10));
        const skip = (pageNum - 1) * limitNum;

        // Sort (map frontend keys to schema fields)
        const sortMap: Record<string, string> = {
            orderId: "order",
            total: "total",
            subtotal: "total",
            productName: "productName",
            variantTitle: "variantTitle",
            createdAt: "createdAt",
            _id: "_id",
        };
        const resolvedSort = sortMap[String(sortBy || "createdAt")] || "createdAt";
        const sort: any = {
            [resolvedSort]: sortOrder === "asc" ? 1 : -1,
        };

        // Get order items with populated order info
        const orderItems = await OrderItem.find(query)
            .populate({
                path: "order",
                select: "orderNumber createdAt"
            })
            .sort(sort)
            .skip(skip)
            .limit(limitNum);

        // Get total count for pagination
        const total = await OrderItem.countDocuments(query);

        // Format response for frontend
        const reports = orderItems.map(item => ({
            orderId: (item.order as any)?.orderNumber || '',
            orderItemId: item._id.toString().slice(-4), // SR No / Item ID shortcut
            product: item.productName,
            variant: item.variantTitle,
            // `subtotal` is never populated at checkout (always 0); `total` is unitPrice × qty.
            total: item.total ?? item.subtotal ?? 0,
            quantity: item.quantity,
            unitPrice: item.unitPrice,
            status: item.status,
            date: item.createdAt.toISOString().replace('T', ' ').split('.')[0], // YYYY-MM-DD HH:mm:ss
        }));

        return res.status(200).json({
            success: true,
            message: "Sales report fetched successfully",
            data: reports,
            pagination: {
                page: pageNum,
                limit: limitNum,
                total,
                pages: Math.max(1, Math.ceil(total / limitNum)),
            },
        });
    }
);
