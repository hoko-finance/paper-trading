import { describe, expect, test } from 'bun:test';
import { refPriceOfSource } from '../apps/api/src/lib/tpsl-amend';

const FULL = {
  last: '100',
  markPrice: '200',
  indexPrice: '300',
  lastTradePrice: '400',
} as const;

describe('refPriceOfSource: one track per source', () => {
  test('the five sources each read their own field, never substituting for each other', () => {
    expect(refPriceOfSource('last', FULL)).toBe(100);
    expect(refPriceOfSource('mark', FULL)).toBe(200);
    expect(refPriceOfSource('index', FULL)).toBe(300);
    expect(refPriceOfSource('premium_last', FULL)).toBe(400);
    expect(refPriceOfSource('premium', FULL)).toBe(200);
  });

  test('the last source reads the last price, **not** the mark price — it is the default source for perp legs', () => {
    expect(refPriceOfSource('last', FULL)).not.toBe(200);
  });

  test('the premium source prefers the mark price (audit H9, same source as engine premiumPrice)', () => {
    expect(refPriceOfSource('premium', { last: '100', markPrice: '200' })).toBe(
      200,
    );
    expect(refPriceOfSource('premium', { last: '100' })).toBe(100);
  });

  test('index / premium_last never fall back: missing means undefined (no validation)', () => {
    const noIndex = { last: '100', markPrice: '200', lastTradePrice: '400' };
    expect(refPriceOfSource('index', noIndex)).toBeUndefined();
    const noTrade = { last: '100', markPrice: '200', indexPrice: '300' };
    expect(refPriceOfSource('premium_last', noTrade)).toBeUndefined();
  });

  test('0 / empty string / absent are all undefined; 0 is never taken as a price', () => {
    for (const bad of ['0', '', undefined]) {
      expect(
        refPriceOfSource('premium_last', { last: '1', lastTradePrice: bad }),
      ).toBeUndefined();
      expect(
        refPriceOfSource('index', { last: '1', indexPrice: bad }),
      ).toBeUndefined();
    }
    expect(refPriceOfSource('mark', { last: '0' })).toBeUndefined();
    expect(refPriceOfSource('last', { last: '' })).toBeUndefined();
  });

  test('mark falls back to the last price when the mark price is missing (markPrice is optional on Ticker)', () => {
    expect(refPriceOfSource('mark', { last: '100' })).toBe(100);
  });

  test('empty string / 0 does not trigger a track switch: the last source is still undefined, not falling to the mark price', () => {
    expect(
      refPriceOfSource('last', { last: '', markPrice: '200' }),
    ).toBeUndefined();
    expect(
      refPriceOfSource('last', { last: '0', markPrice: '200' }),
    ).toBeUndefined();
  });
});
