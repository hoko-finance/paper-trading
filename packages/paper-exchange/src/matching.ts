import type { OrderBook } from '@hoko/schemas';
import {
  floorToLot,
  isOnLot,
  type Liquidity,
  PAPER_LIQUIDITY_WINDOW_MS,
  PAPER_MAX_ORDER_NOTIONAL,
  paperFee,
  roundMoney,
} from './rules';

export type OrderSide = 'buy' | 'sell';
export type PositionSide = 'long' | 'short';

export interface BookLevel {
  price: number;
  size: number;
}

export interface ConsumedLevel {
  book: 'bids' | 'asks';
  price: number;
  size: number;
  ts: number;
}

export interface Fill {
  price: number;
  qty: number;
}

export type MatchRejectReason =
  | 'invalid_qty'
  | 'below_min_size'
  | 'empty_book'
  | 'insufficient_depth'
  | 'notional_cap'
  | 'post_only_would_take'
  | 'fok_unfilled'
  | 'reduce_only_no_position';

export interface MatchOk {
  ok: true;
  fills: Fill[];
  filledQty: number;
  avgPrice: number;
  notional: number;
  fee: number;
  liquidity: Liquidity;
  remainingQty: number;
  consumed: ConsumedLevel[];
}

export interface MatchRejected {
  ok: false;
  reason: MatchRejectReason;
}

export type MatchResult = MatchOk | MatchRejected;

interface LotRules {
  lotSize: string;
  minTradeSize: string;
}

export function takenBook(side: OrderSide): 'bids' | 'asks' {
  return side === 'buy' ? 'asks' : 'bids';
}

export function parseLevels(
  levels: OrderBook['bids'],
  book: 'bids' | 'asks',
): BookLevel[] {
  const out: BookLevel[] = [];
  for (const [p, s] of levels) {
    const price = Number(p);
    const size = Number(s);
    if (price > 0 && size > 0) out.push({ price, size });
  }
  out.sort((a, b) => (book === 'asks' ? a.price - b.price : b.price - a.price));
  return out;
}

export function pruneConsumed(
  consumed: readonly ConsumedLevel[],
  now: number,
  windowMs = PAPER_LIQUIDITY_WINDOW_MS,
): ConsumedLevel[] {
  return consumed.filter((c) => now - c.ts < windowMs && c.ts <= now);
}

export function effectiveLevels(
  levels: readonly BookLevel[],
  consumed: readonly ConsumedLevel[],
  book: 'bids' | 'asks',
): BookLevel[] {
  const used = new Map<number, number>();
  for (const c of consumed) {
    if (c.book !== book) continue;
    used.set(c.price, (used.get(c.price) ?? 0) + c.size);
  }
  const out: BookLevel[] = [];
  for (const level of levels) {
    const size = level.size - (used.get(level.price) ?? 0);
    if (size > 1e-12) out.push({ price: level.price, size });
  }
  return out;
}

function walk(
  levels: readonly BookLevel[],
  qty: number,
  lotSize: string,
  side: OrderSide,
  limitPrice?: number,
): { fills: Fill[]; filled: number } {
  const fills: Fill[] = [];
  let remaining = qty;
  for (const level of levels) {
    if (remaining <= 0) break;
    if (limitPrice !== undefined) {
      const beyond =
        side === 'buy' ? level.price > limitPrice : level.price < limitPrice;
      if (beyond) break;
    }
    const take = floorToLot(Math.min(remaining, level.size), lotSize);
    if (take <= 0) continue;
    fills.push({ price: level.price, qty: take });
    remaining = floorToLot(remaining - take, lotSize);
  }
  const filled = floorToLot(
    fills.reduce((s, f) => s + f.qty, 0),
    lotSize,
  );
  return { fills, filled };
}

function summarize(
  fills: Fill[],
  filledQty: number,
  requestedQty: number,
  liquidity: Liquidity,
  lotSize: string,
): Omit<MatchOk, 'ok' | 'consumed'> {
  const notional = roundMoney(fills.reduce((s, f) => s + f.price * f.qty, 0));
  return {
    fills,
    filledQty,
    avgPrice: filledQty > 0 ? notional / filledQty : 0,
    notional,
    fee: paperFee(notional, liquidity),
    liquidity,
    remainingQty: floorToLot(requestedQty - filledQty, lotSize),
  };
}

function validateQty(qty: number, lot: LotRules): MatchRejected | null {
  if (!(qty > 0) || !isOnLot(qty, lot.lotSize)) {
    return { ok: false, reason: 'invalid_qty' };
  }
  if (qty < Number(lot.minTradeSize) - 1e-12) {
    return { ok: false, reason: 'below_min_size' };
  }
  return null;
}

function nextConsumed(
  prior: readonly ConsumedLevel[],
  fills: readonly Fill[],
  book: 'bids' | 'asks',
  now: number,
): ConsumedLevel[] {
  return [
    ...prior,
    ...fills.map((f) => ({ book, price: f.price, size: f.qty, ts: now })),
  ];
}

