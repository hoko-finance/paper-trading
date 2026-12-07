import {
  type InstrumentRef,
  isPremiumAxisSource,
  limitPriceFromOffsetPct,
  type OptionUnderlying,
  optionPerpRefSymbol,
} from '@hoko/schemas';
import { decStr } from '../../lib/util';
import {
  BOOK_UNAVAILABLE,
  bookTopOutsideBand,
  clampToPriceBand,
  sweepPrice,
  usableOffsetPct,
} from '../close-pricing';
import type { ConditionalRow, ExecOutcome } from '../executor';
import type {
  BreakevenPorts,
  CloseCtx,
  ClosePosition,
  CloseSides,
  FeedPorts,
  Halt,
  MarketProfile,
  PricedCloseCtx,
  QtyGrid,
} from '../market-profile';

type Trigger = Parameters<MarketProfile['currentPrice']>[2];
type Env = Parameters<MarketProfile['currentPrice']>[3];

function optionResolveSides(): CloseSides {
  return { positionSide: 'long', closeSide: 'sell' };
}

function optionPickPosition(
  positions: ClosePosition[],
  row: ConditionalRow,
): ClosePosition | undefined {
  return positions.find(
    (p) =>
      p.ref.symbol === row.symbol &&
      p.side === 'long' &&
      Number(p.quantity) > 0,
  );
}

async function optionClearConflicts(ctx: CloseCtx): Promise<void> {
  const { ops, client, ref, args } = ctx;
  const { row, account } = args;
  if (args.reason === 'sl' || args.reason === 'timed_close') {
    await ops.cancelSellConflicts(client, ref, row, account, ctx.held);
  }
}

async function optionReservedQty(ctx: CloseCtx): Promise<number> {
  const { ops, client, ref, args } = ctx;
  const { row, account } = args;
  const foreign = await ops.scanForeignSellReserved(client, ref, account.id);
  return (
    (await ops.reservedCloseQty(account.id, row.symbol, 'option')) + foreign
  );
}

async function optionGridOf(ctx: PricedCloseCtx): Promise<QtyGrid | Halt> {
  const { ops, ref, args, marketEnv } = ctx;
  const grid = await ops.closeQtyGrid(
    ref,
    marketEnv,
    args.row.expiresAt?.getTime(),
  );
  if (!grid) {
    return { halt: { ok: true, placed: false, reason: 'meta_unavailable' } };
  }
  return grid;
}

async function optionPriceAndPlace(
  ctx: PricedCloseCtx,
  qty: number,
): Promise<ExecOutcome> {
  const { ops, client, ref, args, pos, marketEnv } = ctx;
  const { row } = args;
  let px: string;
  let tif: 'gtc' | 'ioc';
  let bandClamped = false;
  if (args.execution.type === 'limit') {
    let base = args.premiumBasePx;
    if (!base) {
      const top = await ops.bookTop(ref, marketEnv, 'bids');
      if (top === BOOK_UNAVAILABLE)
        return { ok: false, retriable: true, error: BOOK_UNAVAILABLE };
      if (!top) return { ok: false, retriable: true, error: 'no_liquidity' };
      base = top;
    }
    const price = usableOffsetPct(args.execution.limitOffsetPct, row)
      ? limitPriceFromOffsetPct({
          triggerPrice: Number(base),
          offsetPct: Number(args.execution.limitOffsetPct ?? 0),
          closeSide: 'sell',
        })
      : Number(base);
    if (!(price > 0)) {
      return { ok: false, retriable: false, error: 'invalid_limit_price' };
    }
    px = decStr(price);
    tif = 'gtc';
  } else {
    const book = await ops.book(ref, marketEnv);
    if (book === BOOK_UNAVAILABLE) {
      return { ok: false, retriable: true, error: BOOK_UNAVAILABLE };
    }
    if (!book.bids.length) {
      return { ok: false, retriable: true, error: 'no_liquidity' };
    }
    const band = await ops.priceBand(ref, marketEnv);
    const top = book.bids[0]?.[0] ?? '';
    if (bookTopOutsideBand(top, 'sell', band)) {
      console.log(
        `[audit] conditional close blocked by price band id=${row.id} symbol=${row.symbol} top=${top} minSell=${band?.minSell ?? '-'}`,
      );
      return { ok: true, placed: false, reason: 'price_band_blocked' };
    }
    const raw = sweepPrice(book.bids, qty, 'sell');
    px = clampToPriceBand(raw, 'sell', band);
    bandClamped = px !== raw;
    tif = 'ioc';
  }

  return ops.placeSell(
    client,
    args,
    ref,
    qty,
    px,
    tif,
    pos.marginMode,
    tif === 'gtc' || bandClamped ? 'up' : undefined,
  );
}

