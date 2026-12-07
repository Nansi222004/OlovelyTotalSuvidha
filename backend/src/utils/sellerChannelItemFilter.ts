import mongoose from "mongoose";
import Product from "../models/Product";
import OrderItem from "../models/OrderItem";

/**
 * Channel condition for a seller's OrderItems.
 *
 * Classifies each order item by the `productType` snapshot stored on the item at
 * checkout, NOT by the product's current state. Looking up current products hid
 * all order history (including orders still awaiting action) once a product was
 * deleted, reassigned, or re-typed.
 *
 * Legacy items saved without a `productType` fall back to the current product lookup.
 * Safe for both `find()` and `aggregate()` `$match` (uses ObjectIds, no casting needed).
 */
export async function buildSellerItemChannelCondition(
  sellerId: string | mongoose.Types.ObjectId,
  activeChannel: string,
): Promise<Record<string, any>> {
  const sellerObjectId = new mongoose.Types.ObjectId(String(sellerId));
  const [legacyProductIds, legacyOrderIds] = await Promise.all([
    Product.find({
      seller: sellerId,
      productType: { $in: [activeChannel, "BOTH"] },
    }).distinct("_id"),
    // Legacy items whose product is gone: classify by the parent order's own single channel
    OrderItem.aggregate([
      { $match: { seller: sellerObjectId, productType: null } },
      { $lookup: { from: "orders", localField: "order", foreignField: "_id", as: "o" } },
      { $match: { "o.orderType": activeChannel } },
      { $group: { _id: "$order" } },
    ]).then((rows) => rows.map((r: { _id: mongoose.Types.ObjectId }) => r._id)),
  ]);

  return {
    $or: [
      { productType: activeChannel },
      { productType: null, product: { $in: legacyProductIds } },
      { productType: null, order: { $in: legacyOrderIds } },
    ],
  };
}

/** Adds the channel condition to an existing filter without clobbering another `$or`. */
export async function applySellerItemChannelFilter(
  filter: Record<string, any>,
  sellerId: string | mongoose.Types.ObjectId,
  activeChannel: string | null | undefined,
): Promise<Record<string, any>> {
  if (!activeChannel) return filter;
  const condition = await buildSellerItemChannelCondition(sellerId, activeChannel);
  filter.$and = [...(Array.isArray(filter.$and) ? filter.$and : []), condition];
  return filter;
}
