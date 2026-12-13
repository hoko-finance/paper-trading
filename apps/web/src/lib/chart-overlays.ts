import {
  type CandleInterval,
  type ConditionalOrderView,
  candleIntervalMs,
  type Fill,
  type Order,
  type PerpPanelPosition,
  type PerpPlanOrder,
  type Position,
  perpLegTriggerSource,
} from '@hoko/schemas';
import { t } from '@/i18n';
import { backstopArmedPrice } from '@/lib/breakeven-backstop';
import {
  type BreakevenFloor,
  breakevenFloorOf,
} from '@/lib/breakeven-floor-hint';
import {
  LADDER_NEXT_KEY_PREFIX,
  type LadderPreview,
  ladderPreviewOf,
} from '@/lib/ladder-preview';
import { fmtSignedUsd, fmtSize, pnlRatio } from '@/lib/perp-format';
import { platformLegQty } from '@/lib/perp-leg-drafts';
import { trailingFloorOf, trailingLineOf } from '@/lib/perp-trailing-line';
import { fmtPrice } from '@/lib/price-format';
import {
  riskReward,
  riskRewardText,
  weightedRiskReward,
} from '@/lib/risk-reward';
import { truncFixed, truncTo } from '@/lib/truncate';

const H = 3_600_000;
const DAY = 24 * H;
const DAILY_OPEN_OFFSET = 8 * H;

export function barOpenOf(ts: number, interval: CandleInterval): number {
  if (interval === '1D') {
    return Math.floor((ts + DAILY_OPEN_OFFSET) / DAY) * DAY - DAILY_OPEN_OFFSET;
  }
  const step = candleIntervalMs[interval];
  return Math.floor(ts / step) * step;
}

export interface FillGroup {
  ts: number;
  side: 'buy' | 'sell';
  effect?: 'open' | 'close';
  qty: number;
  avgPrice: number;
  fills: Fill[];
}

export function groupFills(
  fills: Fill[],
  interval: CandleInterval | ((ts: number) => number),
  fromTs = 0,
): FillGroup[] {
  const openOf =
    typeof interval === 'function'
      ? interval
      : (ts: number) => barOpenOf(ts, interval);
  const groups = new Map<
    string,
    {
      ts: number;
      side: 'buy' | 'sell';
      effect?: 'open' | 'close';
      qty: number;
      notional: number;
      fills: Fill[];
    }
  >();
  for (const f of fills) {
    const bucket = openOf(f.ts);
    if (bucket < fromTs) continue;
    const qty = Number(f.quantity);
    const px = Number(f.price);
    if (!(qty > 0) || !Number.isFinite(px)) continue;
    const key = `${bucket}:${f.side}:${f.effect ?? ''}`;
    const g = groups.get(key) ?? {
      ts: bucket,
      side: f.side,
      ...(f.effect ? { effect: f.effect } : {}),
      qty: 0,
      notional: 0,
      fills: [],
    };
    g.qty += qty;
    g.notional += qty * px;
    g.fills.push(f);
    groups.set(key, g);
  }
  return [...groups.values()]
    .sort(
      (a, b) =>
        a.ts - b.ts ||
        (a.side === b.side ? 0 : a.side === 'buy' ? -1 : 1) ||
        effectOrder(a.effect) - effectOrder(b.effect),
    )
    .map((g) => ({
      ts: g.ts,
      side: g.side,
      ...(g.effect ? { effect: g.effect } : {}),
      qty: g.qty,
      avgPrice: g.notional / g.qty,
      fills: g.fills.sort((a, b) => a.ts - b.ts),
    }));
}

function effectOrder(effect: FillGroup['effect']): number {
  return effect === 'close' ? 0 : effect === 'open' ? 1 : 2;
}

export function fillGroupKey(g: Pick<FillGroup, 'ts' | 'side' | 'effect'>) {
  return g.effect ? `${g.ts}:${g.side}:${g.effect}` : `${g.ts}:${g.side}`;
}

