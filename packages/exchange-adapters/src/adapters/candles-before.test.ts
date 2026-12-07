import { afterEach, describe, expect, test } from 'bun:test';
import type { InstrumentRef } from '@hoko/schemas';
import { BitgetPublicMarketClient } from './bitget/rest';
import { OkxPublicMarketClient } from './okx/rest';

const M15 = 15 * 60_000;
const T0 = 1_780_000_000_000 - (1_780_000_000_000 % M15);
const SERIES = Array.from({ length: 1000 }, (_, i) => T0 + i * M15);
const row = (ts: number) => [String(ts), '1', '2', '0.5', '1.5', '10', '15'];

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

type Seen = { path: string; params: URLSearchParams }[];
function stubFetch(handler: (path: string, q: URLSearchParams) => unknown) {
  const seen: Seen = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    seen.push({ path: url.pathname, params: url.searchParams });
    return new Response(
      JSON.stringify(handler(url.pathname, url.searchParams)),
    );
  }) as typeof fetch;
  return seen;
}

describe('OKX getCandles before', () => {
  const ref: InstrumentRef = {
    exchange: 'okx',
    marketType: 'perp',
    symbol: 'BTC-USDT-PERP',
  };
  const okxUpstream = (_path: string, q: URLSearchParams) => {
    const after = Number(q.get('after') ?? Number.POSITIVE_INFINITY);
    const limit = Number(q.get('limit'));
    const rows = SERIES.filter((t) => t < after)
      .slice(-limit)
      .reverse()
      .map((t) => [...row(t), '0', '1']);
    return { code: '0', msg: '', data: rows };
  };

  test('without a cursor uses /market/candles; with a cursor uses /market/history-candles with after=before', async () => {
    const seen = stubFetch(okxUpstream);
    const c = new OkxPublicMarketClient();
    await c.getCandles(ref, '15m', 5);
    const before = SERIES[500] as number;
    await c.getCandles(ref, '15m', 5, { before });
    expect(seen[0]?.path).toBe('/api/v5/market/candles');
    expect(seen[0]?.params.has('after')).toBe(false);
    expect(seen[1]?.path).toBe('/api/v5/market/history-candles');
    expect(seen[1]?.params.get('after')).toBe(String(before));
  });

  test('three consecutive pages: ascending, strictly before the cursor, contiguous with no gaps or overlaps', async () => {
    stubFetch(okxUpstream);
    const c = new OkxPublicMarketClient();
    let before = (SERIES.at(-1) as number) + M15;
    const got: number[] = [];
    for (let i = 0; i < 3; i++) {
      const page = await c.getCandles(ref, '15m', 300, { before });
      const ts = page.map((k) => k.ts);
      expect(ts).toEqual([...ts].sort((a, b) => a - b));
      expect(ts.every((t) => t < before)).toBe(true);
      got.unshift(...ts);
      before = ts[0] as number;
    }
    expect(got).toEqual(SERIES.slice(-900));
  });
});

describe('Bitget getCandles before', () => {
  const ref: InstrumentRef = {
    exchange: 'bitget',
    marketType: 'perp',
    symbol: 'BTC-USDT-PERP',
  };
  const D1 = 86_400_000;
  const DAYS = Array.from(
    { length: 400 },
    (_, i) => T0 - (T0 % D1) - 8 * 3_600_000 + (i - 399) * D1,
  );
  const bitgetUpstream = (path: string, q: URLSearchParams) => {
    const daily = q.get('interval') === '1D';
    const series = daily ? DAYS : SERIES;
    const step = daily ? D1 : M15;
    if (path !== '/api/v3/market/history-candles') {
      return { code: '00000', msg: 'success', data: series.slice(-3).map(row) };
    }
    const end = Number(q.get('endTime'));
    const limit = Math.min(100, Number(q.get('limit')));
    const data = series
      .filter((t) => t + step <= end && t >= end - 90 * D1)
      .slice(-limit)
      .map(row);
    return { code: '00000', msg: 'success', data };
  };

  test('with a cursor only history-candles is called, endTime = before − 1 + one bar duration', async () => {
    const seen = stubFetch(bitgetUpstream);
    const before = SERIES[500] as number;
    const page = await new BitgetPublicMarketClient().getCandles(
      ref,
      '15m',
      50,
      { before },
    );
    expect(seen.map((s) => s.path)).toEqual(['/api/v3/market/history-candles']);
    expect(seen[0]?.params.get('endTime')).toBe(String(before - 1 + M15));
    expect(page.map((k) => k.ts)).toEqual(SERIES.slice(450, 500));
  });

  test('before not on a bar boundary: the bar that opened before it (not yet closed) is included', async () => {
    stubFetch(bitgetUpstream);
    const open = SERIES[500] as number;
    const page = await new BitgetPublicMarketClient().getCandles(
      ref,
      '15m',
      3,
      { before: open + 7 * 60_000 },
    );
    expect(page.map((k) => k.ts)).toEqual(SERIES.slice(498, 501));
  });

  test('asking for 300 bars still makes a single call returning one page of 100: no serial refills within one request (rate limits)', async () => {
    const seen = stubFetch(bitgetUpstream);
    const before = SERIES[900] as number;
    const page = await new BitgetPublicMarketClient().getCandles(
      ref,
      '15m',
      300,
      { before },
    );
    expect(seen).toHaveLength(1);
    expect(seen[0]?.params.get('limit')).toBe('100');
    expect(page.map((k) => k.ts)).toEqual(SERIES.slice(800, 900));
  });

  test('daily bars give only 90 per page (90-day window): a short page is not the end; keep paging by cursor until an empty array', async () => {
    stubFetch(bitgetUpstream);
    const c = new BitgetPublicMarketClient();
    let before = (DAYS.at(-1) as number) + D1;
    const got: number[] = [];
    const sizes: number[] = [];
    for (let i = 0; i < 10; i++) {
      const page = (await c.getCandles(ref, '1D', 300, { before })).map(
        (k) => k.ts,
      );
      if (page.length === 0) break;
      sizes.push(page.length);
      got.unshift(...page);
      before = page[0] as number;
    }
    expect(sizes.length).toBeGreaterThan(4);
    expect(sizes.slice(0, -1).every((n) => n > 80 && n < 100)).toBe(true);
    expect(got).toEqual(DAYS);
  });
});
