import type { Tx } from '@hoko/db';
import {
  bestPrices,
  floorToLot,
  type MatchOk,
  optionOrderReserve,
  optionSettlement,
  type PaperCoinCurrency,
  paperOptionFee,
  restingLimitCrossed,
} from '@hoko/paper-exchange';
import {
  type InstrumentMeta,
  type OrderBook,
  parseOptionExpiryTs,
} from '@hoko/schemas';
import { paperOptionCurrencyOf } from './mapping';
import {
  type PaperWallet,
  readBalance,
  readOpenOrders,
  readOpenPositionOf,
  readOrder,
  recordOptionFill,
  recordOptionSettlement,
  type StoredOptionSettlement,
  type StoredPaperOrder,
  saveLiquidity,
  setOrderStatus,
} from './store';
import { bookMid, type PaperEvent, paperFillId, remainingQty } from './venue';

export function optionReserved(
  orders: readonly StoredPaperOrder[],
  currency: PaperCoinCurrency,
  opts: { excludeOrderId?: string } = {},
): number {
  let sum = 0;
  for (const o of orders) {
    if (o.marketType !== 'option' || o.side !== 'buy') continue;
    if (o.id === opts.excludeOrderId || o.price === null) continue;
    if (paperOptionCurrencyOf(o.symbol) !== currency) continue;
    sum += optionOrderReserve(remainingQty(o), o.price);
  }
  return sum;
}

export function restingSellQty(
  orders: readonly StoredPaperOrder[],
  symbol: string,
  opts: { excludeOrderId?: string } = {},
): number {
  let sum = 0;
  for (const o of orders) {
    if (o.marketType !== 'option' || o.side !== 'sell') continue;
    if (o.symbol !== symbol || o.id === opts.excludeOrderId) continue;
    sum += remainingQty(o);
  }
  return sum;
}

export interface OptionCoinAccount {
  cash: number;
  reserved: number;
  available: number;
  openOrders: StoredPaperOrder[];
}

export async function loadOptionAccount(
  tx: Tx,
  wallet: PaperWallet,
  currency: PaperCoinCurrency,
  opts: { excludeOrderId?: string } = {},
): Promise<OptionCoinAccount> {
  const [cash, openOrders] = await Promise.all([
    readBalance(tx, wallet.id, wallet.epoch, currency),
    readOpenOrders(tx, wallet, { marketType: 'option' }),
  ]);
  const reserved = optionReserved(openOrders, currency, opts);
  return {
    cash,
    reserved,
    available: Math.max(0, cash - reserved),
    openOrders,
  };
}

export async function bookOptionTakerFills(
  tx: Tx,
  wallet: PaperWallet,
  order: StoredPaperOrder,
  match: MatchOk,
  ctx: { refMid: number | null; now: number; currency: PaperCoinCurrency },
): Promise<{ order: StoredPaperOrder; events: PaperEvent[] }> {
  const events: PaperEvent[] = [];
  let current = order;
  for (const [i, f] of match.fills.entries()) {
    const r = await recordOptionFill(tx, wallet, {
      id: paperFillId(order, i),
      orderId: order.id,
      price: f.price,
      qty: f.qty,
      fee: paperOptionFee({ qty: f.qty, price: f.price, liquidity: 'taker' }),
      liquidity: 'taker',
      refMid: ctx.refMid,
      ts: ctx.now,
      currency: ctx.currency,
    });
    if (!r.applied) continue;
    current = r.order;
    events.push({ type: 'fill', fillId: r.fill.id });
    events.push({
      type: 'position',
      symbol: order.symbol,
      marketType: 'option',
      qty: r.position?.position.qty ?? 0,
      ts: ctx.now,
    });
  }
  if (match.fills.length > 0) {
    await saveLiquidity(
      tx,
      order.source,
      order.symbol,
      match.consumed,
      ctx.now,
    );
    events.push({ type: 'balance' });
  }
  events.push({ type: 'order', orderId: order.id });
  return { order: current, events };
}

const LIVE = new Set(['pending', 'open', 'partiallyFilled']);

