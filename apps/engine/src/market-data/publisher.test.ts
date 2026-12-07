import { describe, expect, test } from 'bun:test';
import type { ConnectionStatus, Subscription } from '@hoko/exchange-adapters';
import {
  admitDemand,
  candleStatusAlerter,
  type DynamicFeed,
  demandBucket,
  MarketDataPublisher,
  parseDemand,
  parseDemandWeight,
} from './publisher';

describe('parseDemand: demand key → upstream subscription descriptor', () => {
  test('ticker: perp/spot market type from the symbol suffix', () => {
    expect(parseDemand('ticker:okx:live:DOGE-USDT-PERP')).toEqual({
      kind: 'ticker',
      env: 'live',
      ref: { exchange: 'okx', marketType: 'perp', symbol: 'DOGE-USDT-PERP' },
    });
    expect(parseDemand('ticker:okx:live:BTC-USDT')).toEqual({
      kind: 'ticker',
      env: 'live',
      ref: { exchange: 'okx', marketType: 'spot', symbol: 'BTC-USDT' },
    });
  });

  test('book: option symbols (…-C/-P) are recognized as option, including the USDT-margined underscore family', () => {
    expect(parseDemand('book:okx:live:BTC-27MAR26-70000-C')).toEqual({
      kind: 'book',
      env: 'live',
      ref: {
        exchange: 'okx',
        marketType: 'option',
        symbol: 'BTC-27MAR26-70000-C',
      },
    });
    expect(parseDemand('book:deribit:demo:BTC_USDC-27MAR26-70000-P')).toEqual({
      kind: 'book',
      env: 'demo',
      ref: {
        exchange: 'deribit',
        marketType: 'option',
        symbol: 'BTC_USDC-27MAR26-70000-P',
      },
    });
  });

  test('option: underlying enum + numeric expiryTs validation', () => {
    expect(parseDemand('option:okx:live:BTC:1774944000000')).toEqual({
      kind: 'option',
      env: 'live',
      exchange: 'okx',
      underlying: 'BTC',
      expiryTs: 1774944000000,
    });
    expect(parseDemand('option:okx:demo:ETH:1774944000000')).toEqual({
      kind: 'option',
      env: 'demo',
      exchange: 'okx',
      underlying: 'ETH',
      expiryTs: 1774944000000,
    });
    expect(parseDemand('option:okx:live:DOGE:1774944000000')).toBeNull();
    expect(parseDemand('option:deribit:demo:SOL:1774944000000')).toEqual({
      kind: 'option',
      env: 'demo',
      exchange: 'deribit',
      underlying: 'SOL',
      expiryTs: 1774944000000,
    });
    expect(parseDemand('option:deribit:live:HYPE:1774944000000')).toMatchObject(
      { underlying: 'HYPE' },
    );
    expect(parseDemand('option:okx:live:SOL:1774944000000')).toBeNull();
    expect(parseDemand('option:deribit:live:AVAX:1774944000000')).toBeNull();
    expect(parseDemand('option:okx:live:BTC:abc')).toBeNull();
    expect(parseDemand('option:okx:live:BTC:-1')).toBeNull();
  });

  test('the environment segment is required and only live|demo is accepted (old format without it is always rejected)', () => {
    expect(parseDemand('ticker:okx:BTC-USDT-PERP')).toBeNull();
    expect(parseDemand('ticker:okx:prod:BTC-USDT-PERP')).toBeNull();
    expect(parseDemand('option:okx:BTC:1774944000000')).toBeNull();
  });

  test('unsupported exchanges / unknown types / invalid symbols are always rejected', () => {
    expect(parseDemand('ticker:binance:live:BTC-USDT-PERP')).toBeNull();
    expect(parseDemand('candles:okx:live:BTC-USDT')).toBeNull();
    expect(parseDemand('book:okx:live:')).toBeNull();
    expect(parseDemand(`ticker:okx:live:${'A'.repeat(65)}`)).toBeNull();
  });

  test('candle: interval is the last segment, only candleInterval literals, perps only', () => {
    expect(parseDemand('candle:bitget:demo:BTC-USDT-PERP:15m')).toEqual({
      kind: 'candle',
      env: 'demo',
      ref: { exchange: 'bitget', marketType: 'perp', symbol: 'BTC-USDT-PERP' },
      interval: '15m',
    });
    expect(parseDemand('candle:okx:live:ETH-USDT-PERP:1D')).toMatchObject({
      interval: '1D',
    });
    expect(parseDemand('candle:okx:live:BTC-USDT-PERP:1h')).toBeNull();
    expect(parseDemand('candle:okx:live:BTC-USDT-PERP')).toBeNull();
    expect(parseDemand('candle:okx:live:BTC-USDT:1m')).toBeNull();
    expect(parseDemand('candle:okx:prod:BTC-USDT-PERP:1m')).toBeNull();
  });

  test('perp symbols are strictly validated against the perpSymbol shape; a bare -PERP suffix is rejected', () => {
    for (const bad of ['-PERP', 'BTC-PERP', 'btc-usdt-PERP', 'BTC--PERP']) {
      expect(parseDemand(`candle:bitget:live:${bad}:1m`)).toBeNull();
      expect(parseDemand(`ticker:bitget:live:${bad}`)).toBeNull();
      expect(parseDemand(`book:okx:demo:${bad}`)).toBeNull();
    }
    expect(parseDemand('ticker:okx:live:BTC-USDT')).not.toBeNull();
    expect(parseDemand('book:okx:live:BTC-27MAR26-70000-C')).not.toBeNull();
  });
});

