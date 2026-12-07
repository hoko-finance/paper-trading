import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import type { PriceAlert } from '@hoko/schemas';
import { LIVE_MARK_MAX_AGE_MS } from '@/lib/perp-live-pnl';
import { type LiveEntry, liveKey, useMarketStore } from '@/stores/market';
import { setupDom } from '../../test/dom';
import { loadFiringLog, useFiringLogStore } from './log';
import {
  type FiredPriceAlert,
  PRICE_ALERT_LATE_GAP_MS,
  PriceAlertEvaluator,
  priceAlertChannels,
  startPriceAlertRuntime,
} from './runtime';
import {
  createPriceAlert,
  loadPriceAlerts,
  priceAlertsKey,
  usePriceAlertsStore,
} from './store';
import { fakeLocks, newAlert, T0, tickerFrame } from './test-fixtures';

setupDom();

const USER = 'did:privy:alice';
const KEY = liveKey('okx', 'live', 'BTC-USDT-PERP');
const tick = () => new Promise((r) => setTimeout(r, 0));

function make(over: Parameters<typeof newAlert>[0] = {}): PriceAlert {
  const a = createPriceAlert(newAlert(over), T0);
  if (!a) throw new Error('fixture alert rejected');
  return a;
}

function entry(price: string, ts: number, at = ts) {
  return { [KEY]: { data: tickerFrame(price, ts), at } } as Record<
    string,
    LiveEntry<ReturnType<typeof tickerFrame>>
  >;
}

let warn: ReturnType<typeof spyOn>;
beforeEach(() => {
  localStorage.clear();
  warn = spyOn(console, 'warn').mockImplementation(() => {});
  loadPriceAlerts(USER);
  loadFiringLog(USER);
  useMarketStore.setState({ tickers: {} });
});
afterEach(() => {
  warn.mockRestore();
  loadPriceAlerts(null);
  loadFiringLog(null);
  useMarketStore.setState({ tickers: {} });
});

describe('priceAlertChannels', () => {
  test('one channel per exchange + env + symbol, active and WS-fed only', () => {
    const alerts = [
      make(),
      make({ condition: 'crossUp' }),
      make({ env: 'demo' }),
      make({ exchange: 'bitget' }),
      make({ exchange: 'deribit' }),
    ];
    const paused: PriceAlert = {
      ...make({ symbol: 'ETH-USDT-PERP' }),
      status: 'paused',
    };
    expect(priceAlertChannels([...alerts, paused])).toEqual([
      'md:ticker:bitget:live:BTC-USDT-PERP',
      'md:ticker:okx:demo:BTC-USDT-PERP',
      'md:ticker:okx:live:BTC-USDT-PERP',
    ]);
  });
});

describe('PriceAlertEvaluator', () => {
  test('first tick primes; crossing fires; a once alert turns triggered', () => {
    const a = make();
    const ev = new PriceAlertEvaluator();
    expect(ev.step([a], entry('99', T0 + 1000), T0 + 1000)).toEqual([]);
    const fired = ev.step([a], entry('101', T0 + 2000), T0 + 2000);
    expect(fired).toHaveLength(1);
    const f = fired[0] as FiredPriceAlert;
    expect(f.direction).toBe('up');
    expect(f.level).toBe(100);
    expect(f.price).toBe(101);
    expect(f.late).toBe(false);
    expect(f.alert.status).toBe('triggered');
    expect(f.alert.triggeredAt).toBe(T0 + 2000);
    expect(ev.step([f.alert], entry('99', T0 + 3000), T0 + 3000)).toEqual([]);
  });

  test('a stale frame is not evaluated, nor used as the previous price', () => {
    const a = make();
    const ev = new PriceAlertEvaluator();
    const now = T0 + 10 * LIVE_MARK_MAX_AGE_MS;
    expect(ev.step([a], entry('99', T0, T0), now)).toEqual([]);
    expect(ev.step([a], entry('101', now, now), now)).toEqual([]);
  });

  test('a stale frame is skipped even when it straddles the level', () => {
    const a = make();
    const ev = new PriceAlertEvaluator();
    ev.step([a], entry('99', T0, T0), T0);
    const now = T0 + LIVE_MARK_MAX_AGE_MS + 1;
    expect(ev.step([a], entry('101', T0 + 1, T0 + 1), now)).toEqual([]);
  });

  test('moved since the last tick (#2051): the next tick primes afresh', () => {
    const a = make();
    const ev = new PriceAlertEvaluator();
    ev.step([a], entry('99', T0), T0);
    const moved = {
      ...a,
      target: { kind: 'price', price: '100.5' },
      armedAt: T0 + 500,
    } as const;
    expect(ev.step([moved], entry('101', T0 + 1000), T0 + 1000)).toEqual([]);
    expect(ev.step([moved], entry('100', T0 + 2000), T0 + 2000)).toHaveLength(
      1,
    );
  });

  test('the same frame is evaluated once', () => {
    const a = make({ frequency: { kind: 'every', cooldownSec: 1 } });
    const ev = new PriceAlertEvaluator();
    ev.step([a], entry('99', T0), T0);
    const cur = entry('101', T0 + 1);
    expect(ev.step([a], cur, T0 + 1)).toHaveLength(1);
    expect(ev.step([a], cur, T0 + 5000)).toEqual([]);
  });

  test('a long gap fires flagged late', () => {
    const a = make();
    const ev = new PriceAlertEvaluator();
    ev.step([a], entry('99', T0), T0);
    const t = T0 + PRICE_ALERT_LATE_GAP_MS + 1;
    const [f] = ev.step([a], entry('101', t), t);
    expect(f?.late).toBe(true);
  });

  test('a placeholder last of 0 (OKX mark backfill) is not a price', () => {
    const a = make();
    const ev = new PriceAlertEvaluator();
    ev.step([a], entry('101', T0), T0);
    expect(ev.step([a], entry('0', T0 + 1), T0 + 1)).toEqual([]);
  });

  test('a resumed alert primes again instead of comparing with an old tick', () => {
    const a = make();
    const ev = new PriceAlertEvaluator();
    ev.step([a], entry('99', T0), T0);
    ev.step([{ ...a, status: 'paused' }], entry('105', T0 + 1), T0 + 1);
    expect(ev.step([a], entry('106', T0 + 2), T0 + 2)).toEqual([]);
  });
});

