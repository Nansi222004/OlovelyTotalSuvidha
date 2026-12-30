import { Request, Response } from "express";
import mongoose from "mongoose";
import Commission from "../../../models/Commission";
import WalletTransaction from "../../../models/WalletTransaction";
import WithdrawRequest from "../../../models/WithdrawRequest";
import { asyncHandler } from "../../../utils/asyncHandler";
import {
  approveWithdrawal,
  rejectWithdrawal,
  completeWithdrawal,
} from "./adminWithdrawalController";
import Seller from "../../../models/Seller";
import Delivery from "../../../models/Delivery";
import Order from "../../../models/Order";
import Customer from "../../../models/Customer";
import Payment from "../../../models/Payment";

/**
 * Get Financial Dashboard Stats
 */
/**
 * Get Financial Dashboard Stats
 */
export const getFinancialDashboard = asyncHandler(
  async (_req: Request, res: Response) => {
    const PlatformWallet = (await import("../../../models/PlatformWallet")).default;

    // 1. Calculate Real-time Seller Pending Payouts -> Sum of all Seller Balances
    const sellerBalanceResult = await Seller.aggregate([
      { $group: { _id: null, total: { $sum: "$balance" } } },
    ]);
    const sellerPendingPayouts = sellerBalanceResult.length > 0 ? sellerBalanceResult[0].total : 0;

    // 2. Calculate Real-time Delivery Boy Pending Payouts & Pending Debt
    const deliveryBalanceResult = await Delivery.aggregate([
      {
        $group: {
          _id: null,
          totalBalance: { $sum: "$balance" },
          totalPendingDebt: { $sum: "$pendingAdminPayout" },
        },
      },
    ]);
    const deliveryBoyPendingPayouts = deliveryBalanceResult.length > 0 ? deliveryBalanceResult[0].totalBalance : 0;
    const pendingFromDeliveryBoy = deliveryBalanceResult.length > 0 ? deliveryBalanceResult[0].totalPendingDebt : 0;

    // 3-7. B-6 KPI definitions (single source: services/financeKpiService.ts).
    // totalPlatformEarning = GMV of qualifying orders; totalAdminEarning = platform earnings (net of
    // rider pay, Shiprocket charges and platform-funded coupons; excludes GST, seller money, tips).
    // B-7: the former self-delivery fee deduction is gone (there is no seller self-delivery).
    const { getFinanceKpis } = await import("../../../services/financeKpiService");
    const kpis = await getFinanceKpis();
    const totalPlatformEarning = kpis.gmv;
    const totalAdminEarning = kpis.platformEarningsNet;

    // Customer money that actually reached the platform (online + COD), excluding wallet-funded
    // parts (not new cash) — qualifying orders only.
    const [extCashAgg] = await Order.aggregate([
      { $match: { status: { $nin: ["Pending", "Cancelled", "Rejected"] }, paymentStatus: { $in: ["Paid", "Refunded"] } } },
      { $group: { _id: null, total: { $sum: { $subtract: [{ $ifNull: ["$total", 0] }, { $ifNull: ["$walletAmountUsed", 0] }] } } } },
    ]);
    const externalCashFromOrders = extCashAgg?.total || 0;
    const tipsCollected = kpis.tips.notYetCredited;

    // 8. Total Completed Withdrawals Outflow
    const withdrawalResult = await WithdrawRequest.aggregate([
      { $match: { status: "Completed" } },
      { $group: { _id: null, total: { $sum: "$amount" } } },
    ]);
    const totalWithdrawals = withdrawalResult.length > 0 ? withdrawalResult[0].total : 0;

    // 9. Current Platform Balance = cash actually held by the platform − everything it owes.
    // Previously: GMV − seller available − rider balances − withdrawals, which ignored seller
    // escrow (onHoldBalance), customer wallet balances, gateway refunds already paid out, the
    // wallet-funded part of order totals (not new cash), and COD cash still with riders/sellers.
    const [sellerHoldAgg, customerWalletAgg, gatewayRefundAgg, sellerHeldCodAgg] = await Promise.all([
      Seller.aggregate([{ $group: { _id: null, total: { $sum: { $ifNull: ["$onHoldBalance", 0] } } } }]),
      Customer.aggregate([{ $group: { _id: null, total: { $sum: { $ifNull: ["$walletAmount", 0] } } } }]),
      Payment.aggregate([{ $group: { _id: null, total: { $sum: { $ifNull: ["$refundAmount", 0] } } } }]),
      // Legacy rider-less quick-commerce COD (old seller self-delivery): cash not yet confirmed
      Order.aggregate([
        { $match: { status: "Delivered", paymentMethod: "COD", deliveryBoy: null, codPaidToAdminAt: null, orderType: "QUICK_COMMERCE" } },
        { $group: { _id: null, total: { $sum: { $ifNull: ["$codAmountPending", 0] } } } },
      ]),
    ]);
    const sellerOnHoldBalance = sellerHoldAgg[0]?.total || 0;
    const customerWalletLiability = customerWalletAgg[0]?.total || 0;
    const gatewayRefundsPaid = gatewayRefundAgg[0]?.total || 0;
    const codCashWithSellers = sellerHeldCodAgg[0]?.total || 0;

    // B-4: COD still with Shiprocket is not cash held; courier charges are platform-borne outflow
    const codWithCourier = kpis.codPending.courier;
    const cashHeld = externalCashFromOrders - gatewayRefundsPaid - pendingFromDeliveryBoy - codCashWithSellers - codWithCourier - kpis.courierCharges - totalWithdrawals;
    const liabilities = sellerPendingPayouts + sellerOnHoldBalance + deliveryBoyPendingPayouts + customerWalletLiability;
    // Not clamped at 0: a negative value is a real signal (platform owes more than it holds).
    const currentPlatformBalance = Math.round((cashHeld - liabilities) * 100) / 100;

    // Sync PlatformWallet document in DB asynchronously for background consistency
    PlatformWallet.getWallet().then((pw) => {
      pw.totalPlatformEarning = totalPlatformEarning;
      pw.currentPlatformBalance = currentPlatformBalance;
      pw.totalAdminEarning = Math.max(0, totalAdminEarning);
      pw.sellerPendingPayouts = sellerPendingPayouts;
      pw.deliveryBoyPendingPayouts = deliveryBoyPendingPayouts;
      pw.pendingFromDeliveryBoy = pendingFromDeliveryBoy;
      pw.save().catch((e) => console.error("Error background saving PlatformWallet:", e));
    });

    return res.status(200).json({
      success: true,
      data: {
        totalPlatformEarning,
        currentPlatformBalance,
        totalAdminEarning,

        sellerPendingPayouts,
        deliveryBoyPendingPayouts,
        deliveryPendingPayouts: deliveryBoyPendingPayouts,
        pendingFromDeliveryBoy,

        // Legacy fields for backward compatibility
        totalGMV: totalPlatformEarning,
        totalAdminEarnings: totalAdminEarning,
        currentAccountBalance: currentPlatformBalance,
        pendingAmountFromDeliveryBoy: pendingFromDeliveryBoy,
        totalWithdrawals,

        // Composition of currentPlatformBalance, so the figure can be reconciled
        sellerOnHoldBalance: Math.round(sellerOnHoldBalance * 100) / 100,
        balanceBreakdown: {
          externalCashFromOrders: Math.round(externalCashFromOrders * 100) / 100,
          gatewayRefundsPaid: Math.round(gatewayRefundsPaid * 100) / 100,
          codCashWithRiders: Math.round(pendingFromDeliveryBoy * 100) / 100,
          codCashWithSellers: Math.round(codCashWithSellers * 100) / 100,
          codCashWithCourier: Math.round(codWithCourier * 100) / 100,
          courierCharges: kpis.courierCharges,
          completedWithdrawals: Math.round(totalWithdrawals * 100) / 100,
          cashHeld: Math.round(cashHeld * 100) / 100,
          sellerAvailable: Math.round(sellerPendingPayouts * 100) / 100,
          sellerOnHold: Math.round(sellerOnHoldBalance * 100) / 100,
          riderBalances: Math.round(deliveryBoyPendingPayouts * 100) / 100,
          customerWallets: Math.round(customerWalletLiability * 100) / 100,
          liabilities: Math.round(liabilities * 100) / 100,
          // B-1: tips collected but not yet credited to a rider (undelivered orders / legacy)
          unallocatedTips: Math.round(tipsCollected * 100) / 100,
        },

        // B-6 KPI block (IST, documented definitions)
        kpis,

        pendingWithdrawalsCount: await WithdrawRequest.countDocuments({
          status: "Pending",
        }),
      },
    });
  },
);

