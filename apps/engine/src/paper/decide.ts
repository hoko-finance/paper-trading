import {
  accountState,
  isolatedLiquidatable,
  isPaperTriggerSource,
  isTriggered,
  restingLimitCrossed,
  type TriggerDirection,
  tpslTriggerDirection,
  triggerPrice,
} from '@hoko/paper-exchange';
import {
  type PaperSource,
  paperInstrumentKey,
  type StoredPaperOrder,
  type StoredPaperPosition,
} from '@hoko/paper-venue';
import type { Ticker } from '@hoko/schemas';

export interface WalletView {
  userId: string;
  balance: number;
  orders: StoredPaperOrder[];
  positions: StoredPaperPosition[];
}

export type TickerLookup = (
  source: PaperSource,
  symbol: string,
) =>
  | Pick<Ticker, 'last' | 'lastTradePrice' | 'markPrice' | 'bid' | 'ask'>
  | undefined;

export function triggerDirectionOf(
  o: Pick<StoredPaperOrder, 'triggerDirection' | 'tpslRole' | 'side'>,
): TriggerDirection | null {
  if (o.triggerDirection) return o.triggerDirection;
  if (o.tpslRole) {
    return tpslTriggerDirection(
      o.side === 'sell' ? 'long' : 'short',
      o.tpslRole,
    );
  }
  return null;
}

export function isRestingLimit(o: StoredPaperOrder): boolean {
  return (
    (o.status === 'open' || o.status === 'partiallyFilled') &&
    o.orderType === 'limit' &&
    o.price !== null &&
    (o.kind === 'regular' || o.triggeredAt !== null)
  );
}

export function isPendingTrigger(o: StoredPaperOrder): boolean {
  return (
    o.status === 'pending' &&
    o.triggeredAt === null &&
    o.kind !== 'regular' &&
    o.triggerPrice !== null
  );
}

export interface InstrumentPlan {
  fills: string[];
  triggers: string[];
}

export function planInstrument(
  view: WalletView,
  source: PaperSource,
  symbol: string,
  ticker: ReturnType<TickerLookup>,
): InstrumentPlan {
  const plan: InstrumentPlan = { fills: [], triggers: [] };
  if (!ticker) return plan;
  const byId = new Map(view.orders.map((o) => [o.id, o]));
  const bestBid = positive(ticker.bid);
  const bestAsk = positive(ticker.ask);
  for (const o of view.orders) {
    if (o.source !== source || o.symbol !== symbol) continue;
    if (isRestingLimit(o)) {
      if (
        restingLimitCrossed({
          side: o.side,
          price: o.price as number,
          bestBid,
          bestAsk,
        })
      ) {
        plan.fills.push(o.id);
      }
      continue;
    }
    if (!isPendingTrigger(o)) continue;
    if (o.kind === 'attached_tpsl' && o.parentOrderId) {
      const parent = byId.get(o.parentOrderId);
      if (parent && parent.filledQuantity <= 0) continue;
    }
    const direction = triggerDirectionOf(o);
    const src = o.triggerSource;
    if (!direction || !src || !isPaperTriggerSource(src)) continue;
    if (
      isTriggered({
        direction,
        triggerAt: o.triggerPrice as number,
        price: triggerPrice(ticker, src),
      })
    ) {
      plan.triggers.push(o.id);
    }
  }
  plan.triggers.sort((a, b) => rank(byId.get(a)) - rank(byId.get(b)));
  return plan;
}

function rank(o: StoredPaperOrder | undefined): number {
  if (o?.tpslRole === 'sl') return 0;
  if (o?.tpslRole === 'tp') return 1;
  return 2;
}

function positive(v: string | undefined): number | undefined {
  const n = Number(v);
  return v !== undefined && Number.isFinite(n) && n > 0 ? n : undefined;
}

export function marksOf(
  view: Pick<WalletView, 'positions'>,
  tickerOf: TickerLookup,
): Map<string, number> {
  const marks = new Map<string, number>();
  for (const p of view.positions) {
    const t = tickerOf(p.source, p.symbol);
    const m = t ? triggerPrice(t, 'mark') : undefined;
    if (m !== undefined) marks.set(paperInstrumentKey(p.source, p.symbol), m);
  }
  return marks;
}

export function mayLiquidate(
  view: Pick<WalletView, 'positions' | 'balance'>,
  marks: ReadonlyMap<string, number>,
): boolean {
  const markOf = (p: StoredPaperPosition) =>
    marks.get(paperInstrumentKey(p.source, p.symbol));
  for (const p of view.positions) {
    if (p.position.marginMode !== 'isolated') continue;
    const m = markOf(p);
    if (m !== undefined && isolatedLiquidatable(p.position, m)) return true;
  }
  const cross = view.positions.filter((p) => p.position.marginMode === 'cross');
  if (cross.length === 0 || cross.some((p) => markOf(p) === undefined)) {
    return false;
  }
  const state = accountState({
    balance: view.balance,
    positions: view.positions.map((p) => ({
      position: p.position,
      markPrice: markOf(p) ?? p.position.entryPrice,
    })),
  });
  return state.crossLiquidatable;
}

export function instrumentsOf(
  view: Pick<WalletView, 'orders' | 'positions'>,
): { source: PaperSource; symbol: string }[] {
  const seen = new Map<string, { source: PaperSource; symbol: string }>();
  for (const x of [...view.orders, ...view.positions]) {
    seen.set(paperInstrumentKey(x.source, x.symbol), {
      source: x.source,
      symbol: x.symbol,
    });
  }
  return [...seen.values()];
}
