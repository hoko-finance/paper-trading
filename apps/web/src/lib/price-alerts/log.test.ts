import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { setupDom } from '../../test/dom';
import {
  appendToLog,
  clearFiringLog,
  FIRING_LOG_MAX,
  type FiringLogEntry,
  firingLogKey,
  loadFiringLog,
  parseFiringLog,
  recordFiringLog,
  useFiringLogStore,
} from './log';
import { T0 } from './test-fixtures';

setupDom();

const USER = 'did:privy:alice';
const KEY = firingLogKey(USER);

function entry(i: number, over: Partial<FiringLogEntry> = {}): FiringLogEntry {
  return {
    alertId: `a${i}`,
    firedAt: T0 + i * 1000,
    exchange: 'okx',
    env: 'live',
    symbol: 'BTC-USDT-PERP',
    price: 100 + i,
    direction: 'up',
    ...over,
  };
}

const log = () => useFiringLogStore.getState().log;

beforeEach(() => {
  localStorage.clear();
  loadFiringLog(USER);
});
afterEach(() => loadFiringLog(null));

describe('appendToLog', () => {
  test('puts the newest first and keeps at most 50', () => {
    let l: FiringLogEntry[] = [];
    for (let i = 0; i < FIRING_LOG_MAX + 7; i++) l = appendToLog(l, entry(i));
    expect(FIRING_LOG_MAX).toBe(50);
    expect(l).toHaveLength(50);
    expect(l[0]?.alertId).toBe(`a${FIRING_LOG_MAX + 6}`);
    expect(l.at(-1)?.alertId).toBe('a7');
  });
});

describe('recordFiringLog', () => {
  test('stores per user and caps at 50 in storage too', () => {
    for (let i = 0; i < 60; i++) recordFiringLog(USER, entry(i));
    const stored = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    expect(stored).toHaveLength(50);
    expect(stored[0].alertId).toBe('a59');
    expect(log()).toEqual(stored);
  });

  test("another user's firing is written to their key, not shown here", () => {
    recordFiringLog('did:privy:bob', entry(1));
    expect(log()).toEqual([]);
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(
      JSON.parse(localStorage.getItem(firingLogKey('did:privy:bob')) ?? '[]'),
    ).toHaveLength(1);
  });

  test('an invalid entry is not stored', () => {
    recordFiringLog(USER, entry(1, { price: Number.NaN }));
    expect(log()).toEqual([]);
  });
});

test('clearFiringLog empties the signed-in user’s log', () => {
  recordFiringLog(USER, entry(1));
  recordFiringLog('did:privy:bob', entry(2));
  expect(clearFiringLog()).toBe(true);
  expect(log()).toEqual([]);
  expect(localStorage.getItem(KEY)).toBeNull();
  expect(localStorage.getItem(firingLogKey('did:privy:bob'))).not.toBeNull();
});

describe('parseFiringLog', () => {
  test('drops bad lines, keeps the rest, applies the cap', () => {
    const many = Array.from({ length: 55 }, (_, i) => entry(i));
    const raw = JSON.stringify([{ junk: true }, ...many]);
    const out = parseFiringLog(raw);
    expect(out).toHaveLength(50);
    expect(out[0]?.alertId).toBe('a0');
  });

  test('not JSON / not a list → empty', () => {
    expect(parseFiringLog('{')).toEqual([]);
    expect(parseFiringLog('{}')).toEqual([]);
    expect(parseFiringLog(null)).toEqual([]);
  });
});