/**
 * Get Admin Earnings (Commissions List)
 */
export const getAdminCommissions = asyncHandler(
  async (_req: Request, res: Response) => {
    const commissions = await Commission.find({ status: { $ne: "Cancelled" } })
      .populate("order", "orderNumber")
      .populate("seller", "storeName sellerName")
      .populate("deliveryBoy", "name mobile")
      .sort({ createdAt: -1 })
      .limit(100)
      .lean();

    const [totals] = await Commission.aggregate([
      { $match: { status: { $ne: "Cancelled" } } },
      {
        $group: {
          _id: null,
          totalCommissions: { $sum: "$commissionAmount" },
          pendingCommissions: {
            $sum: {
              $cond: [{ $in: ["$status", ["Pending", "OnHold"]] }, "$commissionAmount", 0],
            },
          },
        },
      },
    ]);

    return res.status(200).json({
      success: true,
      data: {
        commissions,
        summary: {
          totalCommissions: Number((totals?.totalCommissions || 0).toFixed(2)),
          pendingCommissions: Number((totals?.pendingCommissions || 0).toFixed(2)),
        },
      },
    });
  },
);

export const getAdminEarnings = asyncHandler(
  async (req: Request, res: Response) => {
    const { page = 1, limit = 20, status, dateFrom, dateTo } = req.query;

    const query: any = {};
    if (status) query.status = status;
    if (dateFrom || dateTo) {
      query.createdAt = {};
      if (dateFrom) {
        const from = new Date(dateFrom as string);
        if (!isNaN(from.getTime())) query.createdAt.$gte = from;
      }
      if (dateTo) {
        const to = new Date(dateTo as string);
        if (!isNaN(to.getTime())) {
          if (!/T\d{2}:/.test(String(dateTo))) to.setHours(23, 59, 59, 999);
          query.createdAt.$lte = to;
        }
      }
    }

    const pageNum = Math.max(1, Number(page) || 1);
    const limitNum = Math.max(1, Number(limit) || 20);
    const skip = (pageNum - 1) * limitNum;

    const earnings = await Commission.find(query)
      .populate("order", "orderNumber")
      .populate("seller", "storeName sellerName")
      .populate("deliveryBoy", "name mobile")
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limitNum);

    const total = await Commission.countDocuments(query);

    // Format data for frontend
    const formattedEarnings = earnings.map((e) => {
      let sourceName = "Unknown";
      if (e.type === "SELLER" && e.seller) {
        sourceName =
          (e.seller as any).storeName || (e.seller as any).sellerName;
      } else if (e.type === "DELIVERY_BOY" && e.deliveryBoy) {
        sourceName = (e.deliveryBoy as any).name;
      }

      return {
        id: e._id,
        source: sourceName,
        sourceType: e.type,
        // Admin perspective: seller commission is income (+); a rider's delivery earning is a
        // payout the platform owes (−). Previously both were listed as positive "earnings".
        amount: e.type === "DELIVERY_BOY" ? -Math.abs(e.commissionAmount) : e.commissionAmount,
        countsTowardEarning: e.status !== "Cancelled",
        date: e.createdAt,
        status: e.status,
        description: `Order #${(e.order as any)?.orderNumber || "Unknown"}`,
        orderId: (e.order as any)?._id,
      };
    });

    return res.status(200).json({
      success: true,
      data: formattedEarnings,
      pagination: {
        page: Number(page),
        limit: Number(limit),
        total,
        pages: Math.ceil(total / Number(limit)),
      },
    });
  },
);

