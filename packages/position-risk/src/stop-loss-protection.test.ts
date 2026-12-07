import { describe, expect, test } from 'bun:test';
import {
  LIQUIDATION_PRICE_BAND_PCT,
  liquidationPriceBand,
  STOP_LOSS_FULL_COVERAGE_PCT,
  STOP_LOSS_SLIPPAGE_MARGIN_PCT,
  type StopLossLegInput,
  stopLossProtection,
  wrongSideStopLosses,
} from './stop-loss-protection';

const LONG = {
  side: 'long' as const,
  markPrice: '95000',
  liquidationPrice: '90000',
  quantity: '1',
};

const GOOD_LEG: StopLossLegInput = {
  leg: 'stopLoss',
  triggerPrice: '94000',
  execution: 'market',
};

describe('all five criteria met = can save the position', () => {
  test('full-size market stop-loss, correct side, enough margin, not paused → effective', () => {
    const r = stopLossProtection({ ...LONG, legs: [GOOD_LEG] });
    expect(r.effective).toBe(true);
    expect(r.triggerPrice).toBe(94000);
    expect(r.flaws).toEqual([]);
  });

  test('missing size = exchange expresses "entire position", counted as full size', () => {
    expect(stopLossProtection({ ...LONG, legs: [GOOD_LEG] }).coveredPct).toBe(
      100,
    );
  });

  test('short mirror: stop price below liquidation price, above mark price', () => {
    const r = stopLossProtection({
      side: 'short',
      markPrice: '95000',
      liquidationPrice: '100000',
      quantity: '1',
      legs: [{ leg: 'stopLoss', triggerPrice: '96000', execution: 'market' }],
    });
    expect(r.effective).toBe(true);
    expect(r.triggerPrice).toBe(96000);
  });

  test('multiple usable legs → trigger price takes the worst one (lowest for a long)', () => {
    const r = stopLossProtection({
      ...LONG,
      quantity: '2',
      legs: [
        {
          leg: 'stopLoss',
          triggerPrice: '94500',
          execution: 'market',
          quantity: '1',
        },
        {
          leg: 'stopLoss',
          triggerPrice: '93000',
          execution: 'market',
          quantity: '1',
        },
      ],
    });
    expect(r.effective).toBe(true);
    expect(r.triggerPrice).toBe(93000);
  });

  test('TP legs are not protection: TP only → none', () => {
    const r = stopLossProtection({
      ...LONG,
      legs: [
        { leg: 'takeProfit', triggerPrice: '110000', execution: 'market' },
      ],
    });
    expect(r.effective).toBe(false);
    expect(r.flaws).toEqual(['none']);
  });
});

describe('each of the five criteria failing', () => {
  test('① wrong side: long stop price below liquidation price → wrong_side (it can never trigger first)', () => {
    const r = stopLossProtection({
      ...LONG,
      legs: [{ leg: 'stopLoss', triggerPrice: '89000', execution: 'market' }],
    });
    expect(r.effective).toBe(false);
    expect(r.flaws).toContain('wrong_side');
  });

  test('① equal to the liquidation price is also wrong: at the same price we do not control which triggers first', () => {
    const r = stopLossProtection({
      ...LONG,
      legs: [{ leg: 'stopLoss', triggerPrice: '90000', execution: 'market' }],
    });
    expect(r.effective).toBe(false);
    expect(r.flaws).toContain('wrong_side');
  });

  test('② insufficient slippage margin → too_close', () => {
    expect(STOP_LOSS_SLIPPAGE_MARGIN_PCT).toBe(0.5);
    const r = stopLossProtection({
      ...LONG,
      legs: [{ leg: 'stopLoss', triggerPrice: '90400', execution: 'market' }],
    });
    expect(r.effective).toBe(false);
    expect(r.flaws).toContain('too_close');
  });

  test('③ trigger price already crossed by the current price → already_passed (it did not fill as expected)', () => {
    const r = stopLossProtection({
      ...LONG,
      legs: [{ leg: 'stopLoss', triggerPrice: '96000', execution: 'market' }],
    });
    expect(r.effective).toBe(false);
    expect(r.flaws).toContain('already_passed');
  });

  test('④ limit execution → limit_execution (cannot be filled in a gapping market)', () => {
    const r = stopLossProtection({
      ...LONG,
      legs: [{ ...GOOD_LEG, execution: 'limit' }],
    });
    expect(r.effective).toBe(false);
    expect(r.flaws).toContain('limit_execution');
  });

  test('⑤ marked paused by the exchange → paused (will not trigger right now)', () => {
    const r = stopLossProtection({
      ...LONG,
      legs: [{ ...GOOD_LEG, paused: true }],
    });
    expect(r.effective).toBe(false);
    expect(r.flaws).toContain('paused');
  });

  test('partial coverage → partial_coverage, with the coverage reported as-is', () => {
    const r = stopLossProtection({
      ...LONG,
      quantity: '1',
      legs: [{ ...GOOD_LEG, quantity: '0.3' }],
    });
    expect(r.effective).toBe(false);
    expect(r.flaws).toContain('partial_coverage');
    expect(r.coveredPct).toBeCloseTo(30, 9);
  });

  test('coverage at the threshold: 99% counts as full size, 98% does not', () => {
    expect(STOP_LOSS_FULL_COVERAGE_PCT).toBe(99);
    expect(
      stopLossProtection({
        ...LONG,
        legs: [{ ...GOOD_LEG, quantity: '0.99' }],
      }).effective,
    ).toBe(true);
    expect(
      stopLossProtection({
        ...LONG,
        legs: [{ ...GOOD_LEG, quantity: '0.98' }],
      }).effective,
    ).toBe(false);
  });

  test('paused legs do not count toward coverage: the remaining one covers only 30% → still no downgrade', () => {
    const r = stopLossProtection({
      ...LONG,
      legs: [
        { ...GOOD_LEG, paused: true },
        { ...GOOD_LEG, triggerPrice: '93500', quantity: '0.3' },
      ],
    });
    expect(r.effective).toBe(false);
    expect(r.coveredPct).toBeCloseTo(30, 9);
    expect(r.flaws).toEqual(['paused', 'partial_coverage']);
  });

  test('flaws sorted by severity descending: misconfiguration ranks before "covers only half"', () => {
    const r = stopLossProtection({
      ...LONG,
      legs: [
        { ...GOOD_LEG, triggerPrice: '89000' },
        { ...GOOD_LEG, quantity: '0.5' },
      ],
    });
    expect(r.flaws[0]).toBe('wrong_side');
  });

  test('with one usable full-size leg, flaws on another leg do not affect effective', () => {
    const r = stopLossProtection({
      ...LONG,
      legs: [GOOD_LEG, { ...GOOD_LEG, paused: true }],
    });
    expect(r.effective).toBe(true);
    expect(r.flaws).toEqual(['paused']);
  });
});

