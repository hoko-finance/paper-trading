import { describe, expect, test } from 'bun:test';
import {
  type AnalyticsInput,
  type EquityPoint,
  isIanaTimeZone,
  maxDailyDrawdown,
  maxDrawdown,
  paperAnalytics,
} from './analytics';
import { ledgerEntry } from './ledger';

const T0 = Date.UTC(2026, 0, 1);
const H = 3_600_000;

function point(ts: number, equity: number): EquityPoint {
  return { ts, equity, kind: 'snapshot' };
}

function led(
  type: Parameters<typeof ledgerEntry>[0]['type'],
  amount: number,
  ref: string,
  ts: number,
  positionId: string | null,
) {
  return {
    ...ledgerEntry({ epoch: 2, type, amount, ref, ts, instrument: 'x' }),
    positionId,
  };
}

function fixture(): AnalyticsInput {
  return {
    epoch: 2,
    initialBalance: 10_000,
    startTs: T0,
    ledger: [
      led('reset', 10_000, '2', T0, null),
      led('fee', -0.05, 'f1', T0 + H, 'P1'),
      led('funding', -0.5, 'fund1', T0 + 2 * H, 'P1'),
      led('fee', -0.055, 'f2', T0 + 3 * H, 'P1'),
      led('realized', 10, 'f2', T0 + 3 * H, 'P1'),
      led('fee', -0.1, 'f3', T0 + 4 * H, 'P2'),
      led('fee', -0.15, 'f4', T0 + 5 * H, 'P3'),
      led('realized', -10, 'f4', T0 + 5 * H, 'P2'),
    ],
    fills: [
      {
        id: 'f4',
        positionId: 'P3',
        source: 'okx',
        symbol: 'ETH-USDT',
        side: 'buy',
        price: 55,
        qty: 3,
        fee: 0.15,
        refMid: 54.9,
        ts: T0 + 5 * H,
      },
      {
        id: 'f1',
        positionId: 'P1',
        source: 'okx',
        symbol: 'BTC-USDT',
        side: 'buy',
        price: 100,
        qty: 1,
        fee: 0.05,
        refMid: 99.9,
        ts: T0 + H,
      },
      {
        id: 'f2',
        positionId: 'P1',
        source: 'okx',
        symbol: 'BTC-USDT',
        side: 'sell',
        price: 110,
        qty: 1,
        fee: 0.055,
        refMid: 110.2,
        ts: T0 + 3 * H,
      },
      {
        id: 'f3',
        positionId: 'P2',
        source: 'okx',
        symbol: 'ETH-USDT',
        side: 'sell',
        price: 50,
        qty: 2,
        fee: 0.1,
        refMid: 50.1,
        ts: T0 + 4 * H,
      },
    ],
    positions: [
      {
        id: 'P1',
        source: 'okx',
        symbol: 'BTC-USDT',
        side: 'long',
        entryPrice: 100,
        leverage: 10,
        openedAt: T0 + H,
        closedAt: T0 + 3 * H,
        closeReason: 'closed',
      },
      {
        id: 'P2',
        source: 'okx',
        symbol: 'ETH-USDT',
        side: 'short',
        entryPrice: 50,
        leverage: 10,
        openedAt: T0 + 4 * H,
        closedAt: T0 + 5 * H,
        closeReason: 'flipped',
      },
      {
        id: 'P3',
        source: 'okx',
        symbol: 'ETH-USDT',
        side: 'long',
        entryPrice: 55,
        leverage: 10,
        openedAt: T0 + 5 * H,
        closedAt: T0 + 6 * H,
        closeReason: 'reset',
      },
    ],
    snapshots: [{ ts: T0 + 2 * H, equity: 10_004 }],
    stops: [
      {
        source: 'okx',
        symbol: 'BTC-USDT',
        side: 'sell',
        triggerPrice: 95,
        quantity: null,
        activeFrom: T0 + H,
        activeUntil: T0 + 3 * H,
      },
      {
        source: 'okx',
        symbol: 'BTC-USDT',
        side: 'buy',
        triggerPrice: 120,
        quantity: null,
        activeFrom: T0 + H,
        activeUntil: null,
      },
      {
        source: 'okx',
        symbol: 'ETH-USDT',
        side: 'buy',
        triggerPrice: 60,
        quantity: null,
        activeFrom: T0 + 5 * H + 1,
        activeUntil: null,
      },
    ],
    current: { ts: T0 + 6 * H, equity: 9_990 },
  };
}