type PumpAccess = {
  resilientPump<T>(
    create: () => Subscription<T>,
    label: string,
    onValue: (value: T) => Promise<void> | void,
  ): () => void;
};

function once<T>(value: T): Subscription<T> {
  let sent = false;
  return {
    [Symbol.asyncIterator]() {
      return {
        next: () => {
          if (sent) return new Promise<IteratorResult<T>>(() => {});
          sent = true;
          return Promise.resolve({ done: false, value });
        },
      };
    },
    unsubscribe() {},
  };
}

describe('warnOverBudget: debounce of the budget-full warn (#654 review)', () => {
  interface WarnAccess {
    warnOverBudget(bucket: string, used: number, rejected: number): void;
    overBudgetLogged: Map<string, { line: string; at: number }>;
  }

  function capture(run: (warns: string[]) => void): void {
    const warns: string[] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warns.push(args.map(String).join(' '));
    };
    try {
      run(warns);
    } finally {
      console.warn = origWarn;
    }
  }

  test('same bucket and content logs one line per minute; logs again immediately when used/rejected counts change', () => {
    capture((warns) => {
      const pub = new MarketDataPublisher() as unknown as WarnAccess;
      pub.warnOverBudget('okx:live', 200, 3);
      pub.warnOverBudget('okx:live', 200, 3);
      pub.warnOverBudget('okx:live', 200, 3);
      expect(warns).toHaveLength(1);
      expect(warns[0]).toContain('okx:live (200/200, 3 keys not started)');
      pub.warnOverBudget('okx:live', 200, 5);
      expect(warns).toHaveLength(2);
      expect(warns[1]).toContain('5 keys not started');
    });
  });

  test('content unchanged but over a minute since the last → logs again (long saturation still has a heartbeat)', () => {
    capture((warns) => {
      const pub = new MarketDataPublisher() as unknown as WarnAccess;
      pub.warnOverBudget('okx:demo', 40, 1);
      const prev = pub.overBudgetLogged.get('okx:demo');
      if (!prev) throw new Error('expected logged entry');
      prev.at -= 61_000;
      pub.warnOverBudget('okx:demo', 40, 1);
      expect(warns).toHaveLength(2);
    });
  });

  test('different buckets are debounced independently', () => {
    capture((warns) => {
      const pub = new MarketDataPublisher() as unknown as WarnAccess;
      pub.warnOverBudget('okx:live', 200, 1);
      pub.warnOverBudget('bitget:live', 200, 1);
      expect(warns).toHaveLength(2);
    });
  });
});