export function fillGroupLabel(g: Pick<FillGroup, 'side' | 'effect'>): string {
  const buy = g.side === 'buy';
  if (g.effect === 'open') {
    return buy ? t('perp-open-long') : t('perp-open-short');
  }
  if (g.effect === 'close') {
    return buy ? t('perp-close-short') : t('perp-close-long');
  }
  return buy ? t('order-buy-short') : t('order-sell-short');
}

export type PriceLevelKind =
  | 'entry'
  | 'liq'
  | 'breakeven'
  | 'order'
  | 'tp'
  | 'sl'
  | 'backstop'
  | 'ladderNext';

export interface PriceLevel {
  key: string;
  kind: PriceLevelKind;
  price: number;
  tone: 'up' | 'down';
  label: string;
  compactLabel?: string;
  orderId?: string;
  pnl?: number;
  quantity?: string;
  pnlRatio?: number;
  who?: string;
  est?: TpslPnlEstimate;
  estBasis?: TpslEstBasis;
  leg?: ProtectionLegRef;
  source?: 'last' | 'mark' | 'index';
  dragLock?: 'trailing' | 'paused';
  breakevenFloor?: BreakevenFloor;
  share?: number;
  rr?: number;
  ladderNext?: LadderPreview;
}

export interface ProtectionLegRef {
  carrier: 'exchange' | 'plan' | 'platform';
  id: string;
  side: 'tp' | 'sl';
}

export const DEFAULT_TAKER_FEE_RATE_BY_EXCHANGE: Readonly<
  Record<string, number>
> = { okx: 0.0005, bitget: 0.0006 };
const FALLBACK_TAKER_FEE_RATE = 0.0006;

export function takerFeeRateOf(
  exchange: string,
  feeRate?: number | undefined,
): { feeRate: number; feeDefault: boolean } {
  return feeRate === undefined
    ? {
        feeRate:
          DEFAULT_TAKER_FEE_RATE_BY_EXCHANGE[exchange] ??
          FALLBACK_TAKER_FEE_RATE,
        feeDefault: true,
      }
    : { feeRate, feeDefault: false };
}

export interface TpslPnlEstimate {
  gross: number;
  ratio?: number;
  fee: number;
  net: number;
  feeRate: number;
  feeDefault: boolean;
}

export type TpslEstBasis = Omit<
  Parameters<typeof estimateTpslPnl>[0],
  'triggerPrice'
>;

export function estimateTpslPnl(p: {
  side: 'long' | 'short';
  entryPrice: number;
  triggerPrice: number;
  quantity: number;
  positionQuantity: number;
  marginUsed?: number | undefined;
  feeRate?: number | undefined;
  exchange: string;
}): TpslPnlEstimate | undefined {
  const { entryPrice: entry, triggerPrice: px } = p;
  const qty =
    p.positionQuantity > 0
      ? Math.min(p.quantity, p.positionQuantity)
      : p.quantity;
  if (!(entry > 0) || !(px > 0) || !(qty > 0)) return undefined;
  const dir = p.side === 'long' ? 1 : -1;
  const gross = (px - entry) * qty * dir;
  const { feeRate, feeDefault } = takerFeeRateOf(p.exchange, p.feeRate);
  const fee = px * qty * feeRate;
  const margin =
    p.marginUsed !== undefined && p.positionQuantity > 0
      ? (p.marginUsed * qty) / p.positionQuantity
      : undefined;
  return {
    gross,
    ...(margin !== undefined && margin > 0 ? { ratio: gross / margin } : {}),
    fee,
    net: gross - fee,
    feeRate,
    feeDefault,
  };
}

export function legShareOf(
  legQty: number | undefined,
  positionQty: number,
): number | undefined {
  if (legQty === undefined || !(legQty > 0) || !(positionQty > 0)) {
    return undefined;
  }
  return Math.min(legQty / positionQty, 1);
}

export function fmtLegShare(share: number): string {
  return `${truncTo(share * 100, 2)}%`;
}