/**
 * Get All Wallet Transactions (Sellers & Delivery Boys)
 */
export const getWalletTransactions = asyncHandler(
  async (req: Request, res: Response) => {
    const { page = 1, limit = 20, type, userType, search, userId, fromDate, toDate } = req.query;

    const query: any = {};
    if (type) query.type = type;
    if (userType) query.userType = userType;
    if (userId) query.userId = userId;

    if (fromDate || toDate) {
      query.createdAt = {};
      if (fromDate) {
        const from = new Date(String(fromDate));
        if (!Number.isNaN(from.getTime())) query.createdAt.$gte = from;
      }
      if (toDate) {
        const to = new Date(String(toDate));
        if (!Number.isNaN(to.getTime())) {
          if (!/T\d{2}:/.test(String(toDate))) to.setHours(23, 59, 59, 999);
          query.createdAt.$lte = to;
        }
      }
    }

    if (search && String(search).trim()) {
      const safeSearch = String(search).trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const regex = { $regex: safeSearch, $options: "i" };
      const [matchingSellers, matchingDelivery, matchingOrders] = await Promise.all([
        Seller.find({ $or: [{ storeName: regex }, { sellerName: regex }] }).select("_id").lean(),
        Delivery.find({ $or: [{ name: regex }, { mobile: regex }] }).select("_id").lean(),
        (await import("../../../models/Order")).default.find({ orderNumber: regex }).select("_id").lean(),
      ]);
      const matchingUserIds = [
        ...matchingSellers.map((s: any) => s._id),
        ...matchingDelivery.map((d: any) => d._id),
      ];
      query.$or = [
        { description: regex },
        { reference: regex },
        ...(matchingUserIds.length > 0 ? [{ userId: { $in: matchingUserIds } }] : []),
        ...(matchingOrders.length > 0 ? [{ relatedOrder: { $in: matchingOrders.map((o: any) => o._id) } }] : []),
      ];
    }

    const pageNum = Math.max(1, parseInt(String(page), 10) || 1);
    const limitNum = Math.min(1000, Math.max(1, parseInt(String(limit), 10) || 20));
    const skip = (pageNum - 1) * limitNum;

    const transactions = await WalletTransaction.find(query)
      .populate({
        path: "userId", // This will populate based on refPath 'userType'
        select: "name firstName lastName storeName sellerName mobile email",
      })
      .populate("relatedOrder", "orderNumber")
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limitNum);

    const total = await WalletTransaction.countDocuments(query);

    // Format transactions to ensure user name is accessible
    const formattedTransactions = transactions.map((t: any) => {
      let userName = "Unknown";
      if (t.userId) {
        if (t.userType === "SELLER") {
          userName = t.userId.storeName || t.userId.sellerName;
        } else {
          userName =
            t.userId.name || t.userId.firstName + " " + t.userId.lastName;
        }
      }

      return {
        _id: t._id,
        type: t.type,
        userType: t.userType,
        userName: userName,
        userId: t.userId?._id,
        amount: t.amount,
        description: t.description,
        status: t.status,
        createdAt: t.createdAt,
        reference: t.reference,
        relatedOrder: t.relatedOrder
          ? { orderNumber: t.relatedOrder.orderNumber }
          : undefined,
      };
    });

    return res.status(200).json({
      success: true,
      data: formattedTransactions,
      pagination: {
        page: Number(page),
        limit: Number(limit),
        total,
        pages: Math.ceil(total / Number(limit)),
      },
    });
  },
);

