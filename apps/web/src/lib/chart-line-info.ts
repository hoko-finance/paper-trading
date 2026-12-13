import type {
  ActivityOrder,
  PerpPanelPosition,
  PerpPlanOrder,
} from '@hoko/schemas';
import { t } from '@/i18n';
import {
  estimateTpslPnl,
  type PriceLevel,
  positionIdentity,
  type TpslPnlEstimate,
} from '@/lib/chart-overlays';
import type { LadderPreview } from '@/lib/ladder-preview';
import { orderLeverageBadge } from '@/lib/perp-format';
import { type PlanTpslLeg, planTpslDrawnLegs } from '@/lib/vela/plan-lines';

export function distanceFrom(
  price: number,
  ref: number | undefined,
): number | undefined {
  if (!(price > 0) || ref === undefined || !(ref > 0)) return undefined;
  return (price - ref) / ref;
}

function num(v: string | number | undefined): number | undefined {
  const n = Number(v);
  return v !== undefined && v !== '' && Number.isFinite(n) && n > 0
    ? n
    : undefined;
}

export interface LadderInfo {
  rung?: number;
  next?: LadderPreview;
}

export interface PositionInfo {
  liq?: { price: number; distance?: number; cross: boolean };
  marginMode?: 'cross' | 'isolated';
  leverage?: number;
  marginUsed?: number;
  quantity: string;
  contracts?: string;
  notional?: number;
  entry: number;
  mark?: number;
  markVsEntry?: number;
  breakEven?: number;
  protection: {
    tp: number;
    sl: number;
    breakevenOn: boolean;
    ladder?: LadderInfo;
  };
  heldMs?: number;
}

export function positionInfo(
  p: PerpPanelPosition,
  protection: readonly Pick<PriceLevel, 'kind' | 'who'>[],
  breakevenOn: boolean,
  now: number,
  ladder?: LadderInfo,
): PositionInfo {
  const who = positionIdentity(p);
  const mine = protection.filter((l) => l.who === who);
  const mark = num(p.markPrice);
  const entry = Number(p.entryPrice);
  const liq = num(p.liquidationPrice);
  const qty = num(p.quantity);
  const dist = liq === undefined ? undefined : distanceFrom(liq, mark);
  const notional =
    num(p.notionalUsd) ??
    (qty !== undefined && mark !== undefined ? qty * mark : undefined);
  const be = num(p.breakEvenPrice);
  const used = num(p.marginUsed);
  const markVsEntry =
    mark === undefined ? undefined : distanceFrom(mark, entry);
  return {
    ...(liq !== undefined
      ? {
          liq: {
            price: liq,
            ...(dist !== undefined ? { distance: Math.abs(dist) } : {}),
            cross: p.marginMode === 'cross',
          },
        }
      : {}),
    ...(p.marginMode ? { marginMode: p.marginMode } : {}),
    ...(p.leverage !== undefined && p.leverage > 0
      ? { leverage: p.leverage }
      : {}),
    ...(used !== undefined ? { marginUsed: used } : {}),
    quantity: p.quantity,
    ...(num(p.contracts) !== undefined ? { contracts: p.contracts } : {}),
    ...(notional !== undefined ? { notional } : {}),
    entry,
    ...(mark !== undefined ? { mark } : {}),
    ...(markVsEntry !== undefined ? { markVsEntry } : {}),
    ...(be !== undefined ? { breakEven: be } : {}),
    protection: {
      tp: mine.filter((l) => l.kind === 'tp').length,
      sl: mine.filter((l) => l.kind === 'sl').length,
      breakevenOn,
      ...(breakevenOn && ladder ? { ladder } : {}),
    },
    ...(p.openedTs !== undefined && now >= p.openedTs
      ? { heldMs: now - p.openedTs }
      : {}),
  };
}

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export function fmtHeld(ms: number): string {
  if (ms < MIN) return t('perp-chart-info-held-lt-1m');
  const d = Math.floor(ms / DAY);
  const h = Math.floor((ms % DAY) / HOUR);
  const m = Math.floor((ms % HOUR) / MIN);
  if (d > 0) return t('perp-chart-info-held-dh', { d, h });
  if (h > 0) return t('perp-chart-info-held-hm', { h, m });
  return t('perp-chart-info-held-m', { m });
}

