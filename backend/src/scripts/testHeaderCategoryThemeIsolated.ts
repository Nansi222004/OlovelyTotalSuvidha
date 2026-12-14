/**
 * Header category theme/slug separation tests against an in-memory MongoDB (never reads MONGODB_URI).
 * Run: npm run test:header-category-theme
 */
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';

delete process.env.MONGODB_URI;
delete process.env.MONGO_URI;

import HeaderCategory from '../models/HeaderCategory';
import * as controller from '../modules/admin/controllers/headerCategoryController';
import { getTheme, registerHeaderCategoryThemes, themes } from '../../../frontend/src/utils/themes';

const call = (handler: any, req: any): Promise<{ status: number; body: any }> =>
  new Promise((resolve, reject) => {
    const res: any = {
      statusCode: 200,
      status(code: number) { this.statusCode = code; return this; },
      json(body: any) { resolve({ status: this.statusCode, body }); return this; },
    };
    Promise.resolve(handler({ query: {}, params: {}, body: {}, ...req }, res)).catch(reject);
  });

const base = { iconLibrary: 'Custom', iconName: 'food', status: 'Published' };

async function run() {
  const replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  const results: string[] = [];
  const check = async (name: string, fn: () => Promise<void>) => {
    try { await fn(); results.push(`PASS ${name}`); } catch (e: any) { results.push(`FAIL ${name}\n     ${e?.message || e}`); }
  };
  try {
    await mongoose.connect(replSet.getUri('olovely_header_theme_test'));
    await HeaderCategory.init();
    // Records saved before the `theme` field existed: slug doubles as theme key.
    await HeaderCategory.collection.insertMany([
      { ...base, name: 'Wedding', slug: 'wedding', order: 0, createdAt: new Date(), updatedAt: new Date() },
      { ...base, name: 'Grocery', slug: 'grocery', order: 1, createdAt: new Date(), updatedAt: new Date() },
    ]);

    let food: any;
    await check('a new category can reuse a color already used by another category', async () => {
      const r = await call(controller.createHeaderCategory, { body: { ...base, name: 'Food', theme: 'wedding' } });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      food = r.body;
      assert.equal(food.slug, 'food');
      assert.equal(food.theme, 'wedding');
    });

    await check('duplicate name is refused with a clear message, any case', async () => {
      const r = await call(controller.createHeaderCategory, { body: { ...base, name: '  FOOD ', theme: 'gold' } });
      assert.equal(r.status, 400);
      assert.match(r.body.message, /named "Food" already exists/);
    });

    await check('name whose slug is taken or reserved gets a unique slug', async () => {
      await HeaderCategory.collection.insertOne({ ...base, name: 'Old Electronics', slug: 'electronics', order: 2 });
      const r = await call(controller.createHeaderCategory, { body: { ...base, name: 'Electronics', theme: 'teal' } });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      assert.equal(r.body.slug, 'electronics-2');
      const all = await call(controller.createHeaderCategory, { body: { ...base, name: 'All', theme: 'teal' } });
      assert.equal(all.body.slug, 'all-2');
      const amp = await call(controller.createHeaderCategory, { body: { ...base, name: 'Tea & Coffee', theme: 'gold' } });
      assert.equal(amp.body.slug, 'tea-and-coffee');
    });

    await check('editing the color never changes the slug (promo strips / tabs stay linked)', async () => {
      const wedding: any = await HeaderCategory.findOne({ slug: 'wedding' }).lean();
      const r = await call(controller.updateHeaderCategory, {
        params: { id: wedding._id.toString() },
        body: { ...base, name: 'Wedding', theme: 'gold' },
      });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.slug, 'wedding');
      assert.equal(r.body.theme, 'gold');
    });

    await check('renaming to another category name is refused; renaming self (case) is allowed', async () => {
      const r = await call(controller.updateHeaderCategory, {
        params: { id: food._id.toString() }, body: { ...base, name: 'grocery', theme: 'wedding' },
      });
      assert.equal(r.status, 400);
      const ok = await call(controller.updateHeaderCategory, {
        params: { id: food._id.toString() }, body: { ...base, name: 'FOOD', theme: 'orange' },
      });
      assert.equal(ok.status, 200, JSON.stringify(ok.body));
      assert.equal(ok.body.slug, 'food');
    });

    await check('old admin bundle sending theme as `slug` still works and does not touch the slug', async () => {
      const r = await call(controller.createHeaderCategory, { body: { ...base, name: 'Snacks', slug: 'wedding' } });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      assert.equal(r.body.slug, 'snacks');
      assert.equal(r.body.theme, 'wedding');
    });

    await check('public endpoint returns theme for new records and leaves legacy ones as they were', async () => {
      const r = await call(controller.getHeaderCategories, {});
      const bySlug = Object.fromEntries(r.body.map((c: any) => [c.slug, c]));
      assert.equal(bySlug.food.theme, 'orange');
      assert.equal(bySlug.grocery.theme, undefined);
    });

    await check('frontend getTheme resolves slug -> theme, legacy slug -> itself, unknown -> all', async () => {
      registerHeaderCategoryThemes([{ slug: 'food', theme: 'orange' }, { slug: 'grocery' }, { slug: 'x', theme: 'no-such-theme' }]);
      assert.equal(getTheme('food'), themes.orange);
      assert.equal(getTheme('grocery'), themes.grocery);
      assert.equal(getTheme('x'), themes.all);
      assert.equal(getTheme('nothing'), themes.all);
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
