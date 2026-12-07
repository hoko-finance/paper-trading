import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { act, renderHook } from '@testing-library/react';
import { setupDom } from '../../test/dom';
import {
  createPriceAlert,
  loadPriceAlerts,
  parseStoredAlerts,
  pausePriceAlert,
  priceAlertsKey,
  rearmPriceAlert,
  recordFiring,
  removeByDrawing,
  removePriceAlert,
  restorePriceAlerts,
  resumePriceAlert,
  updateLineAnchors,
  updatePriceAlert,
  usePriceAlertsStore,
  usePriceAlertsUser,
} from './store';
import { newAlert, T0 } from './test-fixtures';

setupDom();

const USER = 'did:privy:alice';
const KEY = priceAlertsKey(USER);

const stored = () => JSON.parse(localStorage.getItem(KEY) ?? '[]');
const state = () => usePriceAlertsStore.getState().alerts;

const ANCHORS = [
  { time: T0, price: '100' },
  { time: T0 + 60_000, price: '110' },
];

const SCOPE = { env: 'live', symbol: 'BTC-USDT-PERP' } as const;

const lineInput = (drawingId = 'd1') =>
  newAlert({
    target: {
      kind: 'line',
      drawingId,
      tool: 'trendline',
      anchors: ANCHORS,
      extend: { left: false, right: true },
      scale: 'linear',
    },
  });

let warn: ReturnType<typeof spyOn>;
beforeEach(() => {
  localStorage.clear();
  warn = spyOn(console, 'warn').mockImplementation(() => {});
  loadPriceAlerts(USER);
});
afterEach(() => {
  warn.mockRestore();
  loadPriceAlerts(null);
});

