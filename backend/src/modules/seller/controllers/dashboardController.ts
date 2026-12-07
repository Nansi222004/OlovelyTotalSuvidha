import { Request, Response } from "express";
import Order from "../../../models/Order";
import Product from "../../../models/Product";
import { applySellerItemChannelFilter } from "../../../utils/sellerChannelItemFilter";
import Seller from "../../../models/Seller";
import OrderItem from "../../../models/OrderItem";
import { asyncHandler } from "../../../utils/asyncHandler";
import { resolveAuthorizedSellerChannel } from "../../../utils/sellerChannelHelper";
import mongoose from "mongoose";

/**
 * Get seller's dashboard statistics
 */
export const getDashboardStats = asyncHandler(
    async (req: Request, res: Response) => {
        const sellerId = new mongoose.Types.ObjectId((req as any).user.userId);
        const { channel } = req.query;

        // Authoritatively validate requested channel against seller.vendorType
        const resolution = await resolveAuthorizedSellerChannel(sellerId, channel as string);
        if (resolution.error) {
            return res.status(resolution.statusCode || 400).json({
                success: false,
                message: resolution.error,
            });
        }

        const { activeChannel, isLegacy, vendorType } = resolution.data!;

        // Determine relevant products and order items based on active channel
        let productFilter: any = { seller: sellerId };
        if (activeChannel) {
            productFilter.productType = activeChannel;
        }

        const relevantProducts = await Product.find(productFilter).select("_id variations subcategory");
        const relevantProductIds = relevantProducts.map(p => p._id);

        // Channel by the item's checkout snapshot, so orders for deleted/changed products still count
        const itemFilter: any = await applySellerItemChannelFilter({ seller: sellerId }, sellerId, activeChannel);

        const sellerOrderItems = await OrderItem.find(itemFilter).select('order');
        const sellerOrderIds = [...new Set(sellerOrderItems.map(item => item.order.toString()))];

        const sellerDoc = await Seller.findById(sellerId).select("categories");
        const sellingCategoriesCount = sellerDoc?.categories?.length || 0;

        // 1. KPI Metrics
        const [
            totalOrders,
            completedOrders,
            pendingOrders,
            cancelledOrders,
            totalProduct,
            totalCategoryCount,
            totalSubcategoryCount,
            totalCustomerCount,
        ] = await Promise.all([
            Order.countDocuments({ _id: { $in: sellerOrderIds }, status: { $ne: "Pending" } }),
            Order.countDocuments({ _id: { $in: sellerOrderIds }, status: "Delivered" }),
            Order.countDocuments({ _id: { $in: sellerOrderIds }, status: "Received" }),
            Order.countDocuments({ _id: { $in: sellerOrderIds }, status: "Cancelled" }),
            Product.countDocuments(productFilter),
            Promise.resolve(sellingCategoriesCount),
            Product.distinct("subcategory", productFilter).then(ids => ids.length),
            Order.distinct("customer", { _id: { $in: sellerOrderIds }, status: { $ne: "Pending" } }).then(ids => ids.length),
        ]);

        // 2. Alert Metrics (Low Stock < 5)
        // Check Product model usage with active channel filter
        const products = await Product.find(productFilter);
        let soldOutProducts = 0;
        let lowStockProducts = 0;

        products.forEach(product => {
            let isSoldOut = true;
            let isLowStock = false;

            if (product.variations && product.variations.length > 0) {
                product.variations.forEach((v: any) => {
                    if ((v.stock || 0) > 0) isSoldOut = false;
                    if ((v.stock || 0) > 0 && (v.stock || 0) < 5) isLowStock = true;
                    if (v.stock && v.stock > 0) isSoldOut = false;
                    if (v.stock && v.stock > 0 && v.stock < 5) isLowStock = true;
                });
            } else {
                // Handle products without variations (fallback)
                if (product.stock > 0) isSoldOut = false;
                if (product.stock > 0 && product.stock < 5) isLowStock = true;
            }

            if (isSoldOut) soldOutProducts++;
            else if (isLowStock) lowStockProducts++;
        });

        // 3. New Orders Table (Latest 10)
        const newOrders = await Order.find({ _id: { $in: sellerOrderIds }, status: { $ne: "Pending" } })
            .sort({ createdAt: -1 })
            .limit(10);

        // Seller's own share of each order (Σ this seller's item totals). order.total includes other
        // sellers' items, platform fee, delivery and tip, which the seller panel must not present as theirs.
        const sellerItemTotals = await OrderItem.aggregate([
            { $match: { seller: new mongoose.Types.ObjectId(sellerId), order: { $in: newOrders.map(o => o._id) } } },
            { $group: { _id: "$order", total: { $sum: "$total" } } },
        ]);
        const sellerTotalByOrder = new Map(sellerItemTotals.map((r: any) => [r._id.toString(), Math.round(r.total * 100) / 100]));

        const formattedNewOrders = newOrders.map(order => ({
            id: order._id.toString(),
            orderId: order.orderNumber || order._id.toString(),
            orderNumber: order.orderNumber || order._id.toString(),
            orderDate: new Date(order.orderDate).toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata' }),
            status: order.status === 'Out for Delivery' ? 'Out For Delivery' : order.status,
            amount: sellerTotalByOrder.get(order._id.toString()) ?? 0,
        }));

        // 4. Chart Data (Last 12 months)
        const currentYear = new Date().getFullYear();
        const monthlyStats = await Order.aggregate([
            {
                $match: {
                    _id: { $in: sellerOrderIds.map(id => new mongoose.Types.ObjectId(id)) },
                    status: { $ne: "Pending" },
                    orderDate: {
                        $gte: new Date(currentYear, 0, 1),
                        // exclusive upper bound: `$lte 12-31T00:00Z` dropped 31 December
                        $lt: new Date(currentYear + 1, 0, 1)
                    }
                }
            },
            {
                $group: {
                    _id: { $month: "$orderDate" },
                    count: { $sum: 1 }
                }
            },
            { $sort: { "_id": 1 } }
        ]);

        const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
        const yearlyOrderData = months.map((month, index) => {
            const monthStat = monthlyStats.find(s => s._id === index + 1);
            return { date: month, value: monthStat ? monthStat.count : 0 };
        });

        // 5. Daily Chart Data (Current Month)
        const currentMonth = new Date().getMonth();
        const dailyStats = await Order.aggregate([
            {
                $match: {
                    _id: { $in: sellerOrderIds.map(id => new mongoose.Types.ObjectId(id)) },
                    status: { $ne: "Pending" },
                    orderDate: {
                        $gte: new Date(currentYear, currentMonth, 1),
                        // exclusive upper bound: previously `$lte last-day 00:00` dropped the last day's orders
                        $lt: new Date(currentYear, currentMonth + 1, 1)
                    }
                }
            },
            {
                $group: {
                    _id: { $dayOfMonth: "$orderDate" },
                    count: { $sum: 1 }
                }
            },
            { $sort: { "_id": 1 } }
        ]);

        const daysInMonth = new Date(currentYear, currentMonth + 1, 0).getDate();
        const dailyOrderData = Array.from({ length: daysInMonth }, (_, i) => {
            const day = i + 1;
            const dayStat = dailyStats.find(s => s._id === day);
            return { date: day.toString(), value: dayStat ? dayStat.count : 0 };
        });

        return res.status(200).json({
            success: true,
            message: "Dashboard stats fetched successfully",
            data: {
                channel: activeChannel,
                vendorType: vendorType,
                isLegacy,
                stats: {
                    totalUser: totalCustomerCount,
                    totalCategory: totalCategoryCount,
                    totalSubcategory: totalSubcategoryCount,
                    totalProduct,
                    totalOrders,
                    completedOrders,
                    pendingOrders,
                    cancelledOrders,
                    soldOutProducts,
                    lowStockProducts,
                    yearlyOrderData,
                    dailyOrderData
                },
                newOrders: formattedNewOrders
            }
        });
    }
);
