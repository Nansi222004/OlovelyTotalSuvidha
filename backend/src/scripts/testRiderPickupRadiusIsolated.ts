/**
 * Rider list / assignment is limited to riders near the pickup store.
 * In-memory MongoDB only (never reads MONGODB_URI).
 * Run: npm run test:rider-pickup-radius
 */
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';

delete process.env.MONGODB_URI;
delete process.env.MONGO_URI;

import {
  getAvailableDeliveryPartnersForOrder,
  assignDeliveryPartnerToOrder,
  resolveRiderPickupOrigin,
} from '../services/orderDeliveryAssignmentService';

const oid = () => new mongoose.Types.ObjectId();
// Indore store; rider ~2 km away; rider in Ahmedabad (~400+ km); rider with no location
const INDORE = { lat: 22.7196, lng: 75.8577 };
const NEAR = { lat: 22.735, lng: 75.87 };
const GUJARAT = { lat: 23.0225, lng: 72.5714 };

async function run() {
  const replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  const results: string[] = [];
  const check = async (name: string, fn: () => Promise<void>) => {
    try { await fn(); results.push(`PASS ${name}`); } catch (e: any) { results.push(`FAIL ${name}\n     ${e?.message || e}`); }
  };
  try {
    await mongoose.connect(replSet.getUri('olovely_rider_radius_test'));
    const db = mongoose.connection.db!;
    const sellerId = oid(), orderId = oid(), itemId = oid();
    const nearRider = oid(), farRider = oid(), noLocRider = oid();

    await db.collection('sellers').insertOne({
      _id: sellerId, storeName: 'Neelam Store', sellerName: 'Neelam', mobile: '9000000009', email: 'n@example.com',
      latitude: String(INDORE.lat), longitude: String(INDORE.lng), serviceRadiusKm: 8, vendorType: 'QUICK_COMMERCE', status: 'Approved',
    });
    await db.collection('appsettings').insertOne({
      platformQuickCommerceFulfillment: { latitude: GUJARAT.lat, longitude: GUJARAT.lng, serviceRadiusKm: 10 },
    });
    await db.collection('orders').insertOne({
      _id: orderId, orderNumber: 'ORDTEST1', orderType: 'QUICK_COMMERCE', status: 'Accepted', paymentMethod: 'COD',
      fulfillmentGroups: [{ fulfillmentType: 'LOCAL_DELIVERY', items: [itemId] }],
    });
    await db.collection('orderitems').insertOne({
      _id: itemId, order: orderId, seller: sellerId, ownerType: 'VENDOR', productType: 'QUICK_COMMERCE', status: 'Accepted',
    });
    const rider = (id: any, name: string, loc: any) => ({
      _id: id, name, email: `rider-${String(id)}@example.com`, mobile: String(Math.floor(9e9 + Math.random() * 1e8)), status: 'Active', isOnline: true, available: 'Available',
      ...(loc ? { location: { type: 'Point', coordinates: [loc.lng, loc.lat] } } : {}),
    });
    await db.collection('deliveries').insertMany([
      rider(nearRider, 'Ritik (Indore)', NEAR),
      rider(farRider, 'Vinod (Gujarat)', GUJARAT),
      rider(noLocRider, 'No Location', null),
    ]);

    const seller = { role: 'Seller' as const, userId: String(sellerId) };
    const admin = { role: 'Admin' as const, userId: String(oid()) };

    await check('seller sees only the nearby Indore rider', async () => {
      const r = await getAvailableDeliveryPartnersForOrder(String(orderId), seller);
      assert.equal(r.success, true, r.message);
      assert.deepEqual(r.data!.map((d) => d.name), ['Ritik (Indore)']);
      assert.ok(r.data![0].distanceKm! < 8);
    });

    await check('result explains hidden riders (1 location off, 1 too far)', async () => {
      const r = await getAvailableDeliveryPartnersForOrder(String(orderId), seller);
      assert.deepEqual(r.meta, {
        originLabel: 'Neelam Store',
        radiusKm: 8,
        onlineCount: 3,
        hiddenNoLocationCount: 1,
        hiddenOutOfRangeCount: 1,
      });
    });

    await check("admin measures from the seller's store, not the Gujarat warehouse", async () => {
      const origin = await resolveRiderPickupOrigin(await mongoose.model('Order').findById(orderId), admin);
      assert.equal(origin?.label, 'Neelam Store');
      const r = await getAvailableDeliveryPartnersForOrder(String(orderId), admin);
      assert.deepEqual(r.data!.map((d) => d.name), ['Ritik (Indore)']);
    });

    await check('assigning the far Gujarat rider is refused with the distance', async () => {
      const r = await assignDeliveryPartnerToOrder(String(orderId), String(farRider), seller);
      assert.equal(r.success, false);
      assert.match(r.message, /km from Neelam Store\. Only partners within 8 km/);
    });

    await check('assigning a rider with unknown location is refused', async () => {
      const r = await assignDeliveryPartnerToOrder(String(orderId), String(noLocRider), admin);
      assert.equal(r.success, false);
      assert.match(r.message, /location is unknown/);
    });

    await check('a tiny store radius still uses at least 5 km', async () => {
      await db.collection('sellers').updateOne({ _id: sellerId }, { $set: { serviceRadiusKm: 0.5 } });
      const origin = await resolveRiderPickupOrigin(await mongoose.model('Order').findById(orderId), seller);
      assert.equal(origin?.radiusKm, 5);
    });

    await check('store without a saved location keeps the old behaviour (no filter)', async () => {
      await db.collection('sellers').updateOne({ _id: sellerId }, { $unset: { latitude: 1, longitude: 1 } });
      const r = await getAvailableDeliveryPartnersForOrder(String(orderId), seller);
      assert.equal(r.data!.length, 3);
      assert.equal(r.meta?.originLabel, null);
      assert.equal(r.meta?.hiddenNoLocationCount, 0);
    });
  } finally {
    await mongoose.disconnect();
    await replSet.stop();
  }
  console.log(results.join('\n'));
  const failed = results.filter((r) => r.startsWith('FAIL')).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  if (failed) process.exit(1);
}

run().catch((e) => { console.error(e); process.exit(1); });