describe('fail-open: anything unread counts as unprotected', () => {
  test('tpsl is null (not read) → effective is always false', () => {
    const r = stopLossProtection({ ...LONG, legs: null });
    expect(r.effective).toBe(false);
    expect(r.flaws).toEqual(['unknown']);
    expect(r.coveredPct).toBeUndefined();
  });

  test('tpsl is undefined (column never synced) → same as above', () => {
    expect(stopLossProtection({ ...LONG, legs: undefined }).effective).toBe(
      false,
    );
  });

  test('empty array (really no protection) → none, likewise no downgrade', () => {
    const r = stopLossProtection({ ...LONG, legs: [] });
    expect(r.effective).toBe(false);
    expect(r.flaws).toEqual(['none']);
  });

  test.each([
    ['缺仓位数量', { quantity: undefined }],
    ['仓位数量为 0', { quantity: '0' }],
    ['缺标记价', { markPrice: undefined }],
    ['缺爆仓价', { liquidationPrice: undefined }],
    ['价格脏成非数字', { markPrice: 'NaN' }],
  ])('%s → unknown, no downgrade', (_label, patch) => {
    const r = stopLossProtection({ ...LONG, ...patch, legs: [GOOD_LEG] });
    expect(r.effective).toBe(false);
    expect(r.flaws).toEqual(['unknown']);
  });

  test('leg trigger price not computable → that leg does not count toward coverage', () => {
    const r = stopLossProtection({
      ...LONG,
      legs: [{ leg: 'stopLoss', triggerPrice: '', execution: 'market' }],
    });
    expect(r.effective).toBe(false);
    expect(r.flaws).toContain('unknown');
  });

  test('moving away from danger → unknown rather than true', () => {
    const r = stopLossProtection({
      ...LONG,
      markPrice: '95000',
      liquidationPrice: '100000',
      legs: [GOOD_LEG],
    });
    expect(r.effective).toBe(false);
    expect(r.flaws).toEqual(['unknown']);
  });
});

