import { describe, expect, test } from 'bun:test';
import {
  approachingLiquidation,
  LIQUIDATION_BUCKETS,
  LIQUIDATION_IMMINENT_BUCKET,
  LIQUIDATION_IMMINENT_DISTANCE_PCT,
  liquidationBucket,
  liquidationBufferUsedPct,
  liquidationDistance,
} from './liquidation';

describe('liquidationDistance: side-aware', () => {
  test('long: mark price above liquidation price = approaching; distance uses mark price as the denominator', () => {
    expect(
      liquidationDistance({
        side: 'long',
        markPrice: '100000',
        liquidationPrice: '95000',
      }),
    ).toBeCloseTo(5, 9);
  });

  test('short: mark price below liquidation price = approaching', () => {
    expect(
      liquidationDistance({
        side: 'short',
        markPrice: '100000',
        liquidationPrice: '110000',
      }),
    ).toBeCloseTo(10, 9);
  });

  test('long: liquidation price instead above mark price → undefined (not an absolute value)', () => {
    expect(
      liquidationDistance({
        side: 'long',
        markPrice: '95000',
        liquidationPrice: '100000',
      }),
    ).toBeUndefined();
  });

  test('short: liquidation price instead below mark price → undefined', () => {
    expect(
      liquidationDistance({
        side: 'short',
        markPrice: '110000',
        liquidationPrice: '100000',
      }),
    ).toBeUndefined();
  });

  test.each([
    ['缺爆仓价', { markPrice: '100', liquidationPrice: undefined }],
    ['缺标记价', { markPrice: undefined, liquidationPrice: '90' }],
    ['爆仓价为空串', { markPrice: '100', liquidationPrice: '' }],
    ['标记价 0', { markPrice: '0', liquidationPrice: '90' }],
    ['爆仓价 0', { markPrice: '100', liquidationPrice: '0' }],
    ['非数字', { markPrice: 'abc', liquidationPrice: '90' }],
    ['负数标记价', { markPrice: '-100', liquidationPrice: '-90' }],
  ])('%s → undefined (never falls back to 0)', (_label, px) => {
    expect(liquidationDistance({ side: 'long', ...px })).toBeUndefined();
  });

  test('equal (already at the liquidation price) does not count as approaching: a 0 distance is not actionable, so returns undefined', () => {
    expect(
      liquidationDistance({
        side: 'long',
        markPrice: '100',
        liquidationPrice: '100',
      }),
    ).toBeUndefined();
    expect(
      approachingLiquidation({
        side: 'short',
        markPrice: '100',
        liquidationPrice: '100',
      }),
    ).toBe(false);
  });

  test('number and string inputs give the same result (snapshots hold decimal strings, live prices are numbers)', () => {
    const a = liquidationDistance({
      side: 'long',
      markPrice: 50000,
      liquidationPrice: 45000,
    });
    const b = liquidationDistance({
      side: 'long',
      markPrice: '50000',
      liquidationPrice: '45000',
    });
    expect(a).toBe(b as number);
  });
});

