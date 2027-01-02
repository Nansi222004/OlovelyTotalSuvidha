import mongoose from 'mongoose';
import dotenv from 'dotenv';
import path from 'path';

import Order from '../models/Order';
import OrderItem from '../models/OrderItem';
import Payment from '../models/Payment';
import Refund from '../models/Refund';
import Return from '../models/Return';
import Commission from '../models/Commission';
import WalletTransaction from '../models/WalletTransaction';
import WithdrawRequest from '../models/WithdrawRequest';
import DeliveryAssignment from '../models/DeliveryAssignment';
import DeliveryOrderOffer from '../models/DeliveryOrderOffer';
import DeliveryTracking from '../models/DeliveryTracking';
import CashCollection from '../models/CashCollection';
import OrderEmailNotification from '../models/OrderEmailNotification';
import InventoryTransaction from '../models/InventoryTransaction';
import GatewayRefundIntent from '../models/GatewayRefundIntent';
import PosCheckoutAttempt from '../models/PosCheckoutAttempt';
import ProcessedWebhookEvent from '../models/ProcessedWebhookEvent';
import CourierCodRemittance from '../models/CourierCodRemittance';
import CourierCodSettlement from '../models/CourierCodSettlement';
import CustomerSupportRequest from '../models/CustomerSupportRequest';
import Review from '../models/Review';
import Notification from '../models/Notification';
import PlatformWallet from '../models/PlatformWallet';
import Customer from '../models/Customer';
import Seller from '../models/Seller';
import Delivery from '../models/Delivery';

dotenv.config({ path: path.join(__dirname, '../../.env') });
dotenv.config();

interface CleanupTarget {
  label: string;
  count: () => Promise<number>;
  purge: () => Promise<number>;
}

const args = new Set(process.argv.slice(2));
const isConfirmed = args.has('--confirm');
const allowProduction = args.has('--allow-production');
const skipBalanceReset = args.has('--skip-balance-reset');

const targets: CleanupTarget[] = [
  {
    label: 'Order',
    count: () => Order.countDocuments(),
    purge: async () => (await Order.deleteMany({})).deletedCount ?? 0,
  },
  {
    label: 'OrderItem',
    count: () => OrderItem.countDocuments(),
    purge: async () => (await OrderItem.deleteMany({})).deletedCount ?? 0,
  },
  {
    label: 'Payment',
    count: () => Payment.countDocuments(),
    purge: async () => (await Payment.deleteMany({})).deletedCount ?? 0,
  },
  {
    label: 'Refund',
    count: () => Refund.countDocuments(),
    purge: async () => (await Refund.deleteMany({})).deletedCount ?? 0,
  },
  {
    label: 'Return',
    count: () => Return.countDocuments(),
    purge: async () => (await Return.deleteMany({})).deletedCount ?? 0,
  },
  {
    label: 'GatewayRefundIntent',
    count: () => GatewayRefundIntent.countDocuments(),
    purge: async () => (await GatewayRefundIntent.deleteMany({})).deletedCount ?? 0,
  },
  {
    label: 'PosCheckoutAttempt',
    count: () => PosCheckoutAttempt.countDocuments(),
    purge: async () => (await PosCheckoutAttempt.deleteMany({})).deletedCount ?? 0,
  },
  {
    label: 'ProcessedWebhookEvent',
    count: () => ProcessedWebhookEvent.countDocuments(),
    purge: async () => (await ProcessedWebhookEvent.deleteMany({})).deletedCount ?? 0,
  },
  {
    label: 'Commission',
    count: () => Commission.countDocuments(),
    purge: async () => (await Commission.deleteMany({})).deletedCount ?? 0,
  },
  {
    label: 'WalletTransaction',
    count: () => WalletTransaction.countDocuments(),
    purge: async () => (await WalletTransaction.deleteMany({})).deletedCount ?? 0,
  },
  {
    label: 'WithdrawRequest',
    count: () => WithdrawRequest.countDocuments(),
    purge: async () => (await WithdrawRequest.deleteMany({})).deletedCount ?? 0,
  },
  {
    label: 'CourierCodRemittance',
    count: () => CourierCodRemittance.countDocuments(),
    purge: async () => (await CourierCodRemittance.deleteMany({})).deletedCount ?? 0,
  },
  {
    label: 'CourierCodSettlement',
    count: () => CourierCodSettlement.countDocuments(),
    purge: async () => (await CourierCodSettlement.deleteMany({})).deletedCount ?? 0,
  },
  {
    label: 'DeliveryAssignment',
    count: () => DeliveryAssignment.countDocuments(),
    purge: async () => (await DeliveryAssignment.deleteMany({})).deletedCount ?? 0,
  },
  {
    label: 'DeliveryOrderOffer',
    count: () => DeliveryOrderOffer.countDocuments(),
    purge: async () => (await DeliveryOrderOffer.deleteMany({})).deletedCount ?? 0,
  },
  {
    label: 'DeliveryTracking',
    count: () => DeliveryTracking.countDocuments(),
    purge: async () => (await DeliveryTracking.deleteMany({})).deletedCount ?? 0,
  },
  {
    label: 'CashCollection',
    count: () => CashCollection.countDocuments(),
    purge: async () => (await CashCollection.deleteMany({})).deletedCount ?? 0,
  },
  {
    label: 'OrderEmailNotification',
    count: () => OrderEmailNotification.countDocuments(),
    purge: async () => (await OrderEmailNotification.deleteMany({})).deletedCount ?? 0,
  },
  {
    label: 'InventoryTransaction (ORDER/RETURN)',
    count: () => InventoryTransaction.countDocuments({ referenceType: { $in: ['ORDER', 'RETURN'] } }),
    purge: async () =>
      (await InventoryTransaction.deleteMany({ referenceType: { $in: ['ORDER', 'RETURN'] } }))
        .deletedCount ?? 0,
  },
  {
    label: 'Notification (type=Order)',
    count: () => Notification.countDocuments({ type: 'Order' }),
    purge: async () => (await Notification.deleteMany({ type: 'Order' })).deletedCount ?? 0,
  },
  {
    label: 'CustomerSupportRequest (order-linked)',
    count: () => CustomerSupportRequest.countDocuments({ order: { $exists: true, $ne: null } }),
    purge: async () =>
      (await CustomerSupportRequest.deleteMany({ order: { $exists: true, $ne: null } }))
        .deletedCount ?? 0,
  },
  {
    label: 'Review (order-linked)',
    count: () => Review.countDocuments({ order: { $exists: true, $ne: null } }),
    purge: async () =>
      (await Review.deleteMany({ order: { $exists: true, $ne: null } })).deletedCount ?? 0,
  },
];