export function premiumPrice(t: {
  last: string;
  markPrice?: string;
}): number | undefined {
  const mark = Number(t.markPrice ?? 0);
  if (mark > 0) return mark;
  const last = Number(t.last);
  return last > 0 ? last : undefined;
}

export function premiumLastPrice(t: {
  last?: string;
  markPrice?: string;
  lastTradePrice?: string;
}): number | undefined {
  const px = Number(t.lastTradePrice ?? 0);
  return px > 0 ? px : undefined;
}

function underlyingOf(symbol: string): OptionUnderlying {
  const head = symbol.split('-')[0] ?? '';
  return (head.split('_')[0] ?? 'BTC') as OptionUnderlying;
}

function perpRefOf(row: ConditionalRow): InstrumentRef {
  const underlying = underlyingOf(row.symbol);
  return {
    exchange: row.exchange,
    marketType: 'perp',
    symbol: optionPerpRefSymbol(row.exchange, underlying),
  };
}

function optionSubscribeFeeds(
  feeds: FeedPorts,
  row: ConditionalRow,
  trigger: Trigger,
  marketEnv: Env,
  onTick: () => void,
): Array<() => void> {
  const unsubs: Array<() => void> = [];
  switch (trigger.source) {
    case 'premium':
    case 'premium_last': {
      const ref: InstrumentRef = {
        exchange: row.exchange,
        marketType: 'option',
        symbol: row.symbol,
      };
      unsubs.push(feeds.bus.subscribeTicker(marketEnv, ref, onTick));
      break;
    }
    case 'underlying':
    case 'spot': {
      unsubs.push(
        feeds.bus.subscribeIndex(
          row.exchange,
          marketEnv,
          underlyingOf(row.symbol),
          onTick,
        ),
      );
      break;
    }
    case 'perp': {
      unsubs.push(feeds.bus.subscribeTicker(marketEnv, perpRefOf(row), onTick));
      break;
    }
  }
  return unsubs;
}

function optionCurrentPrice(
  feeds: FeedPorts,
  row: ConditionalRow,
  trigger: Trigger,
  marketEnv: Env,
): number | undefined {
  switch (trigger.source) {
    case 'premium': {
      const ticker = feeds.bus.lastTicker(marketEnv, {
        exchange: row.exchange,
        marketType: 'option',
        symbol: row.symbol,
      });
      if (!ticker) return undefined;
      return premiumPrice(ticker);
    }
    case 'premium_last': {
      const ticker = feeds.bus.lastTicker(marketEnv, {
        exchange: row.exchange,
        marketType: 'option',
        symbol: row.symbol,
      });
      if (!ticker) return undefined;
      return premiumLastPrice(ticker);
    }
    case 'underlying':
    case 'spot': {
      const idx = feeds.bus.lastIndex(
        row.exchange,
        marketEnv,
        underlyingOf(row.symbol),
      );
      const price = idx ? Number(idx.price) : 0;
      return price > 0 ? price : undefined;
    }
    case 'perp': {
      const ticker = feeds.bus.lastTicker(marketEnv, perpRefOf(row));
      if (!ticker) return undefined;
      const price =
        trigger.basis === 'mark'
          ? feeds.markOrLast(row.symbol, ticker)
          : Number(ticker.last);
      return price > 0 ? price : undefined;
    }
  }
  return undefined;
}

async function optionBreakevenInputs(
  ports: BreakevenPorts,
  row: ConditionalRow,
): Promise<{ feePct: number; crossCheckPrice: number | undefined }> {
  const feePct = await ports.optionBreakevenFee(row);
  const crossCheckPrice = await ports.optionBreakevenMarkPrice(row);
  return { feePct, crossCheckPrice };
}

export const optionProfile: MarketProfile = {
  marketType: 'option',
  closeLogTag: '',
  resolveSides: optionResolveSides,
  pickPosition: optionPickPosition,
  clearConflicts: optionClearConflicts,
  reservedQty: optionReservedQty,
  qtyGrid: optionGridOf,
  priceAndPlace: optionPriceAndPlace,
  noPositionExhausted: 'keep_monitoring',
  freezesBaseOnTerminalSource: false,
  reanchorAlignsToContractTick: false,
  positionLotSide: () => 'long',
  limitBaseFollowsTrigger: (source) => isPremiumAxisSource(source),
  subscribeFeeds: optionSubscribeFeeds,
  currentPrice: optionCurrentPrice,
  isCloseChildOrder: (o) => o.side === 'sell',
  breakevenInputs: optionBreakevenInputs,
  breakevenClampsToEntry: true,
};
