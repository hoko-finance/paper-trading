import { describe, expect, test } from 'bun:test';
import {
  alignTriggerAwayFromAnchor,
  alignTriggerToGrid,
  limitOnFillSide,
} from './perp-leg-math';

describe('tick alignment returns grid-clean numbers', () => {
  const prices = ['59890.5', '60492.7', '58918.1', '59655.7'];

  test('an on-grid price comes back as the same double, either direction', () => {
    for (const p of prices) {
      for (const up of [true, false]) {
        expect(alignTriggerToGrid(Number(p), up, 0.1)).toBe(Number(p));
      }
    }
  });

  test('other ticks: on-grid prices stay put, off-grid ones land on a clean grid value', () => {
    expect(alignTriggerToGrid(0.0065, false, 0.0005)).toBe(0.0065);
    expect(alignTriggerToGrid(1.23, true, 0.01)).toBe(1.23);
    expect(alignTriggerToGrid(60492.73, true, 0.1)).toBe(60492.8);
    expect(alignTriggerToGrid(60492.73, false, 0.1)).toBe(60492.7);
    expect(alignTriggerToGrid(60492.7, true, 0.5)).toBe(60493);
    expect(alignTriggerToGrid(58918.1, false, 0.5)).toBe(58918);
  });

  test('no tick: passes through untouched', () => {
    expect(alignTriggerToGrid(60492.73, true, 0)).toBe(60492.73);
  });

  test('away from anchor: a price landing on the anchor is still pushed one tick, and the result is clean', () => {
    expect(alignTriggerAwayFromAnchor(60492.7, 60492.7, true, 0.1)).toBe(
      60492.8,
    );
    expect(alignTriggerAwayFromAnchor(58918.1, 58918.1, false, 0.1)).toBe(
      58918,
    );
    expect(alignTriggerAwayFromAnchor(60492.7, 60000, true, 0.1)).toBe(60492.7);
  });
});

describe('limitOnFillSide (#2041)', () => {
  test('closing a long sells: at or below the trigger', () => {
    expect(limitOnFillSide('long', 37.65, 37.65)).toBe(true);
    expect(limitOnFillSide('long', 37.65, 37.6)).toBe(true);
    expect(limitOnFillSide('long', 37.65, 39.33)).toBe(false);
  });
  test('closing a short buys: at or above the trigger', () => {
    expect(limitOnFillSide('short', 100, 100.5)).toBe(true);
    expect(limitOnFillSide('short', 100, 99.5)).toBe(false);
  });
  test('binary noise on an equal pair is not "past" (#1770)', () => {
    expect(limitOnFillSide('long', 60492.7, 60492.700000000004)).toBe(true);
    expect(limitOnFillSide('short', 60492.700000000004, 60492.7)).toBe(true);
  });
});
