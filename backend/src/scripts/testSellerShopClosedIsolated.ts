/**
 * A seller who switches their shop Offline takes no new orders:
 * add to cart, cart quantity change and checkout are all refused (Quick Commerce and Ecommerce),
 * and their store drops out of the "nearby sellers" list.
 *
 * NEVER reads MONGODB_URI/MONGO_URI: in-memory MongoDB replica set only.
 * Run: npm run test:seller-shop-closed
 */
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";

delete process.env.MONGODB_URI;
delete process.env.MONGO_URI;
delete process.env.SHIPROCKET_EMAIL;
delete process.env.SHIPROCKET_PASSWORD;
process.env.SHIPPING_PROVIDER = "mock";
process.env.NODE_ENV = "test";
process.env.USE_MOCK_PAYMENT = "true";
process.env.FINANCE_SCHEDULER_ENABLED = "false";

import Order from "../models/Order";
import Customer from "../models/Customer";
import Seller from "../models/Seller";
import Product from "../models/Product";
import Category from "../models/Category";
import Cart from "../models/Cart";
import CartItem from "../models/CartItem";
import AppSettings from "../models/AppSettings";
import { createOrder } from "../modules/customer/controllers/customerOrderController";
import { addToCart, updateCartItem } from "../modules/customer/controllers/customerCartController";
import { findSellersWithinRange } from "../utils/locationHelper";
import { isSellerShopClosed } from "../utils/inventoryHelper";

const results: string[] = [];
async function check(name: string, fn: () => Promise<void>) {
  try { await fn(); results.push(`PASS ${name}`); } catch (e: any) { results.push(`FAIL ${name}\n     ${e?.message || e}`); }
}

const call = async (handler: any, req: any) => {
  const res: any = {
    statusCode: 200,
    body: null,
    status(code: number) { this.statusCode = code; return this; },
    json(payload: any) { this.body = payload; return this; },
  };
  await handler({ app: { get: () => null }, headers: {}, query: {}, params: {}, ...req }, res);
  return res;
};

let seq = 0;
const uniq = () => `${Date.now()}${++seq}`;
const INDORE = { lat: 22.7196, lng: 75.8577 };

async function main() {
  const replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: "wiredTiger" } });
  await mongoose.connect(replSet.getUri());
  try {
    await AppSettings.getSettings();
    await Promise.all([Order.syncIndexes(), Seller.syncIndexes()]);
    const category = await Category.create({ name: `Cat ${uniq()}`, slug: `cat-${uniq()}`, status: "Active" });

    const mkSeller = (name: string, extra: Record<string, any> = {}) => {
      const u = uniq();
      return Seller.create({
        sellerName: name, storeName: name, email: `s${u}@t.test`, mobile: `8${u.slice(-9)}`,
        category: "General", commissionRate: 10, commission: 10, status: "Approved",
        latitude: String(INDORE.lat), longitude: String(INDORE.lng), serviceRadiusKm: 10,
        location: { type: "Point", coordinates: [INDORE.lng, INDORE.lat] },
        ...extra,
      });
    };
    const mkProduct = (seller: any) =>
      Product.create({
        productName: `Prod ${uniq()}`, price: 100, discPrice: 100, stock: 50,
        seller: seller._id, category: category._id, headerCategoryId: new mongoose.Types.ObjectId(),
        status: "Active", publish: true, productType: "ECOMMERCE",
      });
    const u = uniq();
    const customer = await Customer.create({ name: "Cust", email: `c${u}@t.test`, phone: `9${u.slice(-9)}`, walletAmount: 0 });
    const user = { userId: String(customer._id), userType: "Customer" };
    const orderBody = (product: any) => ({
      items: [{ product: { id: String(product._id), name: product.productName }, quantity: 1 }],
      address: { name: "T", phone: "9999999999", address: "Street 1", city: "Indore", state: "MP", pincode: "452001", latitude: INDORE.lat, longitude: INDORE.lng },
      paymentMethod: "COD",
    });

    const openSeller = await mkSeller("Open Store");
    const closedSeller = await mkSeller("Neelam Store", { isShopOpen: false });
    const openProduct = await mkProduct(openSeller);
    const closedProduct = await mkProduct(closedSeller);

    await check("closed shop drops out of the nearby sellers list; open shop stays", async () => {
      const ids = (await findSellersWithinRange(INDORE.lat, INDORE.lng)).map(String);
      assert.ok(ids.includes(String(openSeller._id)), "open seller missing");
      assert.ok(!ids.includes(String(closedSeller._id)), "closed seller still listed");
    });

    await check("add to cart refuses an Ecommerce item from a closed shop", async () => {
      const r = await call(addToCart, { user, body: { productId: String(closedProduct._id), quantity: 1 } });
      assert.equal(r.statusCode, 400, JSON.stringify(r.body));
      assert.equal(r.body.errorCode, "SHOP_CLOSED");
      assert.match(r.body.message, /Neelam Store is closed right now/);
    });

    await check("add to cart still works for an open shop", async () => {
      const r = await call(addToCart, { user, body: { productId: String(openProduct._id), quantity: 1 } });
      assert.ok(r.statusCode < 300, `${r.statusCode} ${r.body?.message}`);
    });

    await check("changing quantity of a closed shop's item already in the cart is refused", async () => {
      const cart = (await Cart.findOne({ customer: customer._id })) || (await Cart.create({ customer: customer._id }));
      const item = await CartItem.create({ cart: cart._id, product: closedProduct._id, quantity: 1, productType: "ECOMMERCE" });
      const r = await call(updateCartItem, { user, params: { itemId: String(item._id) }, body: { quantity: 2 } });
      assert.equal(r.statusCode, 400, JSON.stringify(r.body));
      assert.equal(r.body.errorCode, "SHOP_CLOSED");
      assert.equal((await CartItem.findById(item._id))!.quantity, 1);
    });

    await check("checkout with a closed shop's item is refused, no order and no stock taken", async () => {
      const before = await Order.countDocuments();
      const r = await call(createOrder, { user, body: orderBody(closedProduct) });
      assert.equal(r.statusCode, 400, JSON.stringify(r.body?.message));
      assert.equal(r.body.code, "SHOP_CLOSED");
      assert.match(r.body.message, /Neelam Store is closed right now/);
      assert.equal(await Order.countDocuments(), before);
      assert.equal((await Product.findById(closedProduct._id))!.stock, 50);
    });

    await check("after the seller reopens, checkout goes through", async () => {
      await Seller.updateOne({ _id: closedSeller._id }, { $set: { isShopOpen: true } });
      const r = await call(createOrder, { user, body: orderBody(closedProduct) });
      assert.equal(r.statusCode, 201, `${r.statusCode} ${r.body?.message}`);
    });

    await check("the platform (admin) store is never treated as closed", async () => {
      assert.equal(isSellerShopClosed({ isShopOpen: false, isPlatform: true }, {}), false);
      assert.equal(isSellerShopClosed({ isShopOpen: false }, { ownerType: "PLATFORM" }), false);
      assert.equal(isSellerShopClosed({ isShopOpen: false }, { ownerType: "VENDOR" }), true);
      assert.equal(isSellerShopClosed({}, {}), false);
    });
  } finally {
    await mongoose.disconnect();
    await replSet.stop();
  }
  console.log(results.join("\n"));
  const failed = results.filter((r) => r.startsWith("FAIL")).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  if (failed) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