export async function fillRestingOptionOrder(
  tx: Tx,
  wallet: PaperWallet,
  orderId: string,
  ctx: {
    book: OrderBook;
    instrument: Pick<InstrumentMeta, 'lotSize' | 'settle'>;
    currency: PaperCoinCurrency;
    now: number;
  },
): Promise<{ order: StoredPaperOrder; events: PaperEvent[] } | null> {
  const order = await readOrder(tx, wallet.id, orderId);
  if (
    order?.marketType !== 'option' ||
    !LIVE.has(order.status) ||
    order.orderType !== 'limit' ||
    order.price === null
  ) {
    return null;
  }
  const { bestBid, bestAsk } = bestPrices(ctx.book);
  if (
    !restingLimitCrossed({
      side: order.side,
      price: order.price,
      bestBid,
      bestAsk,
    })
  ) {
    return null;
  }
  let qty = remainingQty(order);
  if (order.side === 'sell') {
    const position = await readOpenPositionOf(
      tx,
      wallet.id,
      order.source,
      order.symbol,
    );
    const open = await readOpenOrders(tx, wallet, { marketType: 'option' });
    const room = floorToLot(
      Math.max(
        0,
        (position?.position.qty ?? 0) -
          restingSellQty(open, order.symbol, { excludeOrderId: order.id }),
      ),
      ctx.instrument.lotSize,
    );
    if (!(room > 0)) {
      const canceled =
        (await setOrderStatus(tx, wallet, order.id, 'canceled', {
          reason: 'reduce_only_no_position',
        })) ?? order;
      return {
        order: canceled,
        events: [{ type: 'order', orderId: order.id }],
      };
    }
    qty = Math.min(qty, room);
  }
  if (!(qty > 0)) return null;
  const r = await recordOptionFill(tx, wallet, {
    id: paperFillId(order, 0),
    orderId: order.id,
    price: order.price,
    qty,
    fee: paperOptionFee({ qty, price: order.price, liquidity: 'maker' }),
    liquidity: 'maker',
    refMid: bookMid(ctx.book),
    ts: ctx.now,
    currency: ctx.currency,
  });
  if (!r.applied) return null;
  let final = r.order;
  if (final.status === 'partiallyFilled' && order.side === 'sell') {
    final =
      (await setOrderStatus(tx, wallet, order.id, 'canceled', {
        reason: 'reduce_only_clipped',
      })) ?? final;
  }
  return {
    order: final,
    events: [
      { type: 'fill', fillId: r.fill.id },
      {
        type: 'position',
        symbol: order.symbol,
        marketType: 'option',
        qty: r.position?.position.qty ?? 0,
        ts: ctx.now,
      },
      { type: 'balance' },
      { type: 'order', orderId: order.id },
    ],
  };
}

export function parsePaperOptionSymbol(symbol: string): {
  strike: number;
  type: 'call' | 'put';
  expiryTs: number;
} | null {
  const parts = symbol.split('-');
  const expiryTs = parseOptionExpiryTs(symbol);
  const strike = Number((parts[2] ?? '').replace('d', '.'));
  const cp = parts[3];
  if (expiryTs === undefined || !(strike > 0) || (cp !== 'C' && cp !== 'P')) {
    return null;
  }
  return { strike, type: cp === 'C' ? 'call' : 'put', expiryTs };
}

export async function settleExpiredOption(
  tx: Tx,
  wallet: PaperWallet,
  positionId: string,
  ctx: {
    source: StoredPaperOrder['source'];
    symbol: string;
    deliveryPrice: number;
    now: number;
  },
): Promise<{
  settlement: StoredOptionSettlement | null;
  events: PaperEvent[];
}> {
  const spec = parsePaperOptionSymbol(ctx.symbol);
  const currency = paperOptionCurrencyOf(ctx.symbol);
  if (!spec || !currency) {
    throw new Error(`paper option: cannot settle ${ctx.symbol}`);
  }
  const events: PaperEvent[] = [];
  const position = await readOpenPositionOf(
    tx,
    wallet.id,
    ctx.source,
    ctx.symbol,
  );
  if (!position || position.id !== positionId) {
    return { settlement: null, events };
  }
  const value = optionSettlement({
    type: spec.type,
    strike: spec.strike,
    deliveryPrice: ctx.deliveryPrice,
    qty: position.position.qty,
  });
  const r = await recordOptionSettlement(tx, wallet, {
    positionId,
    currency,
    deliveryPrice: ctx.deliveryPrice,
    gross: value.gross,
    fee: value.fee,
    ts: ctx.now,
  });
  if (!r.applied) return { settlement: null, events };
  events.push(
    {
      type: 'position',
      symbol: ctx.symbol,
      marketType: 'option',
      qty: 0,
      ts: ctx.now,
    },
    { type: 'balance' },
  );
  events.push(
    ...(await expireOptionOrders(tx, wallet, position.source, ctx.symbol)),
  );
  return { settlement: r.settlement, events };
}

export async function expireOptionOrders(
  tx: Tx,
  wallet: PaperWallet,
  source: StoredPaperOrder['source'],
  symbol: string,
): Promise<PaperEvent[]> {
  const events: PaperEvent[] = [];
  const open = await readOpenOrders(tx, wallet, { marketType: 'option' });
  for (const o of open) {
    if (o.source !== source || o.symbol !== symbol) continue;
    const done = await setOrderStatus(tx, wallet, o.id, 'canceled', {
      reason: 'expired',
    });
    if (done) events.push({ type: 'order', orderId: o.id });
  }
  return events;
}