/**
 * Process Withdrawal Wrapper (to match frontend service expectation)
 */
export const processWithdrawalWrapper = asyncHandler(
  async (req: Request, res: Response) => {
    const { requestId, action, remark, transactionReference } = req.body;

    if (!requestId || !action) {
      return res.status(400).json({
        success: false,
        message: "Request ID and action are required",
      });
    }

    // Mock the params for the existing controllers
    req.params.id = requestId;

    if (action === "Approve") {
      return approveWithdrawal(req, res);
    } else if (action === "Reject") {
      req.body.remarks = remark; // Map 'remark' to 'remarks'
      return rejectWithdrawal(req, res);
    } else if (action === "Complete") {
      if (!transactionReference) {
        return res.status(400).json({
          success: false,
          message: "Transaction reference is required for completion",
        });
      }
      req.body.transactionReference = transactionReference;
      return completeWithdrawal(req, res);
    } else {
      return res.status(400).json({
        success: false,
      });
    }
  },
);

/**
 * Get Wallet Summary for all Delivery Boys (how much Admin owes them)
 */
export const getWalletSummary = asyncHandler(async (_req: Request, res: Response) => {
  const Delivery = (await import("../../../models/Delivery")).default;

  const deliveryBoys = await Delivery.find({ status: "Active" })
    .select("name mobile balance cashCollected profileImage")
    .sort({ balance: -1 });

  return res.status(200).json({
    success: true,
    data: deliveryBoys
  });
});