describe('independent wrong-side check', () => {
  test('long: stop price below liquidation price → reported', () => {
    expect(
      wrongSideStopLosses({
        ...LONG,
        legs: [{ leg: 'stopLoss', triggerPrice: '89000', execution: 'market' }],
      }),
    ).toEqual([89000]);
  });

  test('long: stop price above liquidation price (correct side) → empty', () => {
    expect(wrongSideStopLosses({ ...LONG, legs: [GOOD_LEG] })).toEqual([]);
  });

  test('short: stop price above liquidation price → reported; below → empty', () => {
    const SHORT = {
      side: 'short' as const,
      markPrice: '95000',
      liquidationPrice: '100000',
      quantity: '1',
    };
    expect(
      wrongSideStopLosses({
        ...SHORT,
        legs: [
          { leg: 'stopLoss', triggerPrice: '101000', execution: 'market' },
        ],
      }),
    ).toEqual([101000]);
    expect(
      wrongSideStopLosses({
        ...SHORT,
        legs: [{ leg: 'stopLoss', triggerPrice: '96000', execution: 'market' }],
      }),
    ).toEqual([]);
  });

  test('equal to the liquidation price is also wrong (at the same price we do not control which triggers first)', () => {
    expect(
      wrongSideStopLosses({
        ...LONG,
        legs: [{ leg: 'stopLoss', triggerPrice: '90000', execution: 'market' }],
      }),
    ).toEqual([90000]);
  });

  test('multiple wrong-side legs → sorted ascending and deduplicated so the message is complete', () => {
    expect(
      wrongSideStopLosses({
        ...LONG,
        legs: [
          { leg: 'stopLoss', triggerPrice: '88000', execution: 'market' },
          { leg: 'stopLoss', triggerPrice: '89000', execution: 'market' },
          { leg: 'stopLoss', triggerPrice: '89000', execution: 'market' },
          GOOD_LEG,
        ],
      }),
    ).toEqual([88000, 89000]);
  });

  test('paused legs are not checked, even when really on the wrong side', () => {
    expect(
      wrongSideStopLosses({
        ...LONG,
        legs: [
          {
            leg: 'stopLoss',
            triggerPrice: '89000',
            execution: 'market',
            paused: true,
          },
        ],
      }),
    ).toEqual([]);
  });

  test('TP legs are not checked: they belong on the other side anyway', () => {
    expect(
      wrongSideStopLosses({
        ...LONG,
        legs: [
          { leg: 'takeProfit', triggerPrice: '89000', execution: 'market' },
        ],
      }),
    ).toEqual([]);
  });

  test('limit / partial-coverage legs are still checked: flaws do not mask each other', () => {
    expect(
      wrongSideStopLosses({
        ...LONG,
        legs: [
          {
            leg: 'stopLoss',
            triggerPrice: '89000',
            execution: 'limit',
            quantity: '0.3',
          },
        ],
      }),
    ).toEqual([89000]);
  });

  test.each([
    ['tpsl 没读到（null）', { legs: null }],
    ['tpsl 还没同步过（undefined）', { legs: undefined }],
    ['缺爆仓价', { liquidationPrice: undefined }],
    ['爆仓价脏成非数字', { liquidationPrice: 'NaN' }],
    ['缺标记价', { markPrice: undefined }],
  ])('%s → reports nothing', (_label, patch) => {
    expect(
      wrongSideStopLosses({
        ...LONG,
        legs: [{ leg: 'stopLoss', triggerPrice: '89000', execution: 'market' }],
        ...patch,
      }),
    ).toEqual([]);
  });

  test('leg trigger price not computable → skips that leg instead of reporting blindly', () => {
    expect(
      wrongSideStopLosses({
        ...LONG,
        legs: [{ leg: 'stopLoss', triggerPrice: '', execution: 'market' }],
      }),
    ).toEqual([]);
  });

  test('moving away from danger → not checked', () => {
    expect(
      wrongSideStopLosses({
        ...LONG,
        markPrice: '95000',
        liquidationPrice: '100000',
        legs: [
          { leg: 'stopLoss', triggerPrice: '101000', execution: 'market' },
        ],
      }),
    ).toEqual([]);
  });

  test('coverage is unrelated to wrong side: checked even when the position size is missing', () => {
    expect(
      wrongSideStopLosses({
        ...LONG,
        quantity: undefined,
        legs: [{ leg: 'stopLoss', triggerPrice: '89000', execution: 'market' }],
      }),
    ).toEqual([89000]);
  });
});

describe('liquidation price fingerprint buckets', () => {
  function bandsOver(from: number, to: number, steps: number): number {
    const seen = new Set<number | undefined>();
    for (let i = 0; i <= steps; i++) {
      seen.add(liquidationPriceBand(from + ((to - from) * i) / steps));
    }
    return seen.size;
  }

  test('one-bucket-wide jitter: at most two keys (raw values would give dozens)', () => {
    expect(LIQUIDATION_PRICE_BAND_PCT).toBe(1);
    expect(bandsOver(50000, 50500, 50)).toBeLessThanOrEqual(2);
  });

  test('moving several buckets: always changes key, so it can alert again', () => {
    expect(liquidationPriceBand(50000)).not.toBe(liquidationPriceBand(55000));
  });

  test('small prices also use 1% buckets, not an absolute step', () => {
    expect(bandsOver(0.0001, 0.000101, 50)).toBeLessThanOrEqual(2);
    expect(liquidationPriceBand(0.0001)).not.toBe(
      liquidationPriceBand(0.00011),
    );
  });

  test('dirty data builds no key: non-positive / not computable is always undefined', () => {
    for (const v of [0, -1, Number.NaN, undefined, null, '']) {
      expect(liquidationPriceBand(v)).toBeUndefined();
    }
  });
});