function pnlText(pnl: number, ratio: number | undefined): string {
  const r =
    ratio === undefined
      ? ''
      : ` (${ratio >= 0 ? '+' : '-'}${truncFixed(Math.abs(ratio * 100), 2)}%)`;
  return `${fmtSignedUsd(pnl)}${r}`;
}

export function ofTradeAccount<T extends { accountId?: string | undefined }>(
  rows: readonly T[],
  accountId: string | undefined,
): T[] {
  return accountId === undefined
    ? []
    : rows.filter((r) => r.accountId === accountId);
}

export function positionIdentity(p: {
  side: string;
  marginMode?: string | undefined;
}): string {
  return `${p.side}:${p.marginMode ?? ''}`;
}

export function priceLevelText(
  lv: PriceLevel,
  tick: string | undefined,
  base?: string,
  opts?: CompactOpts,
): string {
  if (opts?.compact) return compactLevelText(lv, tick);
  const price = fmtPrice(lv.price, tick);
  const text =
    lv.quantity !== undefined
      ? `${lv.label} ${fmtSize(lv.quantity)}${base ? ` ${base}` : ''}  ${price}`
      : `${lv.label} ${price}`;
  const shared =
    lv.share !== undefined ? `${text} · ${fmtLegShare(lv.share)}` : text;
  const body = lv.est
    ? `${shared}  ${t('perp-chart-est')} ${pnlText(lv.est.gross, lv.est.ratio)}`
    : lv.pnl === undefined
      ? shared
      : `${shared}  ${pnlText(lv.pnl, lv.pnlRatio)}`;
  return lv.rr === undefined ? body : `${body}  ${riskRewardText(lv.rr)}`;
}

export interface CompactOpts {
  compact?: boolean;
}

function compactLevelText(lv: PriceLevel, tick: string | undefined): string {
  const name = lv.compactLabel ?? lv.label;
  if (lv.kind === 'entry' && lv.pnl !== undefined) {
    return `${name} ${fmtSignedUsd(lv.pnl)}`;
  }
  const head = `${name} ${fmtPrice(lv.price, tick)}`;
  const shared =
    lv.share !== undefined ? `${head} · ${fmtLegShare(lv.share)}` : head;
  return lv.est ? `${shared} ${fmtSignedUsd(lv.est.gross)}` : shared;
}

export function fmtRatioPct(ratioPct: string | number): string {
  return String(Number(Number(ratioPct).toFixed(2)));
}

export function compactLegText(
  side: 'tp' | 'sl',
  price: number,
  tick: string | undefined,
  ratioPct?: string,
): string {
  const name = t(
    side === 'tp' ? 'perp-chart-tp-compact' : 'perp-chart-sl-compact',
  );
  const ratio =
    ratioPct && Number(ratioPct) < 100 ? ` · ${fmtRatioPct(ratioPct)}%` : '';
  return `${name} ${fmtPrice(price, tick)}${ratio}`;
}

export interface OrderGroupLabel {
  side: 'buy' | 'sell';
  price: number;
  count: number;
  quantity: string;
  reduceOnly: number;
}

export function orderGroupText(
  g: OrderGroupLabel,
  base: string,
  tick: string | undefined,
  opts?: CompactOpts,
): string {
  const side = g.side === 'buy' ? t('order-buy-short') : t('order-sell-short');
  if (opts?.compact) {
    const n = g.count > 1 ? `×${g.count}` : '';
    const ro = g.reduceOnly > 0 ? ` ${t('perp-chart-ro-tag')}` : '';
    return `${side}${n} ${fmtPrice(g.price, tick)}${ro}`;
  }
  const roText =
    g.reduceOnly === 0
      ? ''
      : g.reduceOnly === g.count
        ? ` ${t('perp-chart-ro-tag')}`
        : ` ${t('perp-chart-ro-tag')} ${g.reduceOnly}/${g.count}`;
  const count = g.count > 1 ? ` ×${g.count}` : '';
  return `${side}${count} ${fmtSize(g.quantity)} ${base}${roText}  ${fmtPrice(g.price, tick)}`;
}

