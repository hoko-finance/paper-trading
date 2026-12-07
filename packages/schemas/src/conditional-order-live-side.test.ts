import { describe, expect, test } from 'bun:test';
import { planOptionLegs } from './planners/legs-testkit';

const plan = (stop: string, currentPremium?: Record<string, string>) =>
  planOptionLegs({
    rules: {
      stopLoss: {
        triggerType: 'market_trigger',
        execution: 'market',
        triggerPrice: stop,
      },
      breakevenAfterTp: false,
    },
    deferred: [{ leg: 'stopLoss' }],
    anchorPremium: '0.010',
    optionType: 'call',
    refPrices: {},
    ...(currentPremium ? { currentPremium } : {}),
  });

describe('absolute premium stop: side checked against the live premium', () => {
  test('profit-locking stop above entry, below live → kept', () => {
    const r = plan('0.013', { premium: '0.014' });
    expect(r.skipped).toEqual([]);
    expect(r.specs).toHaveLength(1);
    const spec = r.specs[0];
    expect(spec && 'trigger' in spec ? spec.trigger : undefined).toMatchObject({
      price: '0.013',
      direction: 'fallsTo',
      absolute: true,
    });
  });

  test('stop at or above the live premium would fire at once → skipped', () => {
    expect(plan('0.014', { premium: '0.014' }).skipped[0]?.reason).toBe(
      'trigger_price_crossed',
    );
    expect(plan('0.015', { premium: '0.014' }).specs).toHaveLength(0);
  });

  test('no live premium (unfilled order / ticker down) → anchor rule', () => {
    expect(plan('0.013').skipped[0]?.reason).toBe('trigger_price_crossed');
    expect(plan('0.009').specs).toHaveLength(1);
  });

  test('a live price for the other track is not used', () => {
    expect(plan('0.013', { premium_last: '0.014' }).specs).toHaveLength(0);
  });
});