describe('resilientPump (#615)', () => {
  test('a synchronous throw on the first create no longer reaches the caller; after backoff it rebuilds and yields values as usual', async () => {
    const pump = new MarketDataPublisher() as unknown as PumpAccess;
    const errors: string[] = [];
    const origError = console.error;
    console.error = (...args: unknown[]) => {
      errors.push(args.map(String).join(' '));
    };
    let calls = 0;
    const got: number[] = [];
    let stop: () => void = () => {};
    try {
      expect(() => {
        stop = pump.resilientPump<number>(
          () => {
            calls += 1;
            if (calls === 1) throw new Error('invalid perp symbol: -PERP');
            return once(42);
          },
          'test:feed',
          (v) => {
            got.push(v);
          },
        );
      }).not.toThrow();
      const deadline = Date.now() + 3_000;
      while (got.length === 0 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 50));
      }
      expect(got).toEqual([42]);
      expect(calls).toBe(2);
      expect(errors.some((e) => e.includes('subscribe failed test:feed'))).toBe(
        true,
      );
    } finally {
      stop();
      console.error = origError;
    }
  });
});

describe('candleStatusAlerter (#632)', () => {
  test('one fault alerts once: flipping degraded ↔ disconnected during backoff does not re-alert; only a new disconnect after recovery does', () => {
    const errors: string[] = [];
    const warns: string[] = [];
    const origError = console.error;
    const origWarn = console.warn;
    console.error = (...args: unknown[]) => {
      errors.push(args.map(String).join(' '));
    };
    console.warn = (...args: unknown[]) => {
      warns.push(args.map(String).join(' '));
    };
    try {
      const onStatus = candleStatusAlerter('okx:live');
      const at = (state: ConnectionStatus['state'], since: number) =>
        onStatus({ state, since });
      at('connecting', 0);
      at('connected', 1_000);
      expect(errors).toEqual([]);
      at('degraded', 2_000);
      expect(errors).toEqual([]);
      at('disconnected', 5_000);
      at('degraded', 6_000);
      at('disconnected', 7_000);
      at('degraded', 8_000);
      at('disconnected', 9_000);
      expect(errors.length).toBe(1);
      expect(errors[0]).toContain('[ALERT][publisher] okx:live candle ws');
      at('connected', 65_000);
      expect(warns.some((w) => w.includes('recovered after 60s'))).toBe(true);
      at('disconnected', 70_000);
      expect(errors.length).toBe(2);
    } finally {
      console.error = origError;
      console.warn = origWarn;
    }
  });
});

describe('admitDemand: dynamic feed budget bucketed by exchange × environment (#642)', () => {
  const ticker = (ex: string, env: string, i: number) =>
    `ticker:${ex}:${env}:X${i}-USDT-PERP`;
  const keys = (ex: string, env: string, n: number, from = 0) =>
    Array.from({ length: n }, (_, i) => ticker(ex, env, from + i));
  const starter = () => {
    const started: string[] = [];
    return {
      started,
      start: (key: string) => {
        started.push(key);
        return () => {};
      },
    };
  };

  test('once okx:live is full, new keys for bitget:live and okx:demo still start; a full bucket skips only that bucket', () => {
    const feeds = new Map<string, DynamicFeed>();
    const { started, start } = starter();
    const demanded = [
      ...keys('okx', 'live', 205),
      ticker('bitget', 'live', 0),
      ticker('okx', 'demo', 0),
    ];
    const { used, over } = admitDemand(demanded, feeds, new Set(), start);
    expect(used.get('okx:live')).toBe(200);
    expect(over.get('okx:live')).toBe(5);
    expect(started).toContain(ticker('bitget', 'live', 0));
    expect(started).toContain(ticker('okx', 'demo', 0));
    expect(feeds.size).toBe(202);
  });

  test('demo is 40 per exchange; running feeds count as used and are not restarted next round', () => {
    const feeds = new Map<string, DynamicFeed>();
    const first = starter();
    admitDemand(keys('okx', 'demo', 30), feeds, new Set(), first.start);
    const second = starter();
    const { used, over } = admitDemand(
      keys('okx', 'demo', 50),
      feeds,
      new Set(),
      second.start,
    );
    expect(second.started.length).toBe(10);
    expect(used.get('okx:demo')).toBe(40);
    expect(over.get('okx:demo')).toBe(10);
  });

  test('placeholders without an upstream use no budget: unrecognized keys, keys that fail to start', () => {
    const feeds = new Map<string, DynamicFeed>();
    const junk = Array.from({ length: 300 }, (_, i) =>
      ticker('zzz', 'live', i),
    );
    const origWarn = console.warn;
    const origError = console.error;
    console.warn = () => {};
    console.error = () => {};
    try {
      admitDemand(junk, feeds, new Set(), starter().start);
      admitDemand(keys('okx', 'live', 300, 1000), feeds, new Set(), () => {
        throw new Error('invalid perp symbol');
      });
      expect(feeds.size).toBe(600);
      expect([...feeds.values()].every((f) => f.bucket === null)).toBe(true);
      const { started, start } = starter();
      const { over } = admitDemand(
        keys('okx', 'live', 200),
        feeds,
        new Set(),
        start,
      );
      expect(started.length).toBe(200);
      expect(over.size).toBe(0);
    } finally {
      console.warn = origWarn;
      console.error = origError;
    }
  });

  test('always-on channels are skipped; demandBucket resolves the exchange for both option and contract forms', () => {
    const feeds = new Map<string, DynamicFeed>();
    const { started, start } = starter();
    const core = ticker('okx', 'live', 0);
    admitDemand([core], feeds, new Set([core]), start);
    expect(started).toEqual([]);
    expect(demandBucket('option:deribit:demo:BTC:1790000000000')).toBe(
      'deribit:demo',
    );
    expect(demandBucket('candle:okx:live:BTC-USDT-PERP:1m')).toBe('okx:live');
    expect(demandBucket('ticker:zzz:live:X')).toBeNull();
  });
});

