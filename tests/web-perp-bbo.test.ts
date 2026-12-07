import { describe, expect, test } from 'bun:test';
import { resolveBboPrice } from '../apps/web/src/lib/perp-bbo';

const book = {
  asks: [
    ['101', '1'],
    ['102', '1'],
    ['103', '1'],
    ['104', '1'],
    ['105', '1'],
  ],
  bids: [
    ['99', '1'],
    ['98', '1'],
    ['97', '1'],
    ['96', '1'],
    ['95', '1'],
  ],
} as const;

describe('resolveBboPrice', () => {
  test('counterparty price = opposite side of the book: buys look at asks, sells at bids', () => {
    expect(resolveBboPrice(book, 'buy', 'opponent1')).toBe(101);
    expect(resolveBboPrice(book, 'sell', 'opponent1')).toBe(99);
  });

  test('queue price = same side of the book: buys look at bids, sells at asks', () => {
    expect(resolveBboPrice(book, 'buy', 'queue1')).toBe(99);
    expect(resolveBboPrice(book, 'sell', 'queue1')).toBe(101);
  });

  test('"5" means the 5th level, not the 5th better price', () => {
    expect(resolveBboPrice(book, 'buy', 'opponent5')).toBe(105);
    expect(resolveBboPrice(book, 'sell', 'opponent5')).toBe(95);
    expect(resolveBboPrice(book, 'buy', 'queue5')).toBe(95);
    expect(resolveBboPrice(book, 'sell', 'queue5')).toBe(105);
  });

  test('a missing level returns undefined, **no fallback to adjacent levels**', () => {
    const thin = { asks: [['101', '1']], bids: [['99', '1']] } as const;
    expect(resolveBboPrice(thin, 'buy', 'opponent1')).toBe(101);
    expect(resolveBboPrice(thin, 'buy', 'opponent5')).toBeUndefined();
    expect(resolveBboPrice(thin, 'sell', 'queue5')).toBeUndefined();
  });

  test('missing book / invalid price is always undefined (the caller blocks submission on it)', () => {
    expect(resolveBboPrice(undefined, 'buy', 'opponent1')).toBeUndefined();
    expect(
      resolveBboPrice({ asks: [], bids: [] }, 'buy', 'opponent1'),
    ).toBeUndefined();
    expect(
      resolveBboPrice(
        { asks: [['0', '1']], bids: [['x', '1']] },
        'buy',
        'opponent1',
      ),
    ).toBeUndefined();
    expect(
      resolveBboPrice(
        { asks: [['0', '1']], bids: [['x', '1']] },
        'sell',
        'opponent1',
      ),
    ).toBeUndefined();
  });
});
