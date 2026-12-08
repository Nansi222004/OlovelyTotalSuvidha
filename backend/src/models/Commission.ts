import mongoose, { Document, Schema } from "mongoose";

export interface ICommission extends Document {
  order: mongoose.Types.ObjectId;
  orderItem?: mongoose.Types.ObjectId; // Optional for delivery boy commissions
  seller?: mongoose.Types.ObjectId; // For seller commissions
  deliveryBoy?: mongoose.Types.ObjectId; // For delivery boy commissions

  // Commission Type
  type: "SELLER" | "DELIVERY_BOY";

  // Commission Info
  orderAmount: number;
  /**
   * SELLER and percentage rider pay: a percentage. Distance rider pay (payBasis "DISTANCE"):
   * the effective ₹ per km (pay ÷ distance), which may be above 100.
   */
  commissionRate: number;
  commissionAmount: number;

  /** Rider commissions only: how the pay was worked out. Missing on records made before this field. */
  payBasis?: "PERCENTAGE" | "DISTANCE";
  /** Rider commissions paid by distance: the measured delivery distance in km. */
  distanceKm?: number;

  // Status
  status: "Pending" | "OnHold" | "Paid" | "Cancelled";
  onHoldUntil?: Date;

  /**
   * How the customer's money for this item reaches the platform (seller commissions only):
   * PREPAID (gateway/wallet), RIDER_COD (Olovely rider remits cash), COURIER_COD (Shiprocket
   * remittance, B-4), UNASSIGNED_COD (legacy self-delivered COD; admin confirms cash).
   * A Pending seller commission is settled ONLY by its own channel's settlement flow.
   */
  settlementChannel?: "PREPAID" | "RIDER_COD" | "COURIER_COD" | "UNASSIGNED_COD";

  // Payment
  paidAt?: Date;
  paymentReference?: string;

  createdAt: Date;
  updatedAt: Date;
}

const CommissionSchema = new Schema<ICommission>(
  {
    order: {
      type: Schema.Types.ObjectId,
      ref: "Order",
      required: [true, "Order is required"],
    },
    orderItem: {
      type: Schema.Types.ObjectId,
      ref: "OrderItem",
    },
    seller: {
      type: Schema.Types.ObjectId,
      ref: "Seller",
    },
    deliveryBoy: {
      type: Schema.Types.ObjectId,
      ref: "Delivery",
    },

    // Commission Type
    type: {
      type: String,
      enum: ["SELLER", "DELIVERY_BOY"],
      required: [true, "Commission type is required"],
    },

    // Commission Info
    orderAmount: {
      type: Number,
      required: [true, "Order amount is required"],
      min: [0, "Order amount cannot be negative"],
    },
    commissionRate: {
      type: Number,
      required: [true, "Commission rate is required"],
      min: [0, "Commission rate cannot be negative"],
      // A percentage cannot exceed 100, but distance rider pay stores ₹/km here, which can
      // (e.g. ₹40 base pay for a 0.3 km drop = ₹133/km). Capping it made Commission.create
      // throw and the rider got no earning at all.
      validate: {
        validator: function (this: any, v: number) {
          if (this?.payBasis === "DISTANCE") return true;
          return v <= 100;
        },
        message: "Commission rate cannot exceed 100%",
      },
    },
    payBasis: {
      type: String,
      enum: ["PERCENTAGE", "DISTANCE"],
    },
    distanceKm: {
      type: Number,
      min: [0, "Distance cannot be negative"],
    },
    commissionAmount: {
      type: Number,
      required: [true, "Commission amount is required"],
      min: [0, "Commission amount cannot be negative"],
    },

    // Status
    status: {
      type: String,
      enum: ["Pending", "OnHold", "Paid", "Cancelled"],
      default: "Pending",
    },
    onHoldUntil: {
      type: Date,
    },
    settlementChannel: {
      type: String,
      enum: ["PREPAID", "RIDER_COD", "COURIER_COD", "UNASSIGNED_COD"],
    },

    // Payment
    paidAt: {
      type: Date,
    },
    paymentReference: {
      type: String,
      trim: true,
    },
  },
  {
    timestamps: true,
  }
);

// Indexes
CommissionSchema.index({ seller: 1, status: 1 });
CommissionSchema.index({ order: 1 });
CommissionSchema.index({ status: 1, onHoldUntil: 1 });
// R-07 uniqueness (one SELLER record per order item, one DELIVERY_BOY record per order) is created by
// src/scripts/migrations/createCommissionUniqueIndexes.ts AFTER the duplicate check passes, and
// is NOT auto-built here so that a production duplicate cannot break application start-up.

const Commission = (mongoose.models.Commission as mongoose.Model<ICommission>) || mongoose.model<ICommission>("Commission", CommissionSchema);

export default Commission;
