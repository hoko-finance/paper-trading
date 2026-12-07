import { describe, expect, test } from 'bun:test';
import {
  chipAction,
  dropIndex,
  fitChipCount,
  mergeSubsetOrder,
  moveItem,
  moveToFront,
  sameOrder,
  withStar,
} from './statusbar-watchlist';

describe('fitChipCount', () => {
  const count = (widths: number[], avail: number) =>
    fitChipCount(widths, avail, 30, 4);

  test('all fit: no room reserved for +N', () => {
    expect(count([50, 50, 50], 158)).toBe(3);
  });

  test('one px short: +N needs its room, so the third chip goes', () => {
    expect(count([50, 50, 50], 157)).toBe(2);
  });

  test('uneven widths are counted in order, not best-packed', () => {
    expect(count([80, 60, 20], 150)).toBe(1);
  });

  test('nothing fits but +N, and no width yet', () => {
    expect(count([80, 60], 60)).toBe(0);
    expect(count([80, 60], 0)).toBe(0);
    expect(count([], 100)).toBe(0);
  });
});

describe('chipAction', () => {
  test('perps page not mounted → navigate', () => {
    expect(chipAction(null, 'BTC-USDT-PERP')).toBe('navigate');
  });
  test('on the perps page → switch in place', () => {
    expect(chipAction('BTC-USDT-PERP', 'ETH-USDT-PERP')).toBe('switch');
  });
  test('already the current contract → nothing', () => {
    expect(chipAction('BTC-USDT-PERP', 'BTC-USDT-PERP')).toBe('none');
  });
});

describe('moveItem / dropIndex', () => {
  test('moves and clamps', () => {
    expect(moveItem(['a', 'b', 'c'], 0, 2)).toEqual(['b', 'c', 'a']);
    expect(moveItem(['a', 'b', 'c'], 2, 0)).toEqual(['c', 'a', 'b']);
    expect(moveItem(['a', 'b', 'c'], 1, 99)).toEqual(['a', 'c', 'b']);
    expect(moveItem(['a', 'b'], 5, 0)).toEqual(['a', 'b']);
  });

  test('insertion index = others whose midpoint is before the pointer', () => {
    const mids = [10, 30, 50];
    expect(dropIndex(mids, 0)).toBe(0);
    expect(dropIndex(mids, 31)).toBe(2);
    expect(dropIndex(mids, 99)).toBe(3);
  });
});

describe('mergeSubsetOrder', () => {
  const full = ['A', 'X', 'B', 'C', 'Y', 'D'];

  test('unlisted favorites keep their slots; listed slots take the new order', () => {
    expect(mergeSubsetOrder(full, ['C', 'A', 'B', 'D'])).toEqual([
      'C',
      'X',
      'A',
      'B',
      'Y',
      'D',
    ]);
  });

  test('a reordered visible prefix leaves the hidden rest where it was', () => {
    expect(mergeSubsetOrder(full, ['B', 'A', 'C'])).toEqual([
      'B',
      'X',
      'A',
      'C',
      'Y',
      'D',
    ]);
  });

  test('result is always a permutation of the full list', () => {
    const out = mergeSubsetOrder(full, ['D', 'GONE', 'A']);
    expect([...out].sort()).toEqual([...full].sort());
    expect(out).toEqual(['D', 'X', 'B', 'C', 'Y', 'A']);
  });
});

describe('moveToFront', () => {
  test('front of the whole list, unknown symbol is a no-op', () => {
    expect(moveToFront(['X', 'A', 'B'], 'B')).toEqual(['B', 'X', 'A']);
    expect(moveToFront(['A', 'B'], 'Z')).toEqual(['A', 'B']);
    expect(sameOrder(moveToFront(['A', 'B'], 'A'), ['A', 'B'])).toBe(true);
  });
});

describe('withStar', () => {
  const BTC = 'BTC-USDT-PERP';
  const ETH = 'ETH-USDT-PERP';
  const SOL = 'SOL-USDT-PERP';

  test('a new star is appended, the existing order is kept', () => {
    expect(withStar([BTC, ETH], SOL, true)).toEqual([BTC, ETH, SOL]);
    expect(withStar([], SOL, true)).toEqual([SOL]);
  });

  test('starring one already starred does not move it', () => {
    expect(withStar([BTC, ETH, SOL], BTC, true)).toEqual([BTC, ETH, SOL]);
  });

  test('unstarring removes it, the rest keep their slots', () => {
    expect(withStar([BTC, ETH, SOL], ETH, false)).toEqual([BTC, SOL]);
    expect(withStar([BTC], ETH, false)).toEqual([BTC]);
  });

  test('does not mutate the input', () => {
    const full = [BTC, ETH];
    withStar(full, SOL, true);
    withStar(full, BTC, false);
    expect(full).toEqual([BTC, ETH]);
  });
});
