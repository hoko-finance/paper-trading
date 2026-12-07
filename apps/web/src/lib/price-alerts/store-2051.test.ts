import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import type { PriceAlert } from '@hoko/schemas';
import { setupDom } from '../../test/dom';
import {
  createPriceAlert,
  expireDuePriceAlerts,
  loadPriceAlerts,
  priceAlertsKey,
  priceAlertsV1Key,
  rearmPriceAlert,
  recordFiring,
  updatePriceAlert,
  usePriceAlertsStore,
} from './store';
import { newAlert, T0 } from './test-fixtures';

setupDom();

const USER = 'did:privy:alice';
const state = () => usePriceAlertsStore.getState().alerts;
const one = () => state()[0] as PriceAlert;

beforeEach(() => {
  localStorage.clear();
  loadPriceAlerts(USER);
});
afterEach(() => loadPriceAlerts(null));

describe('storage key v2', () => {
  test('v1 is copied over on first read, then left as it was', () => {
    loadPriceAlerts(null);
    const v1 = JSON.stringify([
      {
        ...newAlert(),
        id: '00000000-0000-4000-8000-000000000001',
        status: 'active',
        createdAt: T0,
      },
    ]);
    localStorage.setItem(priceAlertsV1Key(USER), v1);
    loadPriceAlerts(USER);
    expect(state()).toHaveLength(1);
    expect(
      JSON.parse(localStorage.getItem(priceAlertsKey(USER)) ?? '[]'),
    ).toHaveLength(1);
    expect(localStorage.getItem(priceAlertsV1Key(USER))).toBe(v1);
    createPriceAlert(newAlert({ condition: 'above' }));
    localStorage.setItem(priceAlertsV1Key(USER), '[]');
    loadPriceAlerts(USER);
    expect(state()).toHaveLength(2);
  });

  test('a new user gets no key until something is saved', () => {
    expect(localStorage.getItem(priceAlertsKey(USER))).toBeNull();
  });
});

describe('editing re-arms on a new level or condition', () => {
  test('armedAt set, the bar mark dropped, the count kept', () => {
    const a = createPriceAlert(
      newAlert({ frequency: { kind: 'perBar', timeframe: '15m' } }),
    )!;
    recordFiring({
      ...a,
      lastTriggeredAt: T0,
      triggerCount: 2,
      lastBarStart: T0,
    });
    expect(
      updatePriceAlert(
        a.id,
        { target: { kind: 'price', price: '120' } },
        T0 + 5,
      ),
    ).toBe(true);
    expect(one()).toMatchObject({ armedAt: T0 + 5, triggerCount: 2 });
    expect(one().lastBarStart).toBeUndefined();
  });

  test('a note or name alone does not re-arm; empty clears them', () => {
    const a = createPriceAlert(newAlert({ note: 'x', name: 'n' }))!;
    updatePriceAlert(a.id, { note: '', name: undefined }, T0 + 5);
    expect(one().armedAt).toBeUndefined();
    expect('note' in one()).toBe(false);
    expect('name' in one()).toBe(false);
  });

  test('a firing judged on the old level is not saved after a move', () => {
    const a = createPriceAlert(newAlert())!;
    updatePriceAlert(
      a.id,
      { target: { kind: 'price', price: '120' } },
      T0 + 10,
    );
    expect(
      recordFiring({ ...a, status: 'triggered', lastTriggeredAt: T0 + 5 }),
    ).toBe(false);
    expect(one().status).toBe('active');
  });
});

describe('end and re-enabling', () => {
  test('past its end time it expires; re-enabling waits for a later end', () => {
    const a = createPriceAlert(newAlert({ end: { kind: 'at', at: T0 } }))!;
    expect(expireDuePriceAlerts(T0 - 1)).toBe(0);
    expect(expireDuePriceAlerts(T0)).toBe(1);
    expect(one().status).toBe('expired');
    expect(rearmPriceAlert(a.id, T0 + 1)).toBe(false);
    updatePriceAlert(a.id, { end: { kind: 'at', at: T0 + 100 } });
    expect(rearmPriceAlert(a.id, T0 + 1)).toBe(true);
    expect(one()).toMatchObject({ status: 'active', armedAt: T0 + 1 });
  });

  test('re-enabling a finished alert starts the count over', () => {
    const a = createPriceAlert(
      newAlert({
        frequency: { kind: 'every', cooldownSec: 60 },
        end: { kind: 'count', count: 2 },
      }),
    )!;
    recordFiring({
      ...a,
      status: 'triggered',
      triggeredAt: T0,
      lastTriggeredAt: T0,
      triggerCount: 2,
    });
    expect(rearmPriceAlert(a.id, T0 + 1)).toBe(true);
    expect(one().triggerCount).toBeUndefined();
    expect(one().lastTriggeredAt).toBe(T0);
  });
});
