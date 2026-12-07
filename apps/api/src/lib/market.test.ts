import { describe, expect, test } from 'bun:test';
import type { PublicMarketClient } from '@hoko/exchange-adapters';
import {
  cached,
  candlesCacheKey,
  candlesCacheTtlMs,
  fetchOptionCandles,
  fetchPerpCandles,
} from './market';

let seq = 0;
const nextKey = () => `test:cached:${seq++}`;

describe('in-flight coalescing in cached', () => {
  test('on a cache miss, concurrent calls with the same key hit upstream only once', async () => {
    const key = nextKey();
    let calls = 0;
    const fn = async () => {
      calls += 1;
      await Bun.sleep(20);
      return 'v1';
    };

    const results = await Promise.all(
      Array.from({ length: 50 }, () => cached(key, 10_000, fn)),
    );

    expect(calls).toBe(1);
    expect(results).toEqual(Array.from({ length: 50 }, () => 'v1'));
  });

  test('different keys run separately and are not coalesced', async () => {
    let calls = 0;
    const fn = async () => {
      calls += 1;
      await Bun.sleep(5);
      return calls;
    };

    await Promise.all([
      cached(nextKey(), 10_000, fn),
      cached(nextKey(), 10_000, fn),
    ]);

    expect(calls).toBe(2);
  });

  test('later calls within the TTL read the cache without hitting upstream', async () => {
    const key = nextKey();
    let calls = 0;
    const fn = async () => {
      calls += 1;
      return 'v1';
    };

    expect(await cached(key, 10_000, fn)).toBe('v1');
    expect(await cached(key, 10_000, fn)).toBe('v1');
    expect(calls).toBe(1);
  });

  test('hits upstream again after the TTL expires', async () => {
    const key = nextKey();
    let calls = 0;
    const fn = async () => {
      calls += 1;
      return `v${calls}`;
    };

    expect(await cached(key, 5, fn)).toBe('v1');
    await Bun.sleep(20);
    expect(await cached(key, 5, fn)).toBe('v2');
    expect(calls).toBe(2);
  });

  test('an upstream failure is not cached; coalesced waiters share the same failure', async () => {
    const key = nextKey();
    let calls = 0;
    const fn = async () => {
      calls += 1;
      await Bun.sleep(10);
      throw new Error('upstream down');
    };

    const settled = await Promise.allSettled([
      cached(key, 10_000, fn),
      cached(key, 10_000, fn),
      cached(key, 10_000, fn),
    ]);

    expect(calls).toBe(1);
    expect(settled.map((s) => s.status)).toEqual([
      'rejected',
      'rejected',
      'rejected',
    ]);
  });

  test('the next request after a failure retries normally and can succeed', async () => {
    const key = nextKey();
    let calls = 0;
    const fn = async () => {
      calls += 1;
      if (calls === 1) throw new Error('upstream down');
      return 'v2';
    };

    await expect(cached(key, 10_000, fn)).rejects.toThrow('upstream down');
    expect(await cached(key, 10_000, fn)).toBe('v2');
    expect(calls).toBe(2);
  });
});

describe('candlesCacheTtlMs', () => {
  const H = 3_600_000;
  const D = 24 * H;
  test('always 3s without a cursor', () => {
    expect(candlesCacheTtlMs('15m', undefined, Date.now())).toBe(3_000);
  });
  test('cursor far in the past: 10 minutes', () => {
    const now = Date.UTC(2026, 8, 27, 10);
    expect(candlesCacheTtlMs('15m', now - 100 * 15 * 60_000, now)).toBe(
      600_000,
    );
  });
  test('OKX daily candles (open at UTC+8): with the cursor at UTC 00:00, the 16:00 candle from yesterday is still forming and must not be cached long', () => {
    const now = Date.UTC(2026, 8, 27, 10);
    const utcMidnight = Date.UTC(2026, 8, 27);
    expect(candlesCacheTtlMs('1D', utcMidnight, now)).toBe(3_000);
    expect(candlesCacheTtlMs('1D', utcMidnight - 8 * H - D, now)).toBe(600_000);
  });
  test('cursor equals the open of the current candle: everything before is actually closed, but the boundary is judged conservatively at 3s', () => {
    const now = Date.UTC(2026, 8, 27, 10, 7);
    const currentOpen = Date.UTC(2026, 8, 27, 10);
    expect(candlesCacheTtlMs('15m', currentOpen, now)).toBe(3_000);
  });
});