/**
 * Create Manual Wallet Transfer (Credit/Debit)
 */
export const createManualTransfer = asyncHandler(async (req: Request, res: Response) => {
  const { userId, userType, type, description } = req.body;
  // Coerce once: a string amount previously did string concatenation on user.balance
  const amount = Math.round(Number(req.body.amount) * 100) / 100;

  if (!userId || !userType || !type || !description || !Number.isFinite(amount) || amount <= 0) {
    return res.status(400).json({
      success: false,
      message: "Required fields: userId, userType, amount, type, description"
    });
  }

  const session = await mongoose.startSession();
  session.startTransaction();

  try {
    let user;
    if (userType === 'DELIVERY_BOY') {
      const Delivery = (await import("../../../models/Delivery")).default;
      user = await Delivery.findById(userId).session(session);
    } else {
      const Seller = (await import("../../../models/Seller")).default;
      user = await Seller.findById(userId).session(session);
    }

    if (!user) {
      throw new Error(`${userType} not found`);
    }

    if (!['SELLER', 'DELIVERY_BOY'].includes(userType) || !['Credit', 'Debit'].includes(type)) {
      throw new Error("userType must be SELLER or DELIVERY_BOY and type Credit or Debit");
    }
    // Ledger + balance through the shared wallet functions (balanceBefore/After, unique reference,
    // atomic non-negative debit). A debit may not touch money reserved by open withdrawals (R-11).
    const { creditWallet, debitWallet, getWithdrawableBalance } = await import("../../../services/walletManagementService");
    const reference = `MANUAL-${type.toUpperCase()}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    let walletRes: any;
    if (type === 'Credit') {
      walletRes = await creditWallet(userId, userType, amount, description, undefined, undefined, session, reference, 'MANUAL_ADMIN_CREDIT');
    } else {
      const withdrawable = await getWithdrawableBalance(userId, userType, session);
      if (withdrawable < amount) throw new Error(`Insufficient withdrawable balance for debit (₹${withdrawable})`);
      walletRes = await debitWallet(userId, userType, amount, description, undefined, session, reference, 'MANUAL_ADMIN_DEBIT');
    }
    if (!walletRes?.success) throw new Error(walletRes?.message || "Wallet update failed");
    user = await (user.constructor as any).findById(userId).session(session);

    // Update Platform Wallet aggregates
    const PlatformWallet = (await import("../../../models/PlatformWallet")).default;
    const platformWallet = await PlatformWallet.findOne().session(session);
    if (platformWallet) {
      if (type === 'Credit') {
        if (userType === 'SELLER') {
          platformWallet.sellerPendingPayouts += amount;
        } else {
          platformWallet.deliveryBoyPendingPayouts += amount;
        }
      } else {
        // Debit means money leaving the platform
        platformWallet.currentPlatformBalance = Math.max(0, platformWallet.currentPlatformBalance - amount);
        if (userType === 'SELLER') {
          platformWallet.sellerPendingPayouts = Math.max(0, platformWallet.sellerPendingPayouts - amount);
        } else {
          platformWallet.deliveryBoyPendingPayouts = Math.max(0, platformWallet.deliveryBoyPendingPayouts - amount);
        }
      }
      await platformWallet.save({ session });
    }

    await session.commitTransaction();

    return res.status(201).json({
      success: true,
      message: "Transfer processed successfully",
      data: {
        newBalance: user.balance,
        reference
      }
    });

  } catch (error: any) {
    await session.abortTransaction();
    return res.status(400).json({
      success: false,
      message: error.message || "Failed to process transfer"
    });
  } finally {
    session.endSession();
  }
});