describe('liquidationBufferUsedPct: 0% at open, 100% at liquidation', () => {
  test.each([
    ['多头走到一半', 'long', 100, 90, 95, 50],
    ['多头走了八成', 'long', 100, 90, 92, 80],
    ['空头走到一半', 'short', 100, 110, 105, 50],
    ['空头走了八成', 'short', 100, 110, 108, 80],
  ])('%s', (_label, side, entry, liq, mark, used) => {
    expect(
      liquidationBufferUsedPct({
        side: side as 'long' | 'short',
        entryPrice: entry as number,
        liquidationPrice: liq as number,
        markPrice: mark as number,
      }),
    ).toBeCloseTo(used as number, 9);
  });

  test('price still on the profit side → 0 (not negative)', () => {
    expect(
      liquidationBufferUsedPct({
        side: 'long',
        entryPrice: 100,
        liquidationPrice: 90,
        markPrice: 120,
      }),
    ).toBe(0);
    expect(
      liquidationBufferUsedPct({
        side: 'short',
        entryPrice: 100,
        liquidationPrice: 110,
        markPrice: 80,
      }),
    ).toBe(0);
  });

  test('moving away from danger → undefined (same convention as liquidationDistance)', () => {
    expect(
      liquidationBufferUsedPct({
        side: 'long',
        entryPrice: 100,
        liquidationPrice: 100_000,
        markPrice: 95,
      }),
    ).toBeUndefined();
  });

  test.each([
    [
      '缺开仓价',
      { entryPrice: undefined, liquidationPrice: 90, markPrice: 95 },
    ],
    ['开仓价为空串', { entryPrice: '', liquidationPrice: 90, markPrice: 95 }],
    ['开仓价 0', { entryPrice: 0, liquidationPrice: 90, markPrice: 95 }],
    [
      '开仓价非数字',
      { entryPrice: 'abc', liquidationPrice: 90, markPrice: 95 },
    ],
    [
      '爆仓价在开仓价的危险一侧',
      {
        entryPrice: 100,
        liquidationPrice: 120,
        markPrice: 130,
      },
    ],
    [
      '爆仓价等于开仓价（分母为 0）',
      {
        entryPrice: 100,
        liquidationPrice: 100,
        markPrice: 95,
      },
    ],
  ])('%s → undefined (does not guess a denominator)', (_label, px) => {
    expect(liquidationBufferUsedPct({ side: 'long', ...px })).toBeUndefined();
  });

  test('number and string inputs give the same result (snapshot is a decimal string, live price is a number)', () => {
    const a = liquidationBufferUsedPct({
      side: 'long',
      entryPrice: 100,
      liquidationPrice: 90,
      markPrice: 95,
    });
    const b = liquidationBufferUsedPct({
      side: 'long',
      entryPrice: '100',
      liquidationPrice: '90',
      markPrice: '95',
    });
    expect(a).toBe(b as number);
  });
});

const wide = (markPrice: number) => ({
  side: 'long' as const,
  entryPrice: 100,
  liquidationPrice: 50,
  markPrice,
});

describe('liquidationBucket: takes the strictest bucket by margin buffer used ratio', () => {
  test.each([
    [100, 0, undefined],
    [80, 40, undefined],
    [75.1, 49.8, undefined],
    [75, 50, 50],
    [70, 60, 50],
    [65, 70, 70],
    [60, 80, 70],
    [57.5, 85, 85],
    [55, 90, 85],
  ])('mark price %s (used %s%%) → bucket %s', (mark, _used, bucket) => {
    expect(liquidationBucket(wide(mark as number))).toBe(bucket as number);
  });

  test('a single gap straight to 88% reports the 85 bucket, not the 50 bucket', () => {
    expect(liquidationBucket(wide(56))).toBe(85);
  });

  test('no report when moving away from danger (absolute distance would alert positions already moving away from liquidation)', () => {
    expect(
      liquidationBucket({
        side: 'long',
        entryPrice: 100,
        liquidationPrice: 110,
        markPrice: 105,
      }),
    ).toBeUndefined();
  });

  test('missing liquidation price / mark price → undefined (guessing is worse than not reporting)', () => {
    expect(
      liquidationBucket({
        side: 'long',
        entryPrice: 100,
        liquidationPrice: undefined,
        markPrice: 95,
      }),
    ).toBeUndefined();
    expect(
      liquidationBucket({
        side: 'long',
        entryPrice: 100,
        liquidationPrice: 50,
        markPrice: undefined,
      }),
    ).toBeUndefined();
  });
});

