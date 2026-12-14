/**
 * Seller signup resubmit tests (Back from the OTP screen / coming back later)
 * against an in-memory MongoDB (never reads MONGODB_URI).
 * Run: npm run test:seller-signup-resubmit
 */
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';

delete process.env.MONGODB_URI;
delete process.env.MONGO_URI;
process.env.USE_DEFAULT_OTP = 'true'; // test OTP 9999, this process only
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';

import Seller from '../models/Seller';
import HeaderCategory from '../models/HeaderCategory';
import Category from '../models/Category';
import * as auth from '../modules/seller/controllers/sellerAuthController';

const call = (handler: any, req: any): Promise<{ status: number; body: any }> =>
  new Promise((resolve, reject) => {
    const res: any = {
      statusCode: 200,
      status(code: number) { this.statusCode = code; return this; },
      json(body: any) { resolve({ status: this.statusCode, body }); return this; },
    };
    Promise.resolve(handler({ query: {}, params: {}, headers: {}, body: {}, ...req }, res, reject)).catch(reject);
  });

const form = (over: Record<string, any> = {}) => ({
  sellerName: 'Ravi',
  mobile: '9876543210',
  email: 'ravi@example.com',
  storeName: 'Ravi Store',
  category: 'Grocery',
  categories: ['Grocery'],
  vendorType: 'QUICK_COMMERCE',
  address: 'MG Road, Indore',
  city: 'Indore',
  searchLocation: 'MG Road, Indore',
  latitude: '22.7196',
  longitude: '75.8577',
  serviceRadiusKm: '10',
  ...over,
});

async function run() {
  const replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  const results: string[] = [];
  const check = async (name: string, fn: () => Promise<void>) => {
    try { await fn(); results.push(`PASS ${name}`); } catch (e: any) { results.push(`FAIL ${name}\n     ${e?.message || e}`); }
  };
  try {
    await mongoose.connect(replSet.getUri('olovely_seller_signup_test'));
    await Seller.init();
    const header = await HeaderCategory.create({ name: 'Grocery', slug: 'grocery', iconLibrary: 'Custom', iconName: 'cart', status: 'Published' });
    await Category.create({ name: 'Staples', slug: 'staples', status: 'Active', headerCategoryId: header._id, commerceChannels: ['QUICK_COMMERCE'] } as any);

    await check('first signup creates an unverified Pending seller', async () => {
      const r = await call(auth.register, { body: form() });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      const s: any = await Seller.findOne({ mobile: '9876543210' }).lean();
      assert.equal(s.mobileVerified, false);
      assert.equal(s.status, 'Pending');
    });

    await check('Back from OTP, edit store name, submit again: saved, still one account', async () => {
      const r = await call(auth.register, { body: form({ storeName: 'Ravi Super Store' }) });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(await Seller.countDocuments({}), 1);
      const s: any = await Seller.findOne({ mobile: '9876543210' }).lean();
      assert.equal(s.storeName, 'Ravi Super Store');
    });

    await check('fixing a mobile typo after Back updates the same signup (matched by email)', async () => {
      const r = await call(auth.register, { body: form({ mobile: '9876500000', storeName: 'Ravi Super Store' }) });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(await Seller.countDocuments({}), 1);
      assert.ok(await Seller.exists({ mobile: '9876500000' }));
    });

    await check('correct OTP finishes signup (mobileVerified becomes true)', async () => {
      const r = await call(auth.verifyOTP, { body: { mobile: '9876500000', otp: '9999' } });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const s: any = await Seller.findOne({ mobile: '9876500000' }).lean();
      assert.equal(s.mobileVerified, true);
    });

    await check('a finished (verified) account is never overwritten: 409 asks to log in', async () => {
      const r = await call(auth.register, { body: form({ mobile: '9876500000', storeName: 'Hijack' }) });
      assert.equal(r.status, 409);
      assert.match(r.body.message, /mobile number already exists\. Please log in/);
      const s: any = await Seller.findOne({ mobile: '9876500000' }).lean();
      assert.equal(s.storeName, 'Ravi Super Store');
    });

    await check('sellers created before this change (no mobileVerified) are never overwritten', async () => {
      await Seller.collection.insertOne({
        sellerName: 'Old', mobile: '9000000001', email: 'old@example.com', storeName: 'Old Store',
        status: 'Pending', categories: ['Grocery'], createdAt: new Date(), updatedAt: new Date(),
      });
      const r = await call(auth.register, { body: form({ mobile: '9000000001', email: 'new@example.com' }) });
      assert.equal(r.status, 409);
      const s: any = await Seller.findOne({ mobile: '9000000001' }).lean();
      assert.equal(s.storeName, 'Old Store');
    });

    await check('email of another account is refused, even for an unfinished signup', async () => {
      await call(auth.register, { body: form({ mobile: '9111111111', email: 'pending@example.com' }) });
      const r = await call(auth.register, { body: form({ mobile: '9111111111', email: 'OLD@example.com' }) });
      assert.equal(r.status, 409);
      assert.match(r.body.message, /email already exists/);
    });

    await check('an unfinished signup that admin already rejected is not reused', async () => {
      await Seller.updateOne({ mobile: '9111111111' }, { $set: { status: 'Rejected' } });
      const r = await call(auth.register, { body: form({ mobile: '9111111111', email: 'pending@example.com' }) });
      assert.equal(r.status, 409);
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
