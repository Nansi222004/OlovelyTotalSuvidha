/**
 * Buy X Get Y (BOGO) calculation engine: pure, deterministic, no database access.
 *
 * Rules (see memory "bogo-business-rules"):
 *  - Prices always come from the caller's server-side line data, never the client.
 *  - Each cart UNIT can take part in at most one promotion (as a buy unit or a free unit),
 *    so overlapping offers never double-discount the same quantity.
 *  - Promotions are evaluated in a fixed order: priority ASC, then createdAt ASC, then id ASC.
 *  - Within a promotion, each cycle frees the CHEAPEST remaining get-eligible units and consumes
 *    the most expensive remaining buy-eligible units (keeps cheap units available as future
 *    free candidates and makes the result independent of cart order).
 *  - sameProductOnly: cycles are formed per product; free units come from that same product.
 *  - Seller-owned promotions only ever see that seller's lines.
 *  - Wholesale-priced lines participate in BOGO using their server-verified wholesale unit price.
 */

export const round2 = (n: number): number => Math.round((Number(n) || 0) * 100) / 100;

export interface BogoLine {
  lineId: string;
  productId: string;
  categoryId?: string;
  subcategoryId?: string;
  sellerId?: string;
  unitPrice: number;
  quantity: number;
  isWholesale?: boolean;
}

export interface BogoPromotion {
  id: string;
  code?: string;
  title?: string;
  priority?: number;
  createdAt?: string | Date;
  ownerType?: "Admin" | "Seller";
  sellerId?: string | null;
  fundedBy?: "PLATFORM" | "SELLER";
  minimumPurchase?: number;
  maximumDiscount?: number;
  bogo: {
    buyQuantity: number;
    getQuantity: number;
    freeWeightGrams?: number;
    freeDiscountPercent?: number;
    buyProductIds?: string[];
    buyCategoryIds?: string[];
    getProductIds?: string[];
    getCategoryIds?: string[];
    sameProductOnly?: boolean;
  };
}

export interface BogoUnitAllocation {
  lineId: string;
  productId: string;
  quantity: number;
  unitPrice: number;
}

export interface BogoFreeAllocation extends BogoUnitAllocation {
  unitDiscount: number;
  discount: number;
}

export interface BogoApplication {
  promotionId: string;
  code?: string;
  title?: string;
  fundedBy: "PLATFORM" | "SELLER";
  sellerId?: string | null;
  buyQuantity: number;
  getQuantity: number;
  freeWeightGrams?: number;
  freeDiscountPercent: number;
  cycles: number;
  discount: number;
  buyUnits: BogoUnitAllocation[];
  freeUnits: BogoFreeAllocation[];
}

export interface BogoLineResult {
  promoDiscount: number;
  platformFundedDiscount: number;
  sellerFundedDiscount: number;
  freeQuantity: number;
  freeWeightGrams?: number;
  promotionIds: string[];
}

export interface BogoNudge {
  promotionId: string;
  title?: string;
  label: string;
  qualifyingUnits: number;
  unitsNeeded: number;
  message: string;
}

export interface BogoResult {
  applications: BogoApplication[];
  lines: Record<string, BogoLineResult>;
  totalDiscount: number;
  platformFundedDiscount: number;
  sellerFundedDiscount: number;
  nudges: BogoNudge[];
}

interface Unit {
  key: string; // lineId#index (stable, deterministic)
  lineId: string;
  productId: string;
  unitPrice: number;
  line: BogoLine;
}

export const formatWeightLabel = (grams: number): string => {
  const g = Math.round(Number(grams) || 0);
  if (g >= 1000) {
    const kg = g / 1000;
    return Number.isInteger(kg) ? `${kg}kg` : `${Number(kg.toFixed(2))}kg`;
  }
  return `${g}g`;
};