export type PlanOrderLabel = Pick<
  PerpPlanOrder,
  'side' | 'quantity' | 'triggerPrice' | 'execution' | 'price' | 'paused'
>;

export function planOrderText(
  p: PlanOrderLabel,
  base: string,
  tick: string | undefined,
  opts?: CompactOpts,
): string {
  if (opts?.compact) {
    const who =
      p.side === 'buy' || p.side === 'sell'
        ? t('perp-chart-plan-side-compact', {
            v0: t(p.side === 'buy' ? 'order-buy-short' : 'order-sell-short'),
          })
        : t('perp-chart-plan');
    const paused = p.paused ? ` ${t('perp-chart-paused-compact')}` : '';
    return `${who} ${fmtPrice(p.triggerPrice, tick)}${paused}`;
  }
  const side =
    p.side === 'buy'
      ? ` ${t('order-buy-short')}`
      : p.side === 'sell'
        ? ` ${t('order-sell-short')}`
        : '';
  const exec =
    p.execution === 'limit' && p.price
      ? `${t('order-limit')} ${fmtPrice(p.price, tick)}`
      : t('order-market');
  const paused = p.paused ? ` · ${t('misc-paused')}` : '';
  return `${t('perp-chart-plan')}${side} ${fmtSize(p.quantity)} ${base}  ${fmtPrice(p.triggerPrice, tick)} → ${exec}${paused}`;
}

export const BREAKEVEN_KEY_PREFIX = 'breakeven:';

export function priceLevels(
  positions: readonly Position[],
  openOrders: Order[],
): PriceLevel[] {
  const out: PriceLevel[] = [];
  const whoOf = positionWho(positions);
  for (const position of positions) {
    const tone = position.side === 'long' ? 'up' : 'down';
    const { who, suffix, side } = whoOf(position);
    const entry = Number(position.entryPrice);
    if (Number.isFinite(entry) && entry > 0) {
      const pnl = Number(position.unrealizedPnlUsd ?? position.unrealizedPnl);
      const ratio = pnlRatio(position);
      out.push({
        key: `entry:${entry}:${who}`,
        kind: 'entry',
        price: entry,
        tone,
        label: `${t('perp-entry')}${suffix}`,
        compactLabel: side,
        ...(Number.isFinite(pnl) ? { pnl } : {}),
        ...(position.quantity ? { quantity: position.quantity } : {}),
        ...(ratio !== undefined ? { pnlRatio: ratio } : {}),
        who,
      });
    }
    const liq = Number(position.liquidationPrice);
    if (position.liquidationPrice && Number.isFinite(liq) && liq > 0) {
      out.push({
        key: `liq:${liq}:${who}`,
        kind: 'liq',
        price: liq,
        tone: 'down',
        label: `${t('perp-chart-est-liq')}${suffix}`,
        compactLabel: `${t('perp-chart-liq-compact')}${suffix}`,
      });
    }
    const be = Number(position.breakEvenPrice);
    if (position.breakEvenPrice && Number.isFinite(be) && be > 0) {
      out.push({
        key: `${BREAKEVEN_KEY_PREFIX}${be}:${who}`,
        kind: 'breakeven',
        price: be,
        tone,
        label: `${t('perp-chart-break-even')}${suffix}`,
        compactLabel: `${t('perp-chart-break-even-compact')}${suffix}`,
        who,
      });
    }
  }
  for (const o of openOrders) {
    const px = Number(o.price);
    if (o.price === undefined || !Number.isFinite(px) || px <= 0) continue;
    const label = t('perp-v0-v1', {
      v0: o.side === 'buy' ? t('order-buy-short') : t('order-sell-short'),
      v1: fmtSize(o.quantity),
    });
    out.push({
      key: `order:${o.orderId}:${px}:${o.quantity}`,
      kind: 'order',
      price: px,
      tone: o.side === 'buy' ? 'up' : 'down',
      label,
      orderId: o.orderId,
    });
  }
  return out;
}