describe('candlesCacheKey / fetchPerpCandles', () => {
  const base = {
    exchange: 'bitget' as const,
    simulated: true,
    symbol: 'BTC-USDT-PERP',
    interval: '15m' as const,
    count: 300,
    before: undefined,
  };

  test('the trade-price key is byte-identical to before #1054; mark and index price each get their own segment', () => {
    const last = candlesCacheKey({ ...base, priceType: 'last' });
    const mark = candlesCacheKey({ ...base, priceType: 'mark' });
    const index = candlesCacheKey({ ...base, priceType: 'index' });
    expect(last).toBe('perp:candles:bitget:demo:BTC-USDT-PERP:15m:300:head');
    expect(new Set([last, mark, index]).size).toBe(3);
    expect(mark).toContain(':mark');
    expect(index).toContain(':index');
  });

  const calls: string[] = [];
  const row = {
    ts: 1,
    open: '1',
    high: '1',
    low: '1',
    close: '1',
    volume: '0',
  };
  const client = {
    getCandles: async (_r: unknown, _i: unknown, n: number, o?: object) => {
      calls.push(`last:${n}:${JSON.stringify(o ?? null)}`);
      return [row];
    },
    getReferenceCandles: async (
      type: string,
      _r: unknown,
      _i: unknown,
      n: number,
      o?: object,
    ) => {
      calls.push(`${type}:${n}:${JSON.stringify(o ?? null)}`);
      return [row];
    },
  } as unknown as PublicMarketClient;
  const ref = { exchange: 'okx' as const, symbol: 'BTC-USDT-PERP' };

  test('dispatches by price basis, passing the cursor through unchanged', async () => {
    calls.length = 0;
    await fetchPerpCandles(client, ref, '15m', 300, undefined, 'last');
    await fetchPerpCandles(client, ref, '15m', 100, 42, 'mark');
    await fetchPerpCandles(client, ref, '15m', 100, undefined, 'index');
    expect(calls).toEqual([
      'last:300:null',
      'mark:100:{"before":42}',
      'index:100:null',
    ]);
  });

  test('errors when getReferenceCandles is missing instead of substituting trade prices', async () => {
    const { getReferenceCandles: _, ...noMark } = client as unknown as Record<
      string,
      unknown
    >;
    calls.length = 0;
    await expect(
      fetchPerpCandles(
        noMark as unknown as PublicMarketClient,
        ref,
        '15m',
        300,
        undefined,
        'mark',
      ),
    ).rejects.toThrow();
    expect(calls).toEqual([]);
  });
});

describe('option candles', () => {
  test('keys live under opt: and never equal the perp key for the same args', () => {
    const args = {
      exchange: 'okx' as const,
      simulated: false,
      symbol: 'BTC-27NOV26-80000-C',
      interval: '1H' as const,
      count: 300,
      before: undefined,
      priceType: 'mark' as const,
    };
    const opt = candlesCacheKey({ ...args, marketType: 'option' });
    expect(opt).toBe('opt:candles:mark:okx:BTC-27NOV26-80000-C:1H:300:head');
    expect(opt).not.toBe(candlesCacheKey(args));
  });

  test('passes an option ref to the adapter and dispatches by price basis', async () => {
    const seen: string[] = [];
    const row = {
      ts: 1,
      open: '1',
      high: '1',
      low: '1',
      close: '1',
      volume: '0',
    };
    const client = {
      getCandles: async (r: { marketType: string }) => {
        seen.push(`last:${r.marketType}`);
        return [row];
      },
      getReferenceCandles: async (type: string, r: { marketType: string }) => {
        seen.push(`${type}:${r.marketType}`);
        return [row];
      },
    } as unknown as PublicMarketClient;
    const ref = { exchange: 'okx' as const, symbol: 'BTC-27NOV26-80000-C' };
    await fetchOptionCandles(client, ref, '1H', 300, undefined, 'last');
    await fetchOptionCandles(client, ref, '1H', 100, 7, 'mark');
    expect(seen).toEqual(['last:option', 'mark:option']);
    const { getReferenceCandles: _, ...noMark } = client as unknown as Record<
      string,
      unknown
    >;
    await expect(
      fetchOptionCandles(
        noMark as unknown as PublicMarketClient,
        { exchange: 'deribit', symbol: 'BTC-27NOV26-80000-C' },
        '1H',
        300,
        undefined,
        'mark',
      ),
    ).rejects.toThrow();
  });
});