export const bogoLabel = (buy: number, get: number, pct = 100, freeWeightGrams?: number): string => {
  if (freeWeightGrams && Number(freeWeightGrams) >= 50) {
    const w = formatWeightLabel(Number(freeWeightGrams));
    return pct >= 100 ? `BUY ${buy} GET ${w} FREE` : `BUY ${buy} GET ${w} AT ${pct}% OFF`;
  }
  return pct >= 100 ? `BUY ${buy} GET ${get} FREE` : `BUY ${buy} GET ${get} AT ${pct}% OFF`;
};

const idSet = (ids?: Array<string | null | undefined>) =>
  new Set((ids || []).filter(Boolean).map((x) => String(x)));

const matches = (line: BogoLine, productIds: Set<string>, categoryIds: Set<string>): boolean => {
  if (productIds.size === 0 && categoryIds.size === 0) return true;
  if (productIds.has(String(line.productId))) return true;
  if (line.categoryId && categoryIds.has(String(line.categoryId))) return true;
  if (line.subcategoryId && categoryIds.has(String(line.subcategoryId))) return true;
  return false;
};

/** Deterministic order of evaluation for competing promotions. */
export const sortPromotions = (promos: BogoPromotion[]): BogoPromotion[] =>
  [...promos].sort((a, b) => {
    const pa = Number.isFinite(Number(a.priority)) ? Number(a.priority) : 100;
    const pb = Number.isFinite(Number(b.priority)) ? Number(b.priority) : 100;
    if (pa !== pb) return pa - pb;
    const ta = a.createdAt ? new Date(a.createdAt).getTime() : 0;
    const tb = b.createdAt ? new Date(b.createdAt).getTime() : 0;
    if (ta !== tb) return ta - tb;
    return String(a.id).localeCompare(String(b.id));
  });

/** Ascending by price, ties broken by stable unit key. */
const cheapestFirst = (a: Unit, b: Unit) => a.unitPrice - b.unitPrice || a.key.localeCompare(b.key);
/** Descending by price, ties broken by stable unit key. */
const priciestFirst = (a: Unit, b: Unit) => b.unitPrice - a.unitPrice || a.key.localeCompare(b.key);

/**
 * Form as many cycles as possible from `pool`. Each cycle first takes X paid buy units, preferring
 * units that can ONLY be bought (so they never steal a free candidate), then the priciest; then the
 * Y cheapest remaining get-eligible units become free.
 */
const formCycles = (
  pool: Unit[],
  isBuy: (u: Unit) => boolean,
  isGet: (u: Unit) => boolean,
  X: number,
  Y: number,
): { cycles: number; buy: Unit[]; free: Unit[] } => {
  const used = new Set<string>();
  const buy: Unit[] = [];
  const free: Unit[] = [];
  let cycles = 0;
  const getCandidates = pool.filter(isGet).sort(cheapestFirst);
  const buyCandidates = pool
    .filter(isBuy)
    .sort((a, b) => Number(isGet(a)) - Number(isGet(b)) || priciestFirst(a, b));

  // Safety bound: a cycle needs X+Y units
  const maxCycles = Math.floor(pool.length / (X + Y));
  while (cycles < maxCycles) {
    const buyPick: Unit[] = [];
    for (const u of buyCandidates) {
      if (buyPick.length === X) break;
      if (!used.has(u.key)) buyPick.push(u);
    }
    if (buyPick.length < X) break;
    const buyKeys = new Set(buyPick.map((u) => u.key));
    const freePick: Unit[] = [];
    for (const u of getCandidates) {
      if (freePick.length === Y) break;
      if (!used.has(u.key) && !buyKeys.has(u.key)) freePick.push(u);
    }
    if (freePick.length < Y) break;
    buyPick.forEach((u) => used.add(u.key));
    freePick.forEach((u) => used.add(u.key));
    buy.push(...buyPick);
    free.push(...freePick);
    cycles += 1;
  }
  return { cycles, buy, free };
};

