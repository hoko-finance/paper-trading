import type { PaperLedgerEntry } from './ledger';
import { applyFill, type PaperPosition, unrealizedPnl } from './margin';
import type { OrderSide, PositionSide } from './matching';
import { roundMoney } from './rules';

export interface AnalyticsFill {
  id: string;
  positionId: string | null;
  source: string;
  symbol: string;
  side: OrderSide;
  price: number;
  qty: number;
  fee: number;
  refMid: number | null;
  ts: number;
}

export type AnalyticsCloseReason =
  | 'closed'
  | 'flipped'
  | 'liquidated'
  | 'reset';

export interface AnalyticsPosition {
  id: string;
  source: string;
  symbol: string;
  side: PositionSide;
  entryPrice: number;
  leverage: number;
  openedAt: number;
  closedAt: number | null;
  closeReason: AnalyticsCloseReason | null;
}

export interface AnalyticsLedgerEntry extends PaperLedgerEntry {
  positionId: string | null;
}

export interface AnalyticsEquitySnapshot {
  ts: number;
  equity: number;
}

export interface AnalyticsStopOrder {
  source: string;
  symbol: string;
  side: OrderSide;
  triggerPrice: number;
  quantity: number | null;
  activeFrom: number;
  activeUntil: number | null;
}

export interface AnalyticsInput {
  epoch: number;
  initialBalance: number;
  startTs: number;
  ledger: readonly AnalyticsLedgerEntry[];
  fills: readonly AnalyticsFill[];
  positions: readonly AnalyticsPosition[];
  snapshots: readonly AnalyticsEquitySnapshot[];
  stops: readonly AnalyticsStopOrder[];
  current?: { ts: number; equity: number };
  timeZone?: string;
}

export type EquityPointKind = 'start' | 'snapshot' | 'fill' | 'current';

export interface EquityPoint {
  ts: number;
  equity: number;
  kind: EquityPointKind;
}

export interface PaperTrade {
  positionId: string;
  source: string;
  symbol: string;
  side: PositionSide;
  openedAt: number;
  closedAt: number;
  holdingMs: number;
  closeReason: Exclude<AnalyticsCloseReason, 'reset'>;
  peakQty: number;
  netPnl: number;
  fees: number;
  funding: number;
  hadStopLoss: boolean;
  riskPct: number | null;
}

export interface ResetClosedPosition {
  positionId: string;
  source: string;
  symbol: string;
  side: PositionSide;
  openedAt: number;
  closedAt: number;
  peakQty: number;
  netPnlBeforeReset: number;
}

export interface PaperAnalytics {
  epoch: number;
  initialBalance: number;
  startTs: number;
  endEquity: number;
  curve: EquityPoint[];
  returnPct: number;
  maxDrawdown: {
    pct: number;
    usd: number;
    peakTs: number | null;
    troughTs: number | null;
  };
  maxDailyDrawdown: { pct: number; usd: number; day: number | null };
  trades: {
    count: number;
    wins: number;
    losses: number;
    winRatePct: number | null;
    profitFactor: number | null;
    expectancy: number | null;
    avgHoldingMs: number | null;
    grossProfit: number;
    grossLoss: number;
  };
  costs: {
    fees: number;
    funding: number;
    slippage: number;
    slippageFills: number;
  };
  risk: {
    stopLossSharePct: number | null;
    withStopLoss: number;
    avgRiskPct: number | null;
    maxRiskPct: number | null;
  };
  openPositions: number;
  tradeList: PaperTrade[];
  resetClosed: ResetClosedPosition[];
}

export function isIanaTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

const dayFormatters = new Map<string, Intl.DateTimeFormat>();

export function zonedDayStart(ts: number, zone: string): number {
  let f = dayFormatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    dayFormatters.set(zone, f);
  }
  let h = 0;
  let m = 0;
  let sec = 0;
  for (const p of f.formatToParts(ts)) {
    if (p.type === 'hour') h = Number(p.value);
    else if (p.type === 'minute') m = Number(p.value);
    else if (p.type === 'second') sec = Number(p.value);
  }
  const ms = ((ts % 1000) + 1000) % 1000;
  return ts - ((h * 60 + m) * 60 + sec) * 1000 - ms;
}

