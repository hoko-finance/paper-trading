import { describe, expect, test } from 'bun:test';
import { pnlRatio } from '../apps/web/src/lib/perp-format';

describe('pnlRatio', () => {
  test('uses the upstream value as is when given (OKX uplRatio / Bitget profitRate)', () => {
    expect(
      pnlRatio({
        unrealizedPnlRatio: '0.0215615060053192',
        unrealizedPnl: '222.0723',
        marginUsed: '10299.48000595',
      }),
    ).toBe(0.0215615060053192);
  });

  test('upstream 0 means "just opened, PnL is 0", not missing', () => {
    expect(pnlRatio({ unrealizedPnlRatio: '0', unrealizedPnl: '0' })).toBe(0);
  });

  test('when upstream is missing, computes PnL ÷ margin itself (ROE, leverage included)', () => {
    const r = pnlRatio({ unrealizedPnl: '0.03', marginUsed: '3.9' });
    expect(r).toBeCloseTo(0.0076923, 7);
    expect(r).not.toBeCloseTo(0.03 / 7.8, 7);
  });

  test('losses are negative', () => {
    expect(pnlRatio({ unrealizedPnl: '-0.5', marginUsed: '10' })).toBe(-0.05);
  });

  test('margin missing / 0 / NaN → left empty, not shown', () => {
    expect(pnlRatio({ unrealizedPnl: '1' })).toBeUndefined();
    expect(pnlRatio({ unrealizedPnl: '1', marginUsed: '0' })).toBeUndefined();
    expect(pnlRatio({ unrealizedPnl: '1', marginUsed: '' })).toBeUndefined();
    expect(pnlRatio({ marginUsed: '10' })).toBeUndefined();
  });

  test('when the upstream value is an empty string/NaN, falls back to computing it instead of treating it as 0', () => {
    expect(
      pnlRatio({
        unrealizedPnlRatio: '',
        unrealizedPnl: '1',
        marginUsed: '10',
      }),
    ).toBe(0.1);
  });
});