function positionWho(
  positions: readonly Position[],
): (p: Position) => { who: string; suffix: string; side: string } {
  const sideCount = new Map<string, number>();
  for (const p of positions) {
    sideCount.set(p.side, (sideCount.get(p.side) ?? 0) + 1);
  }
  return (position) => {
    const side = `${t(position.side === 'long' ? 'positions-long' : 'positions-short')}${
      (sideCount.get(position.side) ?? 0) > 1 && position.marginMode
        ? `·${t(position.marginMode === 'cross' ? 'positions-cross' : 'positions-isolated')}`
        : ''
    }`;
    return {
      who: positionIdentity(position),
      suffix: positions.length < 2 ? '' : ` ${side}`,
      side,
    };
  };
}

export interface ProtectionDetails {
  exchangeSide?: readonly PerpPlanOrder[] | undefined;
  platformSide?: readonly ConditionalOrderView[] | undefined;
  feeRate?: number | undefined;
  tick?: string | undefined;
}

interface ProtectionLine {
  id: string;
  ref: string;
  leg: 'tp' | 'sl';
  price: number;
  carrier: 'exchange' | 'plan' | 'platform';
  source?: 'last' | 'mark' | 'index';
  amount?: string;
  qty?: number;
  trailing?: 'line' | 'activation';
  paused?: boolean;
  breakevenFloor?: BreakevenFloor;
}

