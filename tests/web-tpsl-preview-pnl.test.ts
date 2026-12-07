import { describe, expect, test } from 'bun:test';
import type { TpslRule } from '@hoko/schemas';
import {
  optionLegPnl,
  perpLegPnl,
  type TpslLegSpec,
} from '../apps/web/src/lib/tpsl-preview-pnl';
import {
  planOptionLegs,
  planPerpLegs,
} from '../packages/schemas/src/planners/legs-testkit';

const market = (value: string): TpslRule => ({
  triggerType: 'market_trigger',
  value,
  execution: 'market',
});

function perpSpecs(
  rules: { takeProfit?: TpslRule; stopLoss?: TpslRule },
  side: 'buy' | 'sell',
): TpslLegSpec[] {
  const { specs } = planPerpLegs({
    rules: { ...rules, breakevenAfterTp: false },
    side,
    anchorPrice: '100',
    triggerSource: 'last',
  });
  return specs.filter(
    (s): s is TpslLegSpec => 'trigger' in s && s.trigger !== undefined,
  );
}

const pnl = (
  specs: TpslLegSpec[],
  kind: 'tp' | 'sl',
  perp: Parameters<typeof perpLegPnl>[1],
) => specs.filter((s) => s.kind === kind).map((s) => perpLegPnl(s, perp));

describe('perp', () => {
  const perp = { side: 'buy' as const, anchorPrice: 100, quantity: 2 };

  test('long: take-profit +10% → +20, stop-loss −5% → −10 (2 contracts × 100)', () => {
    const specs = perpSpecs(
      { takeProfit: market('10'), stopLoss: market('5') },
      'buy',
    );
    expect(pnl(specs, 'tp', perp)).toEqual([20]);
    expect(pnl(specs, 'sl', perp)).toEqual([-10]);
  });

  test('short: take-profit price below the anchor is still a gain', () => {
    const specs = perpSpecs(
      { takeProfit: market('10'), stopLoss: market('5') },
      'sell',
    );
    const short = { ...perp, side: 'sell' as const };
    expect(pnl(specs, 'tp', short)).toEqual([20]);
    expect(pnl(specs, 'sl', short)).toEqual([-10]);
  });

  test('staged take-profit: each stage converts only by its own ratio', () => {
    const specs = perpSpecs(
      {
        takeProfit: {
          triggerType: 'market_trigger',
          execution: 'staged',
          stages: [
            { value: '10', ratio: '30' },
            { value: '20', ratio: '70' },
          ],
        },
      },
      'buy',
    );
    expect(pnl(specs, 'tp', perp)).toEqual([6, 28]);
  });

  test('trailing take-profit: that row is the activation price, not the fill price → not computed', () => {
    const specs = perpSpecs(
      {
        takeProfit: {
          triggerType: 'market_trigger',
          value: '10',
          execution: 'trailing',
          trailingOffset: '2',
        },
      },
      'buy',
    );
    expect(specs.length).toBeGreaterThan(0);
    expect(pnl(specs, 'tp', perp)).toEqual([undefined]);
  });

  test('no size / no anchor → left empty, not making up a number from 1 contract', () => {
    const specs = perpSpecs({ takeProfit: market('10') }, 'buy');
    expect(pnl(specs, 'tp', { ...perp, quantity: undefined })).toEqual([
      undefined,
    ]);
    expect(pnl(specs, 'tp', { ...perp, anchorPrice: 0 })).toEqual([undefined]);
  });
});

describe('option', () => {
  const optSpecs = (source?: 'underlying'): TpslLegSpec[] => {
    const rule = (v: string): TpslRule => ({
      ...market(v),
      ...(source ? { triggerPriceSource: source } : {}),
    });
    const { specs } = planOptionLegs({
      rules: {
        takeProfit: rule('50'),
        stopLoss: rule('30'),
        breakevenAfterTp: false,
      },
      deferred: [{ leg: 'takeProfit' }, { leg: 'stopLoss' }],
      anchorPremium: '100',
      optionType: 'call',
      refPrices: { underlying: '50000', spot: '50000' },
    });
    return specs.filter(
      (s): s is TpslLegSpec => 'trigger' in s && s.trigger !== undefined,
    );
  };
  const opt = { anchorPremium: 100, premiumSize: 3 };

  test('premium trigger: 100 → 150, 3 units → +150 / −90', () => {
    const specs = optSpecs();
    expect(specs.map((s) => optionLegPnl(s, opt))).toEqual([150, -90]);
  });

  test('underlying price trigger source → cannot convert to an amount, not computed', () => {
    const specs = optSpecs('underlying');
    expect(specs.length).toBeGreaterThan(0);
    expect(specs.map((s) => optionLegPnl(s, opt))).toEqual([
      undefined,
      undefined,
    ]);
  });
});