describe('paperAnalytics', () => {
  const a = paperAnalytics(fixture());

  test('equity curve: start, fills (ledger balance + unrealized), snapshot, live', () => {
    expect(a.curve.map((p) => [p.ts - T0, p.equity, p.kind])).toEqual([
      [0, 10_000, 'start'],
      [H, 9_999.95, 'fill'],
      [2 * H, 10_004, 'snapshot'],
      [3 * H, 10_009.395, 'fill'],
      [4 * H, 10_009.295, 'fill'],
      [5 * H, 9_999.145, 'fill'],
      [6 * H, 9_990, 'current'],
    ]);
    expect(a.endEquity).toBe(9_990);
    expect(a.returnPct).toBe(-0.1);
  });

  test('drawdown: 10009.395 → 9990', () => {
    expect(a.maxDrawdown.usd).toBe(19.395);
    expect(a.maxDrawdown.pct).toBe(0.1938);
    expect(a.maxDrawdown.peakTs).toBe(T0 + 3 * H);
    expect(a.maxDrawdown.troughTs).toBe(T0 + 6 * H);
    expect(a.maxDailyDrawdown).toEqual({ pct: 0.1, usd: 10, day: T0 });
  });

  test('trade stats: per position, fees split on the flip, reset excluded', () => {
    expect(a.tradeList.map((t) => [t.positionId, t.netPnl])).toEqual([
      ['P1', 9.395],
      ['P2', -10.2],
    ]);
    expect(a.tradeList.map((t) => t.peakQty)).toEqual([1, 2]);
    expect(a.trades).toEqual({
      count: 2,
      wins: 1,
      losses: 1,
      winRatePct: 50,
      profitFactor: 0.9211,
      expectancy: -0.4025,
      avgHoldingMs: 1.5 * H,
      grossProfit: 9.395,
      grossLoss: 10.2,
    });
    expect(a.openPositions).toBe(0);
  });

  test('reset-closed positions are listed, not traded', () => {
    expect(a.resetClosed).toEqual([
      {
        positionId: 'P3',
        source: 'okx',
        symbol: 'ETH-USDT',
        side: 'long',
        openedAt: T0 + 5 * H,
        closedAt: T0 + 6 * H,
        peakQty: 1,
        netPnlBeforeReset: -0.05,
      },
    ]);
  });

  test('costs: fees, funding, slippage signed against the trader', () => {
    expect(a.costs).toEqual({
      fees: 0.355,
      funding: -0.5,
      slippage: 0.8,
      slippageFills: 4,
    });
  });

  test('slippage in the trader’s favour is negative', () => {
    const input = fixture();
    input.fills = input.fills.map((f) => ({
      ...f,
      refMid: f.side === 'buy' ? f.price + 0.1 : f.price - 0.1,
    }));
    expect(paperAnalytics(input).costs.slippage).toBe(-0.7);
  });

  test('liquidation fills (no book mid) are left out of slippage', () => {
    const input = fixture();
    input.fills = input.fills.map((f) =>
      f.id === 'f2' ? { ...f, refMid: null } : f,
    );
    const c = paperAnalytics(input).costs;
    expect(c.slippage).toBe(0.6);
    expect(c.slippageFills).toBe(3);
  });

  test('stop-loss share and initial risk', () => {
    expect(a.tradeList.map((t) => t.hadStopLoss)).toEqual([true, false]);
    expect(a.tradeList[0]?.riskPct).toBe(0.05);
    expect(a.risk).toEqual({
      stopLossSharePct: 50,
      withStopLoss: 1,
      avgRiskPct: 0.05,
      maxRiskPct: 0.05,
    });
  });

  test('a stop beyond entry in the profit direction risks 0', () => {
    const input = fixture();
    input.stops = [{ ...input.stops[0]!, triggerPrice: 101 }];
    expect(paperAnalytics(input).tradeList[0]?.riskPct).toBe(0);
  });

  test('an empty epoch: no claims', () => {
    const e = paperAnalytics({
      epoch: 3,
      initialBalance: 10_000,
      startTs: T0,
      ledger: [],
      fills: [],
      positions: [],
      snapshots: [],
      stops: [],
    });
    expect(e.curve).toEqual([{ ts: T0, equity: 10_000, kind: 'start' }]);
    expect(e.returnPct).toBe(0);
    expect(e.trades.winRatePct).toBeNull();
    expect(e.trades.profitFactor).toBeNull();
    expect(e.trades.expectancy).toBeNull();
    expect(e.risk.stopLossSharePct).toBeNull();
    expect(e.maxDrawdown.pct).toBe(0);
  });
});

describe('drawdown helpers', () => {
  test('max drawdown takes the deepest fall from a running peak', () => {
    const curve = [100, 120, 90, 130, 117].map((v, i) => point(i, v));
    expect(maxDrawdown(curve)).toEqual({
      pct: 25,
      usd: 30,
      peakTs: 1,
      troughTs: 2,
    });
  });

  test('daily drawdown measures from the day’s open (previous close)', () => {
    const D = 86_400_000;
    const curve = [
      point(T0, 100),
      point(T0 + H, 110),
      point(T0 + D + H, 105),
      point(T0 + D + 2 * H, 99),
      point(T0 + D + 3 * H, 120),
    ];
    expect(maxDailyDrawdown(curve)).toEqual({ pct: 10, usd: 11, day: T0 + D });
  });

  test('days are cut in the given zone: UTC and UTC+8 disagree', () => {
    const curve = [
      point(T0 + 10 * H, 100),
      point(T0 + 15 * H, 110),
      point(T0 + 17 * H, 99),
    ];
    expect(maxDailyDrawdown(curve, 'UTC')).toEqual({
      pct: 1,
      usd: 1,
      day: T0,
    });
    expect(maxDailyDrawdown(curve, 'Asia/Shanghai')).toEqual({
      pct: 10,
      usd: 11,
      day: T0 + 16 * H,
    });
    const input = fixture();
    input.timeZone = 'Asia/Shanghai';
    expect(paperAnalytics(input).maxDailyDrawdown.day).toBe(T0 - 8 * H);
  });

  test('zone validation', () => {
    expect(isIanaTimeZone('Asia/Shanghai')).toBe(true);
    expect(isIanaTimeZone('UTC')).toBe(true);
    expect(isIanaTimeZone('Mars/Olympus')).toBe(false);
    expect(isIanaTimeZone('')).toBe(false);
  });
});
