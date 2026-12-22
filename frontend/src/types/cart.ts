import { Product } from './domain';
import type { CartPromotions } from '../services/api/promotionService';

export interface CartItem {
  id?: string;
  product: Product;
  quantity: number;
  variant?: any;
  isWholesale?: boolean;
  wholesalePrice?: number;
  wholesaleMinimumQuantity?: number;
  price?: number;
  availableStock?: number;
  isOutOfStock?: boolean;
  isInsufficientStock?: boolean;
  isStockBelowMoq?: boolean;
  variantTitle?: string;
}

export interface Cart {
  items: CartItem[];
  totalItemCount?: number;
  itemCount?: number;
  total: number;
  estimatedDeliveryFee?: number;
  qcDeliveryFee?: number;
  ecomShippingFee?: number;
  platformFee?: number;
  freeDeliveryThreshold?: number;
  minimumOrderValue?: number;
  /** Small cart fee charged on this cart (0 = none). Server-computed. */
  smallCartFee?: number;
  /** Quick Commerce value still needed to avoid the small cart fee. */
  amountToAvoidSmallCartFee?: number;
  /** Fee the admin configured (shown in the "add more" hint). */
  configuredSmallCartFee?: number;
  /** Courier free-shipping threshold (0 = follows freeDeliveryThreshold). */
  ecomFreeShippingThreshold?: number;
  amountToFreeCourierShipping?: number;
  /** Combined COD charge added when Cash on Delivery is selected. Server-computed. */
  codCharge?: number;
  /** Quick Commerce COD charge component. Server-computed. */
  qcCodCharge?: number;
  /** E-Commerce (courier) COD charge component. Server-computed. */
  ecomCodCharge?: number;
  codAllowed?: boolean;
  qcCodAllowed?: boolean;
  ecomCodAllowed?: boolean;
  codDisabledReason?: string;
  codChargeType?: 'FIXED' | 'PERCENTAGE';
  /** Percent, when codChargeType is PERCENTAGE. */
  codChargeRate?: number;
  /** Automatic Buy X Get Y discount on free units. Server-computed; subtract from total. */
  promotionDiscount?: number;
  /** Applied offers (with free items by cart item id) and "add N more" nudges. Server-computed. */
  promotions?: CartPromotions;
  firstOrderFreeShippingEligible?: boolean;
  firstOrderFreeShippingApplied?: boolean;
  normalEstimatedDeliveryFee?: number;
  shippingDiscount?: number;
  debug_config?: any;
  backendTotal?: number;
  groups?: {
    quickCommerce?: {
      items: any[];
      subtotal: number;
      fulfillmentType: string;
      estimatedDelivery?: string;
      estimatedDeliveryTime?: string;
      deliveryFee: number;
    };
    ecommerce?: {
      items: any[];
      subtotal: number;
      fulfillmentType: string;
      estimatedDelivery?: string;
      estimatedDeliveryTime?: string;
      shippingFee: number;
      note?: string;
    };
  };
}