function round(n: number, dp: number): number {
  const r = Number(n.toFixed(dp));
  return r === 0 ? 0 : r;
}

function instrumentOf(source: string, symbol: string): string {
  return `${source}:${symbol}`;
}

interface ReplayOutcome {
  fees: Map<string, number>;
  peakQty: Map<string, number>;
  fillPoints: EquityPoint[];
  slippage: number;
  slippageFills: number;
}

function replayFills(input: AnalyticsInput): ReplayOutcome {
  const fills = [...input.fills].sort(
    (a, b) => a.ts - b.ts || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  const ledger = [...input.ledger].sort((a, b) => a.ts - b.ts);
  const fees = new Map<string, number>();
  const peakQty = new Map<string, number>();
  const open = new Map<string, { id: string | null; pos: PaperPosition }>();
  const lastPrice = new Map<string, number>();
  const fillPoints: EquityPoint[] = [];
  let slippage = 0;
  let slippageFills = 0;
  let li = 0;
  let balance = 0;

  const addFee = (id: string | null, amount: number) => {
    if (id === null || amount === 0) return;
    fees.set(id, (fees.get(id) ?? 0) + amount);
  };

  for (const f of fills) {
    const key = instrumentOf(f.source, f.symbol);
    const prev = open.get(key) ?? null;
    const r = applyFill(
      prev?.pos ?? null,
      { side: f.side, qty: f.qty, price: f.price },
      { marginMode: 'cross', leverage: 1 },
    );
    const closedShare = f.qty > 0 ? r.closedQty / f.qty : 0;
    addFee(prev?.id ?? null, f.fee * closedShare);
    addFee(f.positionId, f.fee * (1 - closedShare));
    if (r.position) {
      const id =
        r.openedQty > 0 && r.closedQty > 0
          ? f.positionId
          : (prev?.id ?? f.positionId);
      open.set(key, { id, pos: r.position });
      if (id !== null) {
        peakQty.set(id, Math.max(peakQty.get(id) ?? 0, r.position.qty));
      }
    } else {
      open.delete(key);
    }
    lastPrice.set(key, f.price);

    if (f.refMid !== null) {
      const diff = f.side === 'buy' ? f.price - f.refMid : f.refMid - f.price;
      slippage += diff * f.qty;
      slippageFills += 1;
    }

    while (
      li < ledger.length &&
      (ledger[li]?.ts ?? Number.POSITIVE_INFINITY) <= f.ts
    ) {
      balance += ledger[li]?.amount ?? 0;
      li += 1;
    }
    let unrealized = 0;
    for (const [k, o] of open) {
      const mark = lastPrice.get(k);
      if (mark !== undefined) unrealized += unrealizedPnl(o.pos, mark);
    }
    fillPoints.push({
      ts: f.ts,
      equity: roundMoney(balance + unrealized),
      kind: 'fill',
    });
  }
  return {
    fees,
    peakQty,
    fillPoints,
    slippage: roundMoney(slippage),
    slippageFills,
  };
}

function buildCurve(
  input: AnalyticsInput,
  fillPoints: readonly EquityPoint[],
): EquityPoint[] {
  const rank: Record<EquityPointKind, number> = {
    start: 0,
    snapshot: 1,
    fill: 2,
    current: 3,
  };
  const all: EquityPoint[] = [
    { ts: input.startTs, equity: input.initialBalance, kind: 'start' },
    ...input.snapshots
      .filter((s) => s.ts >= input.startTs)
      .map((s) => ({ ts: s.ts, equity: s.equity, kind: 'snapshot' as const })),
    ...fillPoints,
    ...(input.current ? [{ ...input.current, kind: 'current' as const }] : []),
  ];
  all.sort((a, b) => a.ts - b.ts || rank[a.kind] - rank[b.kind]);
  const out: EquityPoint[] = [];
  for (const p of all) {
    const last = out.at(-1);
    if (
      last &&
      last.ts === p.ts &&
      last.kind === 'snapshot' &&
      p.kind === 'fill'
    ) {
      continue;
    }
    out.push(p);
  }
  return out;
}

export function maxDrawdown(
  curve: readonly EquityPoint[],
): PaperAnalytics['maxDrawdown'] {
  let peak: EquityPoint | undefined;
  let best = {
    pct: 0,
    usd: 0,
    peakTs: null as number | null,
    troughTs: null as number | null,
  };
  for (const p of curve) {
    if (!peak || p.equity > peak.equity) {
      peak = p;
      continue;
    }
    if (peak.equity <= 0) continue;
    const usd = peak.equity - p.equity;
    const pct = (usd / peak.equity) * 100;
    if (pct > best.pct) {
      best = { pct, usd, peakTs: peak.ts, troughTs: p.ts };
    }
  }
  return {
    pct: round(best.pct, 4),
    usd: roundMoney(best.usd),
    peakTs: best.peakTs,
    troughTs: best.troughTs,
  };
}

export function maxDailyDrawdown(
  curve: readonly EquityPoint[],
  zone = 'UTC',
): PaperAnalytics['maxDailyDrawdown'] {
  let best = { pct: 0, usd: 0, day: null as number | null };
  let prevEquity: number | undefined;
  let i = 0;
  while (i < curve.length) {
    const first = curve[i];
    if (!first) break;
    const day = zonedDayStart(first.ts, zone);
    const open = prevEquity ?? first.equity;
    let low = open;
    let last = first.equity;
    while (i < curve.length) {
      const p = curve[i];
      if (!p || zonedDayStart(p.ts, zone) !== day) break;
      low = Math.min(low, p.equity);
      last = p.equity;
      i += 1;
    }
    if (open > 0) {
      const usd = open - low;
      const pct = (usd / open) * 100;
      if (pct > best.pct) best = { pct, usd, day };
    }
    prevEquity = last;
  }
  return { pct: round(best.pct, 4), usd: roundMoney(best.usd), day: best.day };
}

function equityAt(curve: readonly EquityPoint[], ts: number, fallback: number) {
  let eq = fallback;
  for (const p of curve) {
    if (p.ts > ts) break;
    eq = p.equity;
  }
  return eq;
}

function firstStopOf(
  p: AnalyticsPosition,
  stops: readonly AnalyticsStopOrder[],
): AnalyticsStopOrder | undefined {
  const closing: OrderSide = p.side === 'long' ? 'sell' : 'buy';
  const end = p.closedAt ?? Number.POSITIVE_INFINITY;
  return stops
    .filter(
      (s) =>
        s.source === p.source &&
        s.symbol === p.symbol &&
        s.side === closing &&
        s.activeFrom <= end &&
        (s.activeUntil ?? Number.POSITIVE_INFINITY) >= p.openedAt,
    )
    .sort((a, b) => a.activeFrom - b.activeFrom)[0];
}

export function paperAnalytics(input: AnalyticsInput): PaperAnalytics {
  const replay = replayFills(input);
  const curve = buildCurve(input, replay.fillPoints);
  const endEquity = curve.at(-1)?.equity ?? input.initialBalance;

  const realized = new Map<string, number>();
  const funding = new Map<string, number>();
  const costs = { fees: 0, funding: 0 };
  const seen = new Set<string>();
  for (const e of input.ledger) {
    if (e.epoch !== input.epoch || seen.has(e.key)) continue;
    seen.add(e.key);
    if (e.type === 'fee') costs.fees += -e.amount;
    if (e.type === 'funding') costs.funding += e.amount;
    if (!e.positionId) continue;
    if (e.type === 'realized' || e.type === 'liquidation') {
      realized.set(e.positionId, (realized.get(e.positionId) ?? 0) + e.amount);
    } else if (e.type === 'funding') {
      funding.set(e.positionId, (funding.get(e.positionId) ?? 0) + e.amount);
    }
  }

  const tradeList: PaperTrade[] = [];
  const resetClosed: ResetClosedPosition[] = [];
  let openPositions = 0;
  for (const p of input.positions) {
    const fees = replay.fees.get(p.id) ?? 0;
    const fund = funding.get(p.id) ?? 0;
    const net = roundMoney((realized.get(p.id) ?? 0) + fund - fees);
    const peakQty = replay.peakQty.get(p.id) ?? 0;
    if (p.closedAt === null || p.closeReason === null) {
      openPositions += 1;
      continue;
    }
    if (p.closeReason === 'reset') {
      resetClosed.push({
        positionId: p.id,
        source: p.source,
        symbol: p.symbol,
        side: p.side,
        openedAt: p.openedAt,
        closedAt: p.closedAt,
        peakQty,
        netPnlBeforeReset: net,
      });
      continue;
    }
    const stop = firstStopOf(p, input.stops);
    let riskPct: number | null = null;
    if (stop) {
      const size = Math.min(stop.quantity ?? peakQty, peakQty);
      const perUnit =
        p.side === 'long'
          ? p.entryPrice - stop.triggerPrice
          : stop.triggerPrice - p.entryPrice;
      const eq = equityAt(curve, p.openedAt, input.initialBalance);
      riskPct =
        eq > 0 ? round((Math.max(perUnit, 0) * size * 100) / eq, 4) : null;
    }
    tradeList.push({
      positionId: p.id,
      source: p.source,
      symbol: p.symbol,
      side: p.side,
      openedAt: p.openedAt,
      closedAt: p.closedAt,
      holdingMs: p.closedAt - p.openedAt,
      closeReason: p.closeReason,
      peakQty,
      netPnl: net,
      fees: roundMoney(fees),
      funding: roundMoney(fund),
      hadStopLoss: stop !== undefined,
      riskPct,
    });
  }
  tradeList.sort((a, b) => a.closedAt - b.closedAt);
  resetClosed.sort((a, b) => a.closedAt - b.closedAt);

  const wins = tradeList.filter((t) => t.netPnl > 0);
  const losses = tradeList.filter((t) => t.netPnl < 0);
  const grossProfit = roundMoney(wins.reduce((s, t) => s + t.netPnl, 0));
  const grossLoss = roundMoney(-losses.reduce((s, t) => s + t.netPnl, 0));
  const n = tradeList.length;
  const withStop = tradeList.filter((t) => t.hadStopLoss);
  const risks = withStop
    .map((t) => t.riskPct)
    .filter((r): r is number => r !== null);

  return {
    epoch: input.epoch,
    initialBalance: input.initialBalance,
    startTs: input.startTs,
    endEquity,
    curve,
    returnPct:
      input.initialBalance > 0
        ? round(
            ((endEquity - input.initialBalance) / input.initialBalance) * 100,
            4,
          )
        : 0,
    maxDrawdown: maxDrawdown(curve),
    maxDailyDrawdown: maxDailyDrawdown(curve, input.timeZone ?? 'UTC'),
    trades: {
      count: n,
      wins: wins.length,
      losses: losses.length,
      winRatePct: n > 0 ? round((wins.length / n) * 100, 4) : null,
      profitFactor: grossLoss > 0 ? round(grossProfit / grossLoss, 4) : null,
      expectancy:
        n > 0
          ? roundMoney(tradeList.reduce((s, t) => s + t.netPnl, 0) / n)
          : null,
      avgHoldingMs:
        n > 0
          ? Math.round(tradeList.reduce((s, t) => s + t.holdingMs, 0) / n)
          : null,
      grossProfit,
      grossLoss,
    },
    costs: {
      fees: roundMoney(costs.fees),
      funding: roundMoney(costs.funding),
      slippage: replay.slippage,
      slippageFills: replay.slippageFills,
    },
    risk: {
      stopLossSharePct: n > 0 ? round((withStop.length / n) * 100, 4) : null,
      withStopLoss: withStop.length,
      avgRiskPct:
        risks.length > 0
          ? round(risks.reduce((s, r) => s + r, 0) / risks.length, 4)
          : null,
      maxRiskPct: risks.length > 0 ? Math.max(...risks) : null,
    },
    openPositions,
    tradeList,
    resetClosed,
  };
}
