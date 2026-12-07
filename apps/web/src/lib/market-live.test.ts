import { afterEach, describe, expect, test } from 'bun:test';
import { useMarketStore } from '@/stores/market';
import {
  optionQuotesLive,
  REST_FALLBACK_MS,
  restInterval,
  shouldBlankLiveTable,
} from './market-live';

const FAST = 2_000;
const MAX_AGE = 6_000;

function push(channel: string): void {
  useMarketStore.getState().applyBatch({
    tickers: [],
    optionQuotes: [],
    books: [],
    channels: [channel],
  });
}

const realNow = Date.now;
afterEach(() => {
  Date.now = realNow;
});

describe('restInterval tier switching', () => {
  test('slows down when the channel is fresh, back to normal speed when it starves', () => {
    let now = 1_000_000;
    Date.now = () => now;
    const ch = 'md:ticker:test:live:A';
    push(ch);
    const next = restInterval([ch], MAX_AGE, FAST);

    expect(next()).toBe(REST_FALLBACK_MS);
    now += MAX_AGE + 1_000;
    expect(next()).toBe(FAST);
  });

  test('the fast tier lives at least one full period of its own and is not flipped back to slow by the next frame', () => {
    let now = 2_000_000;
    Date.now = () => now;
    const ch = 'md:ticker:test:live:B';
    push(ch);
    const next = restInterval([ch], MAX_AGE, FAST);
    expect(next()).toBe(REST_FALLBACK_MS);

    now += MAX_AGE + 500;
    expect(next()).toBe(FAST);

    now += 500;
    push(ch);
    expect(next()).toBe(FAST);

    now += FAST;
    expect(next()).toBe(REST_FALLBACK_MS);
  });

  test('the slow tier need not run its full 30s: back to fast as soon as WS drops', () => {
    let now = 3_000_000;
    Date.now = () => now;
    const ch = 'md:ticker:test:live:C';
    push(ch);
    const next = restInterval([ch], MAX_AGE, FAST);
    expect(next()).toBe(REST_FALLBACK_MS);

    now += MAX_AGE + 1;
    expect(next()).toBe(FAST);
  });
});

describe('shouldBlankLiveTable: whether to replace the whole table when REST fails', () => {
  const ok = { failed: false, liveFromWs: true, hasSnapshot: true };

  test('never replaced without a failure (with or without WS)', () => {
    expect(shouldBlankLiveTable(ok)).toBe(false);
    expect(shouldBlankLiveTable({ ...ok, liveFromWs: false })).toBe(false);
  });

  test('book levels from REST only (OKX): failing means a frozen stale depth, replace the whole block', () => {
    expect(
      shouldBlankLiveTable({
        failed: true,
        liveFromWs: false,
        hasSnapshot: true,
      }),
    ).toBe(true);
  });

  test('book levels via WS (Bitget): the connection is still alive, do not wipe the real book', () => {
    expect(
      shouldBlankLiveTable({
        failed: true,
        liveFromWs: true,
        hasSnapshot: true,
      }),
    ).toBe(false);
  });

  test('never succeeded once: however fresh WS is, the whole panel cannot be drawn (funding rate etc. only come from REST)', () => {
    expect(
      shouldBlankLiveTable({
        failed: true,
        liveFromWs: true,
        hasSnapshot: false,
      }),
    ).toBe(true);
  });
});

describe('optionQuotesLive: whether the option chain counts as "live"', () => {
  test('the two measured extremes: whole chain fresh = live, none fresh = dead', () => {
    expect(optionQuotesLive(80, 80)).toBe(true);
    expect(optionQuotesLive(0, 80)).toBe(false);
  });

  test('live only above half — exactly half does not count (must not count as live while subscriptions are still spreading)', () => {
    expect(optionQuotesLive(40, 80)).toBe(false);
    expect(optionQuotesLive(41, 80)).toBe(true);
  });

  test('an empty chain is not live: saying "live" with no instruments would swallow the whole error hint', () => {
    expect(optionQuotesLive(0, 0)).toBe(false);
  });
});

describe('perp book and option chain share the same check', () => {
  const cases = [
    { failed: true, liveFromWs: false, hasSnapshot: true },
    { failed: true, liveFromWs: true, hasSnapshot: true },
    { failed: true, liveFromWs: true, hasSnapshot: false },
    { failed: false, liveFromWs: false, hasSnapshot: false },
  ];
  test('each of the four input combinations has exactly one answer', () => {
    expect(cases.map(shouldBlankLiveTable)).toEqual([true, false, true, false]);
  });
});