export function protectionLevels(
  positions: readonly PerpPanelPosition[],
  details: ProtectionDetails = {},
): PriceLevel[] {
  const out: PriceLevel[] = [];
  const whoOf = positionWho(positions);
  for (const position of positions) {
    const { who, suffix } = whoOf(position);
    const long = position.side === 'long';
    const positionQty = Number(position.quantity);
    const lines: ProtectionLine[] = [];
    const push = (l: ProtectionLine) => {
      if (Number.isFinite(l.price) && l.price > 0) lines.push(l);
    };
    for (const l of position.tpsl ?? []) {
      push({
        id: `x:${l.orderId}:${l.leg}`,
        ref: l.orderId,
        leg: l.leg === 'takeProfit' ? 'tp' : 'sl',
        price: Number(l.triggerPrice),
        carrier: 'exchange',
        ...(l.source ? { source: l.source } : {}),
        ...(l.quantity ? { amount: fmtSize(l.quantity) } : {}),
        qty: l.quantity ? Number(l.quantity) : positionQty,
        ...(l.paused ? { paused: true } : {}),
      });
    }
    for (const l of position.planTpsl ?? []) {
      const order = details.exchangeSide?.find(
        (o) => o.planOrderId === l.planOrderId,
      );
      push({
        id: `p:${l.planOrderId}`,
        ref: l.planOrderId,
        leg: l.leg === 'takeProfit' ? 'tp' : 'sl',
        price: Number(l.triggerPrice),
        carrier: 'plan',
        ...(order ? { source: order.triggerSource } : {}),
        ...(order?.quantity ? { amount: fmtSize(order.quantity) } : {}),
        ...(order?.quantity ? { qty: Number(order.quantity) } : {}),
        ...(order?.paused ? { paused: true } : {}),
      });
    }
    for (const l of position.platformTpsl ?? []) {
      const view = details.platformSide?.find((o) => o.id === l.conditionalId);
      const base = {
        id: `h:${l.conditionalId}`,
        ref: l.conditionalId,
        leg: l.leg === 'takeProfit' ? ('tp' as const) : ('sl' as const),
        carrier: 'platform' as const,
        ...(view?.trigger
          ? { source: perpLegTriggerSource(view.trigger.source) }
          : {}),
        ...(view ? platformAmount(view, positionQty) : {}),
        ...(view ? { qty: platformLegQty(view, positionQty) } : {}),
      };
      if (!l.trailing) {
        const floor = view
          ? breakevenFloorOf(view)
          : l.leg === 'stopLoss' &&
              l.breakevenFloorPrice &&
              Number(l.breakevenFloorPrice) > 0
            ? { price: l.breakevenFloorPrice, favorableUp: long }
            : undefined;
        push({
          ...base,
          price: Number(l.effectiveTriggerPrice ?? l.triggerPrice),
          ...(floor ? { breakevenFloor: floor } : {}),
        });
        continue;
      }
      const floor = view
        ? trailingFloorOf(view)?.px
        : l.effectiveTriggerPrice
          ? Number(l.effectiveTriggerPrice)
          : undefined;
      const line = view ? trailingLineOf(view)?.price : undefined;
      const px = line !== undefined ? Number(line) : floor;
      push(
        px !== undefined
          ? { ...base, price: px, trailing: 'line' }
          : { ...base, price: Number(l.triggerPrice), trailing: 'activation' },
      );
    }
    const rr = protectionRiskReward(long, Number(position.entryPrice), lines);
    const ladderNext = ladderPreviewOf(position, details.platformSide, {
      feeRate: details.feeRate,
      tick: details.tick,
    });
    out.push(
      ...backstopLevels(position, who, suffix).map((b) =>
        ladderNext ? { ...b, ladderNext } : b,
      ),
    );
    if (ladderNext) {
      out.push({
        key: `${LADDER_NEXT_KEY_PREFIX}${ladderNext.line}:${who}`,
        kind: 'ladderNext',
        price: ladderNext.line,
        tone: 'down',
        label: `${t(
          ladderNext.estimate
            ? 'perp-chart-ladder-next-line-est'
            : 'perp-chart-ladder-next-line',
          { rung: ladderNext.rung },
        )}${suffix}`,
        compactLabel: `${t('perp-chart-ladder-next-compact')}${suffix}`,
        who,
        ladderNext,
      });
    }
    for (const leg of ['tp', 'sl'] as const) {
      const ascending = (leg === 'tp') === long;
      const same = lines
        .filter((l) => l.leg === leg)
        .sort((a, b) => (ascending ? a.price - b.price : b.price - a.price));
      same.forEach((l, i) => {
        const estBasis: TpslEstBasis | undefined =
          l.trailing === 'activation' || l.qty === undefined
            ? undefined
            : {
                side: position.side,
                entryPrice: Number(position.entryPrice),
                quantity: l.qty,
                positionQuantity: positionQty,
                marginUsed: Number(position.marginUsed) || undefined,
                feeRate: details.feeRate,
                exchange: position.ref.exchange,
              };
        const est = estBasis
          ? estimateTpslPnl({ ...estBasis, triggerPrice: l.price })
          : undefined;
        const share = l.amount?.endsWith('%')
          ? undefined
          : legShareOf(l.qty, positionQty);
        const showShare = share !== undefined && (same.length > 1 || share < 1);
        out.push({
          key:
            l.trailing !== undefined
              ? `${leg}:${l.id}:${who}`
              : `${leg}:${l.id}:${l.price}:${who}`,
          kind: leg,
          price: l.price,
          tone: leg === 'tp' ? 'up' : 'down',
          label: `${protectionLabel(l, same.length > 1 ? i + 1 : undefined)}${suffix}`,
          compactLabel: `${protectionCompactLabel(l, same.length > 1 ? i + 1 : undefined)}${suffix}`,
          who,
          leg: { carrier: l.carrier, id: l.ref, side: leg },
          ...(l.source ? { source: l.source } : {}),
          ...(est ? { est } : {}),
          ...(estBasis ? { estBasis } : {}),
          ...(showShare ? { share } : {}),
          ...(rr.has(l) ? { rr: rr.get(l) } : {}),
          ...(l.trailing !== undefined
            ? { dragLock: 'trailing' as const }
            : l.paused
              ? { dragLock: 'paused' as const }
              : {}),
          ...(l.breakevenFloor ? { breakevenFloor: l.breakevenFloor } : {}),
          ...(leg === 'sl' &&
          ladderNext &&
          l.carrier === 'platform' &&
          l.trailing === undefined
            ? { ladderNext }
            : {}),
        });
      });
    }
  }
  return out;
}