const groupAlloc = (units: Unit[]): BogoUnitAllocation[] => {
  const byLine = new Map<string, BogoUnitAllocation>();
  for (const u of units) {
    const cur = byLine.get(u.lineId);
    if (cur) cur.quantity += 1;
    else byLine.set(u.lineId, { lineId: u.lineId, productId: u.productId, quantity: 1, unitPrice: u.unitPrice });
  }
  return [...byLine.values()].sort((a, b) => a.lineId.localeCompare(b.lineId));
};

/**
 * Evaluate all promotions against the cart lines.
 * `now` is only used by callers for date filtering; the engine assumes promotions passed in are active.
 */
export const computeBogo = (promotionsIn: BogoPromotion[], linesIn: BogoLine[]): BogoResult => {
  const lines = linesIn
    .filter((l) => l && Number(l.quantity) > 0 && Number(l.unitPrice) >= 0)
    .map((l) => ({ ...l, quantity: Math.floor(Number(l.quantity)), unitPrice: round2(Number(l.unitPrice)) }));

  const units: Unit[] = [];
  for (const line of [...lines].sort((a, b) => String(a.lineId).localeCompare(String(b.lineId)))) {
    for (let i = 0; i < line.quantity; i += 1) {
      units.push({
        key: `${line.lineId}#${String(i).padStart(5, "0")}`,
        lineId: String(line.lineId),
        productId: String(line.productId),
        unitPrice: line.unitPrice,
        line,
      });
    }
  }

  const cartSubtotal = round2(lines.reduce((s, l) => s + l.unitPrice * l.quantity, 0));
  const consumed = new Set<string>();
  const applications: BogoApplication[] = [];
  const nudges: BogoNudge[] = [];

  for (const promo of sortPromotions(promotionsIn)) {
    const X = Math.floor(Number(promo.bogo?.buyQuantity));
    const freeGrams = Math.floor(Number(promo.bogo?.freeWeightGrams) || 0);
    const isWeightFree = freeGrams >= 50;
    const Y = isWeightFree ? 1 : Math.floor(Number(promo.bogo?.getQuantity));
    if (!(X >= 1) || !(Y >= 1)) continue;
    const pct = Math.min(100, Math.max(1, Number(promo.bogo.freeDiscountPercent) || 100));
    const sellerScope = promo.ownerType === "Seller" && promo.sellerId ? String(promo.sellerId) : null;

    const buyP = idSet(promo.bogo.buyProductIds);
    const buyC = idSet(promo.bogo.buyCategoryIds);
    const getP = idSet(promo.bogo.getProductIds);
    const getC = idSet(promo.bogo.getCategoryIds);
    const getListEmpty = getP.size === 0 && getC.size === 0;

    const inScope = (u: Unit) => !sellerScope || String(u.line.sellerId || "") === sellerScope;
    const isBuy = (u: Unit) => inScope(u) && matches(u.line, buyP, buyC);
    const isGet = (u: Unit) => inScope(u) && (getListEmpty ? matches(u.line, buyP, buyC) : matches(u.line, getP, getC));

    const available = units.filter((u) => !consumed.has(u.key) && (isBuy(u) || isGet(u)));

    // Minimum purchase: whole cart for platform offers, the seller's own lines for seller offers
    const scopeSubtotal = sellerScope
      ? round2(lines.filter((l) => String(l.sellerId || "") === sellerScope).reduce((s, l) => s + l.unitPrice * l.quantity, 0))
      : cartSubtotal;
    const minOk = !(Number(promo.minimumPurchase) > 0) || scopeSubtotal >= Number(promo.minimumPurchase);

    if (isWeightFree) {
      let cycles = 0;
      const buyUnits: Unit[] = [];
      const cycleLeadLineIds: string[] = [];
      if (minOk && available.length > 0) {
        const takeWeightCycles = (pool: Unit[]) => {
          const eligible = pool.filter(isBuy).sort(priciestFirst);
          const c = Math.floor(eligible.length / X);
          for (let i = 0; i < c; i++) {
            const slice = eligible.slice(i * X, (i + 1) * X);
            buyUnits.push(...slice);
            cycleLeadLineIds.push(slice[0].lineId);
          }
          return c;
        };
        if (promo.bogo.sameProductOnly) {
          const byProduct = new Map<string, Unit[]>();
          for (const u of available) {
            const arr = byProduct.get(u.productId) || [];
            arr.push(u);
            byProduct.set(u.productId, arr);
          }
          for (const productId of [...byProduct.keys()].sort()) {
            cycles += takeWeightCycles(byProduct.get(productId)!);
          }
        } else {
          cycles = takeWeightCycles(available);
        }
      }

      if (minOk) {
        const usedKeys = new Set(buyUnits.map((u) => u.key));
        const leftoverBuy = available.filter((u) => !usedKeys.has(u.key) && isBuy(u)).length;
        if (leftoverBuy > 0) {
          const needed = Math.max(1, X - leftoverBuy);
          nudges.push({
            promotionId: String(promo.id),
            title: promo.title,
            label: bogoLabel(X, Y, pct, freeGrams),
            qualifyingUnits: leftoverBuy,
            unitsNeeded: needed,
            message: `Add ${needed} more eligible item${needed > 1 ? "s" : ""} to get ${formatWeightLabel(freeGrams)} free`,
          });
        }
      }

      if (cycles === 0) continue;

      buyUnits.forEach((u) => consumed.add(u.key));
      const totalFreeGrams = cycles * freeGrams;
      applications.push({
        promotionId: String(promo.id),
        code: promo.code,
        title: promo.title,
        fundedBy: promo.ownerType === "Seller" ? "SELLER" : promo.fundedBy === "SELLER" ? "SELLER" : "PLATFORM",
        sellerId: sellerScope,
        buyQuantity: X,
        getQuantity: Y,
        freeWeightGrams: totalFreeGrams,
        freeDiscountPercent: pct,
        cycles,
        discount: 0,
        buyUnits: groupAlloc(buyUnits),
        freeUnits: [],
        // Stash cycle lead line ids via buyUnits/lineResults below
      });
      // Credit freeWeightGrams to each cycle's lead lineId when building lineResults
      (applications[applications.length - 1] as any)._cycleLeadLineIds = cycleLeadLineIds;
      (applications[applications.length - 1] as any)._perCycleGrams = freeGrams;
      continue;
    }

    let cycles = 0;
    let buyUnits: Unit[] = [];
    let freeUnits: Unit[] = [];
    if (minOk && available.length > 0) {
      if (promo.bogo.sameProductOnly) {
        const byProduct = new Map<string, Unit[]>();
        for (const u of available) {
          const arr = byProduct.get(u.productId) || [];
          arr.push(u);
          byProduct.set(u.productId, arr);
        }
        for (const productId of [...byProduct.keys()].sort()) {
          const pool = byProduct.get(productId)!;
          // Same product: a unit counts as buy if the product is buy-eligible and free if get-eligible
          const r = formCycles(pool, isBuy, isGet, X, Y);
          cycles += r.cycles;
          buyUnits.push(...r.buy);
          freeUnits.push(...r.free);
        }
      } else {
        const r = formCycles(available, isBuy, isGet, X, Y);
        cycles = r.cycles;
        buyUnits = r.buy;
        freeUnits = r.free;
      }
    }

    // Nudge: customer has qualifying units but not a complete cycle
    if (minOk) {
      const leftover = available.filter((u) => ![...buyUnits, ...freeUnits].some((x) => x.key === u.key));
      const leftoverBuy = leftover.filter(isBuy).length;
      if (leftover.length > 0 && leftoverBuy > 0) {
        const needed = Math.max(1, X + Y - leftover.length);
        nudges.push({
          promotionId: String(promo.id),
          title: promo.title,
          label: bogoLabel(X, Y, pct),
          qualifyingUnits: leftover.length,
          unitsNeeded: needed,
          message: `Add ${needed} more eligible item${needed > 1 ? "s" : ""} to get ${Y} ${pct >= 100 ? "free" : `at ${pct}% off`}`,
        });
      }
    }

    if (cycles === 0 || freeUnits.length === 0) continue;

    // Discount per free unit, then the optional cap (allocated deterministically)
    const sortedFree = [...freeUnits].sort(cheapestFirst);
    let unitDiscounts = sortedFree.map((u) => round2((u.unitPrice * pct) / 100));
    let total = round2(unitDiscounts.reduce((s, d) => s + d, 0));
    const cap = Number(promo.maximumDiscount);
    if (cap > 0 && total > cap) {
      const factor = cap / total;
      unitDiscounts = unitDiscounts.map((d) => round2(d * factor));
      const drift = round2(cap - unitDiscounts.reduce((s, d) => s + d, 0));
      if (unitDiscounts.length > 0) unitDiscounts[unitDiscounts.length - 1] = round2(unitDiscounts[unitDiscounts.length - 1] + drift);
      total = round2(cap);
    }

    // Mark units consumed so no other promotion can use them
    [...buyUnits, ...freeUnits].forEach((u) => consumed.add(u.key));

    const freeByLine = new Map<string, BogoFreeAllocation>();
    sortedFree.forEach((u, i) => {
      const cur = freeByLine.get(u.lineId);
      if (cur) {
        cur.quantity += 1;
        cur.discount = round2(cur.discount + unitDiscounts[i]);
      } else {
        freeByLine.set(u.lineId, {
          lineId: u.lineId,
          productId: u.productId,
          quantity: 1,
          unitPrice: u.unitPrice,
          unitDiscount: unitDiscounts[i],
          discount: unitDiscounts[i],
        });
      }
    });
    const freeAlloc = [...freeByLine.values()]
      .map((f) => ({ ...f, unitDiscount: round2(f.discount / f.quantity) }))
      .sort((a, b) => a.lineId.localeCompare(b.lineId));

    applications.push({
      promotionId: String(promo.id),
      code: promo.code,
      title: promo.title,
      fundedBy: promo.ownerType === "Seller" ? "SELLER" : promo.fundedBy === "SELLER" ? "SELLER" : "PLATFORM",
      sellerId: sellerScope,
      buyQuantity: X,
      getQuantity: Y,
      freeDiscountPercent: pct,
      cycles,
      discount: total,
      buyUnits: groupAlloc(buyUnits),
      freeUnits: freeAlloc,
    });
  }

  const lineResults: Record<string, BogoLineResult> = {};
  for (const l of lines) {
    lineResults[String(l.lineId)] = {
      promoDiscount: 0,
      platformFundedDiscount: 0,
      sellerFundedDiscount: 0,
      freeQuantity: 0,
      freeWeightGrams: 0,
      promotionIds: [],
    };
  }
  for (const app of applications) {
    const leadLines: string[] | undefined = (app as any)._cycleLeadLineIds;
    const perCycleGrams: number = Number((app as any)._perCycleGrams) || 0;
    if (leadLines && perCycleGrams > 0) {
      for (const lid of leadLines) {
        const r = lineResults[lid];
        if (r) {
          r.freeWeightGrams = (r.freeWeightGrams || 0) + perCycleGrams;
          if (!r.promotionIds.includes(app.promotionId)) r.promotionIds.push(app.promotionId);
        }
      }
      delete (app as any)._cycleLeadLineIds;
      delete (app as any)._perCycleGrams;
    }
    for (const f of app.freeUnits) {
      const r = lineResults[f.lineId];
      if (!r) continue;
      r.promoDiscount = round2(r.promoDiscount + f.discount);
      if (app.fundedBy === "SELLER") r.sellerFundedDiscount = round2(r.sellerFundedDiscount + f.discount);
      else r.platformFundedDiscount = round2(r.platformFundedDiscount + f.discount);
      r.freeQuantity += f.quantity;
      if (!r.promotionIds.includes(app.promotionId)) r.promotionIds.push(app.promotionId);
    }
    for (const b of app.buyUnits) {
      const r = lineResults[b.lineId];
      if (r && !r.promotionIds.includes(app.promotionId)) r.promotionIds.push(app.promotionId);
    }
  }

  const totalDiscount = round2(applications.reduce((s, a) => s + a.discount, 0));
  const sellerFunded = round2(applications.filter((a) => a.fundedBy === "SELLER").reduce((s, a) => s + a.discount, 0));
  return {
    applications,
    lines: lineResults,
    totalDiscount,
    platformFundedDiscount: round2(totalDiscount - sellerFunded),
    sellerFundedDiscount: sellerFunded,
    nudges,
  };
};