async function main() {
  const mongoUri = process.env.MONGODB_URI || process.env.MONGO_URI || '';
  if (!mongoUri) {
    throw new Error('MONGODB_URI / MONGO_URI is not configured in backend/.env');
  }

  const nodeEnv = (process.env.NODE_ENV || 'development').toLowerCase();
  if (isConfirmed && nodeEnv === 'production' && !allowProduction) {
    throw new Error(
      'Refusing to purge in NODE_ENV=production without --allow-production.'
    );
  }

  await mongoose.connect(mongoUri);
  const dbName = mongoose.connection.name || 'default';
  console.log(`Connected to MongoDB database: "${dbName}" (NODE_ENV=${nodeEnv})`);
  console.log(`Mode: ${isConfirmed ? 'EXECUTE (--confirm)' : 'DRY-RUN (no changes)'}\n`);

  let totalMatched = 0;
  let totalDeleted = 0;

  for (const target of targets) {
    const count = await target.count();
    totalMatched += count;
    if (isConfirmed && count > 0) {
      const deleted = await target.purge();
      totalDeleted += deleted;
      console.log(`- ${target.label}: matched=${count}, deleted=${deleted}`);
    } else {
      console.log(`- ${target.label}: matched=${count}`);
    }
  }

  if (isConfirmed && !skipBalanceReset) {
    const [platformRes, sellerRes, deliveryRes, customerRes] = await Promise.all([
      PlatformWallet.updateMany(
        {},
        {
          $set: {
            totalPlatformEarning: 0,
            currentPlatformBalance: 0,
            totalAdminEarning: 0,
            pendingFromDeliveryBoy: 0,
            sellerPendingPayouts: 0,
            deliveryBoyPendingPayouts: 0,
          },
        }
      ),
      Seller.updateMany({}, { $set: { balance: 0, onHoldBalance: 0 } }),
      Delivery.updateMany({}, { $set: { balance: 0, cashCollected: 0, pendingAdminPayout: 0 } }),
      Customer.updateMany({}, { $set: { totalOrders: 0, totalSpent: 0, walletAmount: 0 } }),
    ]);

    console.log('\nReset balances & order counters:');
    console.log(`- PlatformWallet modified: ${platformRes.modifiedCount}`);
    console.log(`- Seller modified: ${sellerRes.modifiedCount}`);
    console.log(`- Delivery modified: ${deliveryRes.modifiedCount}`);
    console.log(`- Customer modified: ${customerRes.modifiedCount}`);
  } else if (!isConfirmed) {
    console.log(
      '\nDry-run complete. Re-run with `--confirm` to delete these records and reset balances.'
    );
  }

  console.log(`\nSummary: totalMatched=${totalMatched}, totalDeleted=${totalDeleted}`);
  await mongoose.disconnect();
}

main().catch(async (err) => {
  console.error('clearOrderHistory failed:', err instanceof Error ? err.message : err);
  try {
    await mongoose.disconnect();
  } catch {
    // ignore disconnect errors on failure
  }
  process.exit(1);
});