export interface MarketOrderInput {
  side: OrderSide;
  qty: number;
  book: OrderBook;
  instrument: LotRules;
  consumed: readonly ConsumedLevel[];
  now: number;
  maxNotional?: number;
  windowMs?: number;
}

export function matchMarketOrder(input: MarketOrderInput): MatchResult {
  const bad = validateQty(input.qty, input.instrument);
  if (bad) return bad;
  const book = takenBook(input.side);
  const consumed = pruneConsumed(input.consumed, input.now, input.windowMs);
  const levels = effectiveLevels(
    parseLevels(input.book[book], book),
    consumed,
    book,
  );
  if (levels.length === 0) return { ok: false, reason: 'empty_book' };
  const { fills, filled } = walk(
    levels,
    input.qty,
    input.instrument.lotSize,
    input.side,
  );
  if (filled + 1e-12 < input.qty) {
    return { ok: false, reason: 'insufficient_depth' };
  }
  const summary = summarize(
    fills,
    filled,
    input.qty,
    'taker',
    input.instrument.lotSize,
  );
  if (summary.notional > (input.maxNotional ?? PAPER_MAX_ORDER_NOTIONAL)) {
    return { ok: false, reason: 'notional_cap' };
  }
  return {
    ok: true,
    ...summary,
    consumed: nextConsumed(consumed, fills, book, input.now),
  };
}

export type LimitTimeInForce = 'gtc' | 'ioc' | 'fok' | 'postOnly';

export interface LimitOrderInput extends Omit<MarketOrderInput, 'side'> {
  side: OrderSide;
  price: number;
  timeInForce?: LimitTimeInForce;
}

export function matchLimitOnPlace(input: LimitOrderInput): MatchResult {
  const bad = validateQty(input.qty, input.instrument);
  if (bad) return bad;
  const tif = input.timeInForce ?? 'gtc';
  const book = takenBook(input.side);
  const consumed = pruneConsumed(input.consumed, input.now, input.windowMs);
  const levels = effectiveLevels(
    parseLevels(input.book[book], book),
    consumed,
    book,
  );
  const best = levels[0];
  const marketable =
    best !== undefined &&
    (input.side === 'buy'
      ? best.price <= input.price
      : best.price >= input.price);

  if (marketable && tif === 'postOnly') {
    return { ok: false, reason: 'post_only_would_take' };
  }
  if (!marketable) {
    if (tif === 'fok') return { ok: false, reason: 'fok_unfilled' };
    return {
      ok: true,
      ...summarize([], 0, input.qty, 'taker', input.instrument.lotSize),
      consumed,
    };
  }
  const { fills, filled } = walk(
    levels,
    input.qty,
    input.instrument.lotSize,
    input.side,
    input.price,
  );
  if (tif === 'fok' && filled + 1e-12 < input.qty) {
    return { ok: false, reason: 'fok_unfilled' };
  }
  const summary = summarize(
    fills,
    filled,
    input.qty,
    'taker',
    input.instrument.lotSize,
  );
  if (summary.notional > (input.maxNotional ?? PAPER_MAX_ORDER_NOTIONAL)) {
    return { ok: false, reason: 'notional_cap' };
  }
  return {
    ok: true,
    ...summary,
    consumed: nextConsumed(consumed, fills, book, input.now),
  };
}

export function restingLimitCrossed(params: {
  side: OrderSide;
  price: number;
  bestBid: number | undefined;
  bestAsk: number | undefined;
}): boolean {
  const { side, price, bestBid, bestAsk } = params;
  if (side === 'buy')
    return bestAsk !== undefined && bestAsk > 0 && bestAsk < price;
  return bestBid !== undefined && bestBid > 0 && bestBid > price;
}

export function fillRestingLimit(params: { qty: number; price: number }): {
  fills: Fill[];
  filledQty: number;
  avgPrice: number;
  notional: number;
  fee: number;
  liquidity: Liquidity;
} {
  const notional = roundMoney(params.qty * params.price);
  return {
    fills: [{ price: params.price, qty: params.qty }],
    filledQty: params.qty,
    avgPrice: params.price,
    notional,
    fee: paperFee(notional, 'maker'),
    liquidity: 'maker',
  };
}

export function applyReduceOnly(params: {
  side: OrderSide;
  qty: number;
  position: { side: PositionSide; qty: number } | null;
  lotSize: string;
}): { ok: true; qty: number } | MatchRejected {
  const { side, qty, position } = params;
  const reduces =
    position !== null &&
    position.qty > 0 &&
    ((side === 'sell' && position.side === 'long') ||
      (side === 'buy' && position.side === 'short'));
  if (!reduces) return { ok: false, reason: 'reduce_only_no_position' };
  return {
    ok: true,
    qty: floorToLot(Math.min(qty, position.qty), params.lotSize),
  };
}

export function bestPrices(book: OrderBook): {
  bestBid: number | undefined;
  bestAsk: number | undefined;
} {
  return {
    bestBid: parseLevels(book.bids, 'bids')[0]?.price,
    bestAsk: parseLevels(book.asks, 'asks')[0]?.price,
  };
}