/**
 * Claw-back refund rule for BOGO orders (decided 2026-12-08):
 * refund = what the customer paid for the units held before the event
 *        − what they would pay for the units they keep, re-priced with the SAME promotions.
 * Returning the free unit therefore refunds ₹0, and returning a buy unit while keeping the free
 * one refunds buy price − free discount. Coupon discount (applied after BOGO) is re-spread
 * proportionally over the post-BOGO value, matching the existing coupon refund behaviour.
 * The result is clamped to [0, paid value of the returned units].
 */
export interface PromoRefundInput {
  promotions: BogoPromotion[];
  /** Original order lines (server snapshot prices). */
  lines: BogoLine[];
  /** Units already gone before this event, by lineId. */
  goneBefore: Record<string, number>;
  /** Units leaving in this event, by lineId. */
  leaving: Record<string, number>;
  /** Coupon discount (platform-funded) on the original order, applied after BOGO. */
  couponDiscount: number;
}

export interface PromoRefundResult {
  refund: number;
  payableBefore: number;
  payableAfter: number;
  before: BogoResult;
  after: BogoResult;
}

const keptLines = (lines: BogoLine[], gone: Record<string, number>): BogoLine[] =>
  lines
    .map((l) => ({ ...l, quantity: Math.max(0, Math.floor(Number(l.quantity)) - Math.floor(Number(gone[String(l.lineId)] || 0))) }))
    .filter((l) => l.quantity > 0);