describe('startPriceAlertRuntime', () => {
  function feed(price: string, ts: number) {
    useMarketStore.getState().applyBatch({
      tickers: [{ env: 'live', data: tickerFrame(price, ts) }],
      optionQuotes: [],
      books: [],
      channels: [],
    });
  }

  test('only the tab holding the lock evaluates; the next takes over', async () => {
    const alert = make({ frequency: { kind: 'every', cooldownSec: 1 } });
    const locks = fakeLocks();
    const firedA: string[] = [];
    const firedB: string[] = [];
    const leaders: string[] = [];
    let now = Date.now();
    const stopA = startPriceAlertRuntime({
      userId: USER,
      locks,
      now: () => now,
      onFire: (f) => firedA.push(f.alert.id),
      onLeaderChange: (l) => leaders.push(`A:${l}`),
    });
    const stopB = startPriceAlertRuntime({
      userId: USER,
      locks,
      now: () => now,
      onFire: (f) => firedB.push(f.alert.id),
      onLeaderChange: (l) => leaders.push(`B:${l}`),
    });
    await tick();
    expect(leaders).toEqual(['A:true']);

    feed('99', now);
    now += 2000;
    feed('101', now);
    expect(firedA).toEqual([alert.id]);
    expect(firedB).toEqual([]);
    expect(usePriceAlertsStore.getState().alerts[0]?.lastTriggeredAt).toBe(now);

    stopA();
    await tick();
    expect(leaders).toEqual(['A:true', 'A:false', 'B:true']);
    now += 2000;
    feed('99', now);
    expect(firedA).toEqual([alert.id]);
    expect(firedB).toEqual([alert.id]);
    stopB();
  });

  test('a firing the store refuses (alert paused meanwhile) stays silent', async () => {
    const alert = make();
    const fired: string[] = [];
    let now = Date.now();
    const stop = startPriceAlertRuntime({
      userId: USER,
      locks: null,
      now: () => now,
      onFire: (f) => fired.push(f.alert.id),
    });
    await tick();
    feed('99', now);
    localStorage.setItem(
      priceAlertsKey(USER),
      JSON.stringify([{ ...alert, status: 'paused' }]),
    );
    now += 1000;
    feed('101', now);
    expect(fired).toEqual([]);
    expect(useFiringLogStore.getState().log).toEqual([]);
    stop();
  });

  test('a saved firing is logged (#2024): time, contract, price, direction', async () => {
    const alert = make();
    let now = Date.now();
    const stop = startPriceAlertRuntime({
      userId: USER,
      locks: null,
      now: () => now,
      onFire: () => {},
    });
    await tick();
    feed('99', now);
    now += 1000;
    feed('101', now);
    expect(useFiringLogStore.getState().log).toEqual([
      {
        alertId: alert.id,
        firedAt: now,
        exchange: 'okx',
        env: 'live',
        symbol: 'BTC-USDT-PERP',
        price: 101,
        direction: 'up',
      },
    ]);
    stop();
  });

  test('alerts of another user are not evaluated', async () => {
    make();
    const fired: string[] = [];
    let now = Date.now();
    const stop = startPriceAlertRuntime({
      userId: 'did:privy:bob',
      locks: null,
      now: () => now,
      onFire: (f) => fired.push(f.alert.id),
    });
    feed('99', now);
    now += 1000;
    feed('101', now);
    expect(fired).toEqual([]);
    stop();
  });
});