export function backstopLevels(
  position: Pick<PerpPanelPosition, 'platformBackstops'>,
  who: string,
  suffix: string,
): PriceLevel[] {
  const out: PriceLevel[] = [];
  for (const b of position.platformBackstops ?? []) {
    const armed = backstopArmedPrice(b.effectiveTriggerPrice);
    if (armed === undefined) continue;
    const price = Number(armed);
    out.push({
      key: `backstop:${b.conditionalId}:${price}:${who}`,
      kind: 'backstop',
      price,
      tone: 'down',
      label: `${t('tpsl-breakeven-backstop')} · ${t('perp-hoko')}${suffix}`,
      compactLabel: `${t('perp-chart-backstop-compact')}${suffix}`,
      who,
    });
  }
  return out;
}

function protectionRiskReward(
  long: boolean,
  entry: number,
  lines: readonly ProtectionLine[],
): Map<ProtectionLine, number> {
  const out = new Map<ProtectionLine, number>();
  const sls = lines.filter(
    (l) => l.leg === 'sl' && l.trailing === undefined && !l.paused,
  );
  const slPx = sls.map((l) => l.price);
  const tps = lines.filter((l) => l.leg === 'tp');
  for (const l of tps) {
    if (l.trailing !== undefined) continue;
    const r = riskReward({ long, entry, tp: [l.price], sl: slPx });
    if (r !== undefined) out.set(l, r);
  }
  if (tps.length >= 2 && tps.every((l) => l.trailing === undefined)) {
    const total = weightedRiskReward({
      long,
      entry,
      tp: tps.map((l) => ({ price: l.price, qty: l.qty })),
      sl: slPx,
    });
    const dir = long ? 1 : -1;
    const farthest = sls.reduce<ProtectionLine | undefined>(
      (best, l) =>
        best === undefined ||
        (entry - l.price) * dir > (entry - best.price) * dir
          ? l
          : best,
      undefined,
    );
    if (total !== undefined && farthest) out.set(farthest, total);
  }
  return out;
}

function platformAmount(
  view: ConditionalOrderView,
  positionQty: number,
): { amount?: string } {
  if (view.baseQty ?? view.sourceFilledQty) {
    const q = platformLegQty(view, positionQty);
    if (Number.isFinite(q) && q > 0) return { amount: fmtSize(String(q)) };
  }
  return view.quantity && Number(view.quantity) < 100
    ? { amount: `${view.quantity}%` }
    : {};
}

function protectionLabel(l: ProtectionLine, step: number | undefined): string {
  const name =
    l.trailing !== undefined
      ? t(l.leg === 'tp' ? 'perp-chart-trailing-tp' : 'perp-chart-trailing-sl')
      : t(l.leg === 'tp' ? 'perp-chart-tp' : 'perp-chart-sl');
  const parts = [
    name,
    ...(step !== undefined ? [t('perp-chart-step-v0', { v0: step })] : []),
    ...(l.amount ? [l.amount] : []),
  ];
  const tags = [
    ...(l.trailing === 'activation'
      ? [t('perp-chart-trailing-activation')]
      : []),
    ...(l.carrier === 'platform' ? [t('perp-hoko')] : []),
    ...(l.paused ? [t('misc-paused')] : []),
  ];
  return [parts.join(' '), ...tags].join(' · ');
}

function protectionCompactLabel(
  l: ProtectionLine,
  step: number | undefined,
): string {
  const name =
    l.trailing !== undefined
      ? t(
          l.leg === 'tp'
            ? 'perp-chart-trailing-tp-compact'
            : 'perp-chart-trailing-sl-compact',
        )
      : t(l.leg === 'tp' ? 'perp-chart-tp-compact' : 'perp-chart-sl-compact');
  return [
    `${name}${step ?? ''}`,
    ...(l.trailing === 'activation'
      ? [t('perp-chart-activation-compact')]
      : []),
    ...(l.paused ? [t('perp-chart-paused-compact')] : []),
  ].join(' ');
}