describe('CRUD', () => {
  test('create saves an active alert, valid under the schema', () => {
    const a = createPriceAlert(newAlert({ note: 'breakout' }), T0);
    expect(a?.status).toBe('active');
    expect(a?.createdAt).toBe(T0);
    expect(stored()).toEqual([a]);
    expect(state()).toEqual([a!]);
  });

  test('create refuses input the schema rejects, and saves nothing', () => {
    const bad = createPriceAlert(
      newAlert({ target: { kind: 'price', price: '-1' } }),
    );
    expect(bad).toBeUndefined();
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  test('signed out: nothing is created', () => {
    loadPriceAlerts(null);
    expect(createPriceAlert(newAlert())).toBeUndefined();
  });

  test('update changes the editable fields; an empty note clears it', () => {
    const a = createPriceAlert(newAlert({ note: 'x' }))!;
    expect(updatePriceAlert(a.id, { condition: 'crossUp', note: '' })).toBe(
      true,
    );
    const [u] = stored();
    expect(u.condition).toBe('crossUp');
    expect('note' in u).toBe(false);
    expect(u.id).toBe(a.id);
  });

  test('update refuses a patch that breaks the schema', () => {
    const a = createPriceAlert(newAlert())!;
    expect(
      updatePriceAlert(a.id, {
        frequency: { kind: 'every', cooldownSec: 0 },
      }),
    ).toBe(false);
    expect(stored()[0].frequency).toEqual({ kind: 'once' });
  });

  test('pause / resume / re-arm follow the status they apply to', () => {
    const a = createPriceAlert(newAlert())!;
    expect(resumePriceAlert(a.id)).toBe(false);
    expect(pausePriceAlert(a.id)).toBe(true);
    expect(stored()[0].status).toBe('paused');
    expect(rearmPriceAlert(a.id)).toBe(false);
    expect(resumePriceAlert(a.id)).toBe(true);
    expect(stored()[0].status).toBe('active');

    recordFiring({
      ...a,
      status: 'triggered',
      triggeredAt: T0 + 5,
      lastTriggeredAt: T0 + 5,
    });
    expect(stored()[0].status).toBe('triggered');
    expect(rearmPriceAlert(a.id)).toBe(true);
    const [r] = stored();
    expect(r.status).toBe('active');
    expect('triggeredAt' in r).toBe(false);
    expect(r.lastTriggeredAt).toBe(T0 + 5);
  });

  test('remove', () => {
    const a = createPriceAlert(newAlert())!;
    const b = createPriceAlert(newAlert({ symbol: 'ETH-USDT-PERP' }))!;
    expect(removePriceAlert(a.id)).toBe(true);
    expect(removePriceAlert(a.id)).toBe(false);
    expect(stored().map((x: { id: string }) => x.id)).toEqual([b.id]);
  });
});

describe('drawing alerts (for #2023)', () => {
  test('updateLineAnchors moves every alert on that drawing, only that one', () => {
    const a = createPriceAlert(lineInput('d1'))!;
    const b = createPriceAlert({ ...lineInput('d1'), condition: 'crossUp' })!;
    const other = createPriceAlert(lineInput('d2'))!;
    const anchors = [
      { time: T0, price: '200' },
      { time: T0 + 60_000, price: '210' },
    ];
    expect(updateLineAnchors(SCOPE, 'd1', anchors, { scale: 'log' })).toBe(
      true,
    );
    const byId = new Map(
      stored().map((x: { id: string }) => [x.id, x] as const),
    );
    for (const id of [a.id, b.id]) {
      const t = (byId.get(id) as { target: unknown }).target as {
        anchors: unknown;
        scale: string;
      };
      expect(t.anchors).toEqual(anchors);
      expect(t.scale).toBe('log');
    }
    expect(
      (byId.get(other.id) as { target: { anchors: unknown } }).target.anchors,
    ).toEqual(ANCHORS);
  });

  test('a geometry the schema rejects leaves the alerts on the old line', () => {
    createPriceAlert(lineInput('d1'));
    const before = stored();
    expect(
      updateLineAnchors(SCOPE, 'd1', [
        { time: T0, price: '1' },
        { time: T0, price: '2' },
      ]),
    ).toBe(false);
    expect(stored()).toEqual(before);
  });

  test('same drawing id on another contract or env is another line', () => {
    const eth = createPriceAlert({
      ...lineInput('d1'),
      symbol: 'ETH-USDT-PERP',
    })!;
    const demo = createPriceAlert({ ...lineInput('d1'), env: 'demo' })!;
    const mine = createPriceAlert(lineInput('d1'))!;
    const moved = [
      { time: T0, price: '300' },
      { time: T0 + 60_000, price: '310' },
    ];
    expect(updateLineAnchors(SCOPE, 'd1', moved)).toBe(true);
    const anchorsOf = (id: string) =>
      (
        stored().find((x: { id: string }) => x.id === id) as {
          target: { anchors: unknown };
        }
      ).target.anchors;
    expect(anchorsOf(mine.id)).toEqual(moved);
    expect(anchorsOf(eth.id)).toEqual(ANCHORS);
    expect(anchorsOf(demo.id)).toEqual(ANCHORS);
    expect(removeByDrawing(SCOPE, 'd1')).toHaveLength(1);
    expect(stored().map((x: { id: string }) => x.id)).toEqual([
      eth.id,
      demo.id,
    ]);
  });

  test('restorePriceAlerts puts removed alerts back as they were, once', () => {
    const a = createPriceAlert(lineInput('d1'))!;
    expect(pausePriceAlert(a.id)).toBe(true);
    const removed = removeByDrawing(SCOPE, 'd1');
    expect(stored()).toEqual([]);
    expect(restorePriceAlerts(removed)).toBe(1);
    expect(stored()).toEqual(removed);
    expect(stored()[0].status).toBe('paused');
    expect(restorePriceAlerts(removed)).toBe(0);
  });

  test('an unchanged geometry is not a write', () => {
    createPriceAlert(lineInput('d1'));
    expect(updateLineAnchors(SCOPE, 'd1', ANCHORS)).toBe(false);
  });

  test('removeByDrawing deletes that drawing’s alerts and says how many', () => {
    createPriceAlert(lineInput('d1'));
    createPriceAlert(lineInput('d1'));
    const keep = createPriceAlert(lineInput('d2'))!;
    const price = createPriceAlert(newAlert())!;
    expect(removeByDrawing(SCOPE, 'd1')).toHaveLength(2);
    expect(removeByDrawing(SCOPE, 'd1')).toEqual([]);
    expect(stored().map((x: { id: string }) => x.id)).toEqual([
      keep.id,
      price.id,
    ]);
  });
});

describe('validation of stored data', () => {
  test('bad records are dropped and logged, good ones kept', () => {
    const good = createPriceAlert(newAlert())!;
    localStorage.setItem(
      KEY,
      JSON.stringify([
        good,
        { ...good, id: 'not-a-uuid' },
        { hello: 1 },
        { ...good, extra: true },
        good,
      ]),
    );
    loadPriceAlerts(USER);
    expect(state()).toEqual([good]);
    expect(warn).toHaveBeenCalled();
  });

  test('a value that is not a JSON list loads as empty, without throwing', () => {
    expect(parseStoredAlerts('{oops')).toEqual([]);
    expect(parseStoredAlerts('{"a":1}')).toEqual([]);
    expect(parseStoredAlerts(null)).toEqual([]);
  });

  test('writing on top of a bad stored value rewrites it clean', () => {
    localStorage.setItem(KEY, '[{"broken":true}]');
    const a = createPriceAlert(newAlert())!;
    expect(stored()).toEqual([a]);
  });
});

describe('per user and across tabs', () => {
  test('alerts are kept per user', () => {
    createPriceAlert(newAlert());
    loadPriceAlerts('did:privy:bob');
    expect(state()).toEqual([]);
    createPriceAlert(newAlert({ symbol: 'ETH-USDT-PERP' }));
    loadPriceAlerts(USER);
    expect(state().map((a) => a.symbol)).toEqual(['BTC-USDT-PERP']);
  });

  test('a write in another tab reaches this one through the storage event', () => {
    loadPriceAlerts(null);
    const { unmount } = renderHook(() => usePriceAlertsUser(USER));
    expect(state()).toEqual([]);
    const other = {
      ...newAlert(),
      id: '00000000-0000-4000-8000-00000000000a',
      status: 'active',
      createdAt: T0,
    };
    localStorage.setItem(KEY, JSON.stringify([other]));
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: KEY }));
    });
    expect(state().map((a) => a.id)).toEqual([other.id]);
    act(() => {
      window.dispatchEvent(
        new StorageEvent('storage', { key: priceAlertsKey('x') }),
      );
    });
    expect(state()).toHaveLength(1);
    unmount();
    expect(usePriceAlertsStore.getState().userId).toBeNull();
  });

  test('a write starts from the stored list, not this tab’s stale copy', () => {
    const mine = createPriceAlert(newAlert())!;
    const theirs = {
      ...newAlert({ symbol: 'ETH-USDT-PERP' }),
      id: '00000000-0000-4000-8000-00000000000b',
      status: 'active',
      createdAt: T0,
    };
    localStorage.setItem(KEY, JSON.stringify([mine, theirs]));
    pausePriceAlert(mine.id);
    expect(stored().map((x: { id: string }) => x.id)).toEqual([
      mine.id,
      theirs.id,
    ]);
  });
});

describe('recordFiring', () => {
  test('saves only the firing’s fields onto the stored record', () => {
    const a = createPriceAlert(newAlert())!;
    updatePriceAlert(a.id, { note: 'edited' });
    expect(
      recordFiring({
        ...a,
        status: 'triggered',
        triggeredAt: T0 + 1,
        lastTriggeredAt: T0 + 1,
      }),
    ).toBe(true);
    const [r] = stored();
    expect(r.status).toBe('triggered');
    expect(r.note).toBe('edited');
  });

  test('a paused or deleted alert stays as the user left it', () => {
    const a = createPriceAlert(newAlert())!;
    pausePriceAlert(a.id);
    const fired = { ...a, lastTriggeredAt: T0 + 1 };
    expect(recordFiring(fired)).toBe(false);
    expect(stored()[0].status).toBe('paused');
    removePriceAlert(a.id);
    expect(recordFiring(fired)).toBe(false);
    expect(stored()).toEqual([]);
  });
});