describe('demand key weight (#644)', () => {
  test('parseDemandWeight: positive integers used as is, everything else (old values, null after expiry, junk) counts as 1', () => {
    expect(parseDemandWeight('3')).toBe(3);
    expect(parseDemandWeight('1')).toBe(1);
    for (const raw of [null, undefined, '', 'abc', '0', '-2', '1.5', '1e400']) {
      expect(parseDemandWeight(raw)).toBe(1);
    }
  });

  test('bucket with 1 slot left: within a round the new key with more viewers is admitted first, regardless of input (SCAN) order', () => {
    const feeds = new Map<string, DynamicFeed>();
    const fill = Array.from(
      { length: 39 },
      (_, i) => `ticker:okx:demo:F${i}-USDT-PERP`,
    );
    admitDemand(fill, feeds, new Set(), () => () => {});
    const lone = 'ticker:okx:demo:LONE-USDT-PERP';
    const hot = 'ticker:okx:demo:HOT-USDT-PERP';
    const weights = new Map([
      [lone, 1],
      [hot, 3],
    ]);
    const started: string[] = [];
    const { over } = admitDemand(
      [lone, hot],
      feeds,
      new Set(),
      (key) => {
        started.push(key);
        return () => {};
      },
      { weightOf: (key) => weights.get(key) ?? 1 },
    );
    expect(started).toEqual([hot]);
    expect(over.get('okx:demo')).toBe(1);
  });

  test('equal weights keep input order (sorting does not shuffle the SCAN order)', () => {
    const feeds = new Map<string, DynamicFeed>();
    const keys = ['a', 'b', 'c'].map((s) => `ticker:okx:live:${s}-USDT-PERP`);
    const started: string[] = [];
    admitDemand(keys, feeds, new Set(), (key) => {
      started.push(key);
      return () => {};
    });
    expect(started).toEqual(keys);
  });
});