export function orderIntent(o: Pick<ActivityOrder, 'side' | 'reduceOnly'>): {
  open: boolean;
  posSide: 'long' | 'short';
} {
  const open = !o.reduceOnly;
  const buy = o.side === 'buy';
  return { open, posSide: open === buy ? 'long' : 'short' };
}

type InfoOrder = Pick<
  ActivityOrder,
  | 'orderId'
  | 'side'
  | 'price'
  | 'quantity'
  | 'filledQuantity'
  | 'reduceOnly'
  | 'marginMode'
  | 'leverage'
  | 'timeInForce'
  | 'ttlMinutes'
  | 'createdTs'
  | 'perpTpsl'
>;

export type OrderEffect =
  | { kind: 'close'; est: TpslPnlEstimate }
  | { kind: 'open'; avg: number; quantity: number };

export interface OrderGroupInfo {
  side: 'buy' | 'sell';
  count: number;
  price: number;
  quantity: number;
  filled: number;
  notional: number;
  distance?: number;
  margin?: number;
  leverages: number[];
  effect?: OrderEffect;
}

function positionFor(
  o: Pick<ActivityOrder, 'marginMode'>,
  posSide: 'long' | 'short',
  positions: readonly PerpPanelPosition[],
): PerpPanelPosition | undefined {
  const same = positions.filter(
    (p) =>
      p.side === posSide &&
      (o.marginMode === undefined ||
        p.marginMode === undefined ||
        p.marginMode === o.marginMode),
  );
  return same.length === 1 ? same[0] : undefined;
}

export function orderGroupInfo(
  orders: readonly InfoOrder[],
  positions: readonly PerpPanelPosition[],
  ref: number | undefined,
  exchange: string,
  feeRate?: number,
): OrderGroupInfo | undefined {
  const first = orders[0];
  const price = num(first?.price);
  if (!first || price === undefined) return undefined;
  let quantity = 0;
  let filled = 0;
  let margin: number | undefined = 0;
  const leverages = new Set<number>();
  for (const o of orders) {
    const q = Number(o.quantity) || 0;
    const f = Math.min(Number(o.filledQuantity) || 0, q);
    quantity += q;
    filled += f;
    if (o.reduceOnly) continue;
    const pos = positionFor(o, orderIntent(o).posSide, positions);
    const lev = orderLeverageBadge(o, pos).leverage;
    if (lev === undefined || !(lev > 0)) margin = undefined;
    else {
      leverages.add(lev);
      if (margin !== undefined) margin += ((q - f) * price) / lev;
    }
  }
  const allRo = orders.every((o) => o.reduceOnly);
  const noneRo = orders.every((o) => !o.reduceOnly);
  const effect = groupEffect(
    orders,
    allRo ? 'close' : noneRo ? 'open' : undefined,
    quantity - filled,
    price,
    positions,
    exchange,
    feeRate,
  );
  const distance = distanceFrom(price, ref);
  return {
    side: first.side,
    count: orders.length,
    price,
    quantity,
    filled,
    notional: price * quantity,
    ...(distance !== undefined ? { distance } : {}),
    ...(margin !== undefined && !allRo ? { margin } : {}),
    leverages: [...leverages].sort((a, b) => a - b),
    ...(effect ? { effect } : {}),
  };
}

function groupEffect(
  orders: readonly InfoOrder[],
  kind: 'open' | 'close' | undefined,
  remaining: number,
  price: number,
  positions: readonly PerpPanelPosition[],
  exchange: string,
  feeRate: number | undefined,
): OrderEffect | undefined {
  const first = orders[0];
  if (!first || kind === undefined || !(remaining > 0)) return undefined;
  const { posSide } = orderIntent(first);
  const targets = new Set(
    orders.map((o) => positionFor(o, posSide, positions)),
  );
  const pos = targets.size === 1 ? [...targets][0] : undefined;
  if (kind === 'close') {
    if (!pos) return undefined;
    const est = estimateTpslPnl({
      side: pos.side,
      entryPrice: Number(pos.entryPrice),
      triggerPrice: price,
      quantity: remaining,
      positionQuantity: Number(pos.quantity),
      marginUsed: num(pos.marginUsed),
      feeRate,
      exchange,
    });
    return est ? { kind: 'close', est } : undefined;
  }
  if (pos) {
    const q = Number(pos.quantity);
    const entry = Number(pos.entryPrice);
    if (!(q > 0) || !(entry > 0)) return undefined;
    const total = q + remaining;
    return {
      kind: 'open',
      avg: (q * entry + remaining * price) / total,
      quantity: total,
    };
  }
  if (positions.some((p) => p.side === posSide)) return undefined;
  const opposite = posSide === 'long' ? 'short' : 'long';
  if (positions.some((p) => p.side === opposite)) return undefined;
  return { kind: 'open', avg: price, quantity: remaining };
}