export const computePromotionAwareRefund = (input: PromoRefundInput): PromoRefundResult => {
  const original = computeBogo(input.promotions, input.lines);
  const originalPostBogo = round2(
    input.lines.reduce((s, l) => s + l.unitPrice * l.quantity, 0) - original.totalDiscount,
  );
  const coupon = Math.max(0, Number(input.couponDiscount) || 0);

  const payable = (lines: BogoLine[]) => {
    const r = computeBogo(input.promotions, lines);
    const gross = round2(lines.reduce((s, l) => s + l.unitPrice * l.quantity, 0));
    const postBogo = round2(gross - r.totalDiscount);
    const couponShare = originalPostBogo > 0 ? round2(Math.min(coupon, (coupon * postBogo) / originalPostBogo)) : 0;
    return { amount: round2(Math.max(0, postBogo - couponShare)), result: r };
  };

  const goneAfter: Record<string, number> = { ...input.goneBefore };
  for (const [k, v] of Object.entries(input.leaving)) goneAfter[k] = (goneAfter[k] || 0) + Number(v || 0);

  const before = payable(keptLines(input.lines, input.goneBefore));
  const after = payable(keptLines(input.lines, goneAfter));

  // Upper bound: never refund more than the gross value of the units leaving
  const leavingGross = round2(
    input.lines.reduce((s, l) => s + l.unitPrice * Math.min(Number(input.leaving[String(l.lineId)] || 0), l.quantity), 0),
  );
  const refund = round2(Math.min(leavingGross, Math.max(0, before.amount - after.amount)));
  return { refund, payableBefore: before.amount, payableAfter: after.amount, before: before.result, after: after.result };
};