describe('admitDemand: evicts by viewer count when the budget is full (#645)', () => {
  const MIN = 60_000;
  const HOUR = 60 * MIN;
  const demo = (name: string) => `ticker:okx:demo:${name}-USDT-PERP`;
  const fullBucket = (t0: number) => {
    const feeds = new Map<string, DynamicFeed>();
    const stopped: string[] = [];
    const fill = Array.from({ length: 40 }, (_, i) => demo(`F${i}`));
    admitDemand(
      fill,
      feeds,
      new Set(),
      (key) => () => {
        stopped.push(key);
      },
      { now: t0 },
    );
    return { feeds, stopped, fill };
  };
  const noopStart = () => () => {};

  test('newcomer has strictly more viewers and the incumbent is past the minimum lifetime → yields; not past it / equal viewers → does not yield', () => {
    const { feeds, stopped, fill } = fullBucket(0);
    const first = fill[0] as string;
    const weights = new Map<string, number>([[demo('HOT'), 3]]);
    const weightOf = (k: string) => weights.get(k) ?? 1;

    let r = admitDemand([demo('HOT')], feeds, new Set(), noopStart, {
      weightOf,
      now: 4 * MIN,
      evictions: new Map(),
    });
    expect(r.evicted).toEqual([]);
    expect(r.over.get('okx:demo')).toBe(1);

    r = admitDemand([demo('LONE')], feeds, new Set(), noopStart, {
      weightOf,
      now: 10 * MIN,
      evictions: new Map(),
    });
    expect(r.evicted).toEqual([]);

    r = admitDemand([demo('HOT')], feeds, new Set(), noopStart, {
      weightOf,
      now: 10 * MIN,
      evictions: new Map(),
    });
    expect(r.evicted.length).toBe(1);
    expect(r.evicted[0]).toMatchObject({
      bucket: 'okx:demo',
      evicted: first,
      evictedWeight: 1,
      evictedAgeMs: 10 * MIN,
      by: demo('HOT'),
      byWeight: 3,
    });
    expect(stopped).toEqual([first]);
    expect(feeds.has(demo('HOT'))).toBe(true);
    expect(feeds.has(first)).toBe(false);
    expect(feeds.size).toBe(40);
  });

  test('no flapping across rounds: an evicted key coming back next round cannot squeeze back in without enough viewers', () => {
    const { feeds, fill } = fullBucket(0);
    const weights = new Map<string, number>([[demo('HOT'), 3]]);
    const weightOf = (k: string) => weights.get(k) ?? 1;
    const evictions = new Map<string, number[]>();
    const all = [...fill, demo('HOT')];
    let total = 0;
    for (let round = 0; round < 50; round++) {
      const r = admitDemand(all, feeds, new Set(), noopStart, {
        weightOf,
        now: 10 * MIN + round * 5_000,
        evictions,
      });
      total += r.evicted.length;
    }
    expect(total).toBe(1);
    expect(feeds.has(demo('HOT'))).toBe(true);
  });

  test('a newcomer without an upstream (noop) evicts no one', () => {
    const { feeds, stopped } = fullBucket(0);
    const origError = console.error;
    console.error = () => {};
    try {
      const r = admitDemand(
        [demo('HOT')],
        feeds,
        new Set(),
        () => {
          throw new Error('cannot start');
        },
        {
          weightOf: (k) => (k === demo('HOT') ? 5 : 1),
          now: 10 * MIN,
          evictions: new Map(),
        },
      );
      expect(r.evicted).toEqual([]);
      expect(stopped).toEqual([]);
      expect(feeds.get(demo('HOT'))?.bucket).toBeNull();
    } finally {
      console.error = origError;
    }
  });

  test('cap of 60 per bucket per hour: past the cap only over_budget is counted; recovers after the window rolls', () => {
    const feeds = new Map<string, DynamicFeed>();
    const fill = Array.from(
      { length: 200 },
      (_, i) => `ticker:okx:live:F${i}-USDT-PERP`,
    );
    admitDemand(fill, feeds, new Set(), noopStart, { now: 0 });
    const hot = Array.from(
      { length: 70 },
      (_, i) => `ticker:okx:live:H${i}-USDT-PERP`,
    );
    const weightOf = (k: string) => (k.includes(':H') ? 2 : 1);
    const evictions = new Map<string, number[]>();

    let r = admitDemand(hot, feeds, new Set(), noopStart, {
      weightOf,
      now: 10 * MIN,
      evictions,
    });
    expect(r.evicted.length).toBe(60);
    expect(r.over.get('okx:live')).toBe(10);

    r = admitDemand(hot, feeds, new Set(), noopStart, {
      weightOf,
      now: 30 * MIN,
      evictions,
    });
    expect(r.evicted.length).toBe(0);
    expect(r.over.get('okx:live')).toBe(10);

    r = admitDemand(hot, feeds, new Set(), noopStart, {
      weightOf,
      now: 10 * MIN + HOUR,
      evictions,
    });
    expect(r.evicted.length).toBe(10);
    expect(r.over.size).toBe(0);
  });

  test('no evictions passed = no eviction (the #644 behavior)', () => {
    const { feeds } = fullBucket(0);
    const r = admitDemand([demo('HOT')], feeds, new Set(), noopStart, {
      weightOf: () => 9,
      now: 10 * MIN,
    });
    expect(r.evicted).toEqual([]);
    expect(r.over.get('okx:demo')).toBe(1);
  });
});