describe('liquidationBucket: absolute fallback within 2% of liquidation', () => {
  test('still reports once when the used ratio cannot be computed (dirty entry price)', () => {
    expect(
      liquidationBucket({
        side: 'long',
        entryPrice: undefined,
        liquidationPrice: 100,
        markPrice: 101,
      }),
    ).toBe(LIQUIDATION_IMMINENT_BUCKET);
  });

  test('dirty entry price but far from liquidation → no report (the fallback only covers the last 2%)', () => {
    expect(
      liquidationBucket({
        side: 'long',
        entryPrice: undefined,
        liquidationPrice: 100,
        markPrice: 130,
      }),
    ).toBeUndefined();
  });

  test('the fallback bucket is stricter than 85: reports no 85 once right at the liquidation price', () => {
    expect(liquidationBucket(wide(51))).toBe(LIQUIDATION_IMMINENT_BUCKET);
    expect(liquidationBucket(wide(52))).toBe(85);
  });

  test('the fallback bucket value does not collide with the three buckets', () => {
    expect(LIQUIDATION_BUCKETS).not.toContain(
      LIQUIDATION_IMMINENT_BUCKET as never,
    );
  });

  test('moving away from danger: not even the fallback reports', () => {
    expect(
      liquidationBucket({
        side: 'long',
        entryPrice: 100,
        liquidationPrice: 100,
        markPrice: 99.5,
      }),
    ).toBeUndefined();
  });
});

const LIQ_AT = (lev: number) => 100 * (1 - (1 / lev - 0.006));
const MARK_AT = (lev: number, p: number) =>
  100 - (100 - LIQ_AT(lev)) * (p / 100);
const atLev = (lev: number, p: number) => ({
  side: 'long' as const,
  entryPrice: 100,
  liquidationPrice: LIQ_AT(lev),
  markPrice: MARK_AT(lev, p),
});

describe('expanded by leverage: at what price each enters a bucket', () => {
  test.each([
    [3, 67.267],
    [10, 90.6],
    [50, 98.6],
  ])('%sx liquidation price ≈ %s (entry price 100)', (lev, liq) => {
    expect(LIQ_AT(lev as number)).toBeCloseTo(liq as number, 3);
  });

  test.each([3, 10])(
    '%sx: no report at the moment of opening (under the old definition 10x already crossed two buckets here)',
    (lev) => {
      expect(liquidationBucket(atLev(lev as number, 0))).toBeUndefined();
    },
  );

  test.each([
    [3, 49.9, undefined],
    [3, 50.1, 50],
    [3, 70.1, 70],
    [3, 85.1, 85],
    [10, 49.9, undefined],
    [10, 50.1, 50],
    [10, 70.1, 70],
    [10, 85.1, LIQUIDATION_IMMINENT_BUCKET],
  ])('%sx used %s%% → bucket %s', (lev, p, bucket) => {
    expect(liquidationBucket(atLev(lev as number, p as number))).toBe(
      bucket as number,
    );
  });

  test('10x at 85% used is already within 2% of liquidation, so the absolute fallback takes over', () => {
    const px = atLev(10, 85.1);
    expect(liquidationDistance(px) as number).toBeLessThan(
      LIQUIDATION_IMMINENT_DISTANCE_PCT,
    );
    expect(liquidationBucket(px)).toBe(LIQUIDATION_IMMINENT_BUCKET);
  });

  test('50x: lands in the absolute fallback bucket on open (1.4% from liquidation), but only that bucket', () => {
    expect(liquidationDistance(atLev(50, 0)) as number).toBeCloseTo(1.4, 3);
    expect(liquidationBucket(atLev(50, 0))).toBe(LIQUIDATION_IMMINENT_BUCKET);
    expect(liquidationBucket(atLev(50, 50))).toBe(LIQUIDATION_IMMINENT_BUCKET);
    expect(liquidationBucket(atLev(50, 85))).toBe(LIQUIDATION_IMMINENT_BUCKET);
  });

  test('bucket constants go from loose to strict (order decides that .at(-1) is the strictest bucket)', () => {
    expect([...LIQUIDATION_BUCKETS]).toEqual([50, 70, 85]);
  });
});