export function firstToExpire<
  T extends Pick<ActivityOrder, 'ttlMinutes' | 'createdTs'>,
>(orders: readonly T[]): (T & { ttlMinutes: number }) | undefined {
  let best: (T & { ttlMinutes: number }) | undefined;
  for (const o of orders) {
    if (!o.ttlMinutes) continue;
    const at = o.createdTs + o.ttlMinutes * MIN;
    if (!best || at < best.createdTs + best.ttlMinutes * MIN) {
      best = o as T & { ttlMinutes: number };
    }
  }
  return best;
}

type InfoPlan = Pick<
  PerpPlanOrder,
  | 'side'
  | 'quantity'
  | 'triggerPrice'
  | 'triggerSource'
  | 'execution'
  | 'price'
  | 'reduceOnly'
  | 'marginMode'
  | 'leverage'
  | 'paused'
  | 'tpTriggerPrice'
  | 'slTriggerPrice'
  | 'tpsl'
  | 'tpslMissing'
>;

export interface PlanOrderInfo {
  intent?: { open: boolean; posSide: 'long' | 'short' };
  trigger: number;
  source: PerpPlanOrder['triggerSource'];
  execution: PerpPlanOrder['execution'];
  limit?: number;
  paused: boolean;
  quantity: number;
  fillPrice: number;
  notional: number;
  distance?: number;
  marginMode?: PerpPlanOrder['marginMode'];
  leverage?: number;
  margin?: number;
  legs: PlanTpslLeg[];
  carrier: 'native' | 'platform';
  missing: readonly ('takeProfit' | 'stopLoss')[];
  effect?: OrderEffect;
}

export function planOrderInfo(
  p: InfoPlan,
  positions: readonly PerpPanelPosition[],
  ref: number | undefined,
  exchange: string,
  feeRate?: number,
): PlanOrderInfo | undefined {
  const trigger = num(p.triggerPrice);
  const quantity = num(p.quantity);
  if (trigger === undefined || quantity === undefined) return undefined;
  const limit = p.execution === 'limit' ? num(p.price) : undefined;
  const fillPrice = limit ?? trigger;
  const notional = fillPrice * quantity;
  const reduceOnly = p.reduceOnly === true;
  const intent =
    p.side === undefined
      ? undefined
      : orderIntent({ side: p.side, reduceOnly });
  const leverage =
    p.leverage !== undefined && p.leverage > 0 ? p.leverage : undefined;
  const effect =
    p.side === undefined
      ? undefined
      : groupEffect(
          [
            {
              side: p.side,
              reduceOnly,
              ...(p.marginMode ? { marginMode: p.marginMode } : {}),
            } as InfoOrder,
          ],
          reduceOnly ? 'close' : 'open',
          quantity,
          fillPrice,
          positions,
          exchange,
          feeRate,
        );
  const distance = distanceFrom(trigger, ref);
  return {
    ...(intent ? { intent } : {}),
    trigger,
    source: p.triggerSource,
    execution: p.execution,
    ...(limit !== undefined ? { limit } : {}),
    paused: p.paused === true,
    quantity,
    fillPrice,
    notional,
    ...(distance !== undefined ? { distance } : {}),
    ...(p.marginMode ? { marginMode: p.marginMode } : {}),
    ...(leverage !== undefined ? { leverage } : {}),
    ...(leverage !== undefined && !reduceOnly
      ? { margin: notional / leverage }
      : {}),
    legs: planTpslDrawnLegs(p),
    carrier: p.tpsl?.carrier === 'platform' ? 'platform' : 'native',
    missing: p.tpslMissing ?? [],
    ...(effect ? { effect } : {}),
  };
}
