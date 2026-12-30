import { Request, Response } from "express";
import Order from "../../../models/Order";
import OrderItem from "../../../models/OrderItem";
import { applySellerItemChannelFilter } from "../../../utils/sellerChannelItemFilter";
import { asyncHandler } from "../../../utils/asyncHandler";
import { resolveAuthorizedSellerChannel } from "../../../utils/sellerChannelHelper";
import { NON_QUALIFYING_STATUSES, parseIstDateRange } from "../../../services/financeKpiService";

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
        // and exclude unpaid/cancelled/rejected orders and cancelled/returned items.
        const baseSellerFilter: any = { seller: sellerId };
        await applySellerItemChannelFilter(baseSellerFilter, sellerId, reportChannel);

        const candidateOrderIds = await OrderItem.find(baseSellerFilter).distinct("order");
        const qualifyingOrderQuery: any = {
            _id: { $in: candidateOrderIds },
            status: { $nin: NON_QUALIFYING_STATUSES },
        };
        if (fromDate || toDate) {
            const istRange = parseIstDateRange(
                fromDate ? String(fromDate).slice(0, 10) : undefined,
                toDate ? String(toDate).slice(0, 10) : undefined
            );
            const dateFilter: Record<string, Date> = {};
            if (istRange.from) dateFilter.$gte = istRange.from;
            if (istRange.to) dateFilter.$lt = istRange.to;
            if (Object.keys(dateFilter).length > 0) {
                qualifyingOrderQuery.orderDate = dateFilter;
            }
        }
        if (search) {
            const escaped = String(search).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            const [matchingOrderIds] = await Promise.all([
                Order.find({
                    ...qualifyingOrderQuery,
                    orderNumber: { $regex: escaped, $options: "i" },
                }).distinct("_id"),
            ]);
            const validOrderIds = await Order.find(qualifyingOrderQuery).distinct("_id");
            baseSellerFilter.order = { $in: validOrderIds };
            baseSellerFilter.$or = [
                { productName: { $regex: escaped, $options: "i" } },
                { order: { $in: matchingOrderIds } },
            ];
        } else {
            const validOrderIds = await Order.find(qualifyingOrderQuery).distinct("_id");
            baseSellerFilter.order = { $in: validOrderIds };
        }
        baseSellerFilter.status = { $nin: ["Cancelled", "Returned"] };
        const query: any = baseSellerFilter;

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

        // Format response for frontend (deduct seller-funded promo discount so revenue is accurate)
        const reports = orderItems.map(item => {
            const gross = Number(item.total ?? item.subtotal ?? 0);
            const sellerPromo = Math.max(0, Number((item as any)?.promotion?.sellerFundedDiscount) || 0);
            return {
                orderId: (item.order as any)?.orderNumber || '',
                orderItemId: item._id.toString().slice(-4), // SR No / Item ID shortcut
                product: item.productName,
                variant: item.variantTitle,
                total: Math.max(0, Math.round((gross - sellerPromo) * 100) / 100),
                quantity: item.quantity,
                unitPrice: item.unitPrice,
                status: item.status,
                date: item.createdAt.toISOString().replace('T', ' ').split('.')[0], // YYYY-MM-DD HH:mm:ss
            };
        });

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
