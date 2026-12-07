import { describe, expect, test } from 'bun:test';
import type { Position } from '@hoko/schemas';
import { positionRisk } from './position';
import { isUsdQuoted, underlyingAsset, usdQuoteCurrency } from './quote';

function perp(over: Partial<Position> = {}): Position {
  return {
    ref: { exchange: 'okx', marketType: 'perp', symbol: 'BTC-USDT-PERP' },
    side: 'long',
    quantity: '0.5',
    entryPrice: '100000',
    markPrice: '102000',
    unrealizedPnl: '1000',
    unrealizedPnlUsd: '1000',
    ts: 1,
    ...over,
  };
}

function coinOption(over: Partial<Position> = {}): Position {
  return {
    ref: {
      exchange: 'deribit',
      marketType: 'option',
      symbol: 'BTC-26DEC25-100000-C',
    },
    side: 'long',
    quantity: '2',
    entryPrice: '0.031',
    markPrice: '0.042',
    unrealizedPnl: '0.022',
    ts: 1,
    ...over,
  };
}

describe('quote currency detection', () => {
  test.each([
    ['BTC-USDT-PERP', 'perp', 'USDT'],
    ['ETH-USDC-PERP', 'perp', 'USDC'],
    ['BTC-USDT', 'spot', 'USDT'],
    ['BTC_USDC-26DEC25-100000-C', 'option', 'USDC'],
  ])('%s (%s) → USD family %s', (symbol, marketType, quote) => {
    const ref = { symbol, marketType } as Position['ref'];
    expect(usdQuoteCurrency(ref)).toBe(quote as string);
    expect(isUsdQuoted(ref)).toBe(true);
  });

  test.each([
    ['BTC-26DEC25-100000-C', 'option'],
    ['BTC-BTC-PERP', 'perp'],
    ['WEIRD', 'perp'],
    ['', 'option'],
  ])('%s（%s）→ 非 USD 计价', (symbol, marketType) => {
    const ref = { symbol, marketType } as Position['ref'];
    expect(usdQuoteCurrency(ref)).toBeUndefined();
    expect(isUsdQuoted(ref)).toBe(false);
  });

  test.each([
    ['BTC-USDT-PERP', 'BTC'],
    ['BTC-26DEC25-100000-C', 'BTC'],
    ['BTC_USDC-26DEC25-100000-C', 'BTC'],
    ['DOGE-USDT', 'DOGE'],
  ])(
    'the underlying of %s is %s (options and perps merge into one cell for concentration)',
    (symbol, asset) => {
      expect(underlyingAsset({ symbol, marketType: 'perp' })).toBe(
        asset as string,
      );
    },
  );
});

describe('positionRisk: notional exposure', () => {
  test('prefers the exchange-converted notionalUsd', () => {
    expect(positionRisk(perp({ notionalUsd: '51234.5' })).notionalUsd).toBe(
      51234.5,
    );
  });

  test('USD-quoted instruments compute |mark price × size| when the exchange gives none', () => {
    expect(positionRisk(perp()).notionalUsd).toBeCloseTo(51000, 9);
  });

  test('shorts take the absolute value too (exposure is never negative)', () => {
    expect(positionRisk(perp({ side: 'short' })).notionalUsd).toBeCloseTo(
      51000,
      9,
    );
  });

  test('coin-margined options do not compute notional exposure (that product is in the underlying coin)', () => {
    expect(positionRisk(coinOption()).notionalUsd).toBeUndefined();
  });

  test('coin-margined options trust notionalUsd when the exchange gives it', () => {
    expect(positionRisk(coinOption({ notionalUsd: '8400' })).notionalUsd).toBe(
      8400,
    );
  });

  test('a mark price of 0 does not produce 0 exposure', () => {
    expect(positionRisk(perp({ markPrice: '0' })).notionalUsd).toBeUndefined();
  });
});

describe('positionRisk: margin and effective leverage', () => {
  test('effective leverage = notional exposure / margin used', () => {
    const r = positionRisk(perp({ notionalUsd: '51000', marginUsed: '5100' }));
    expect(r.marginUsedUsd).toBe(5100);
    expect(r.effectiveLeverage).toBeCloseTo(10, 9);
  });

  test('cross set to 20x but only 1/50 of margin used: effective leverage is computed from actual use, not the configured tier', () => {
    const r = positionRisk(
      perp({ notionalUsd: '10000', marginUsed: '5000', leverage: 20 }),
    );
    expect(r.effectiveLeverage).toBeCloseTo(2, 9);
  });

  test('exchange gave no marginUsed → effective leverage omitted, never falls back to the configured tier', () => {
    const r = positionRisk(perp({ leverage: 20 }));
    expect(r.marginUsedUsd).toBeUndefined();
    expect(r.effectiveLeverage).toBeUndefined();
  });

  test('coin-margined marginUsed is not treated as USD', () => {
    const r = positionRisk(
      coinOption({ marginUsed: '0.42', notionalUsd: '8400' }),
    );
    expect(r.marginUsedUsd).toBeUndefined();
    expect(r.effectiveLeverage).toBeUndefined();
  });

  test('marginUsed of 0 → no Infinity leverage', () => {
    const r = positionRisk(perp({ notionalUsd: '51000', marginUsed: '0' }));
    expect(r.effectiveLeverage).toBeUndefined();
  });
});

describe('positionRisk: liquidation distance and PnL', () => {
  test('wires up liquidationDistance / liquidationBucket', () => {
    const r = positionRisk(
      perp({
        entryPrice: '100000',
        markPrice: '95000',
        liquidationPrice: '90000',
      }),
    );
    expect(r.liquidationDistancePct).toBeCloseTo(5.263157894736842, 9);
    expect(r.liquidationBucketPct).toBe(50);
    expect(r.liquidationBufferUsedPct).toBeCloseTo(50, 9);
  });

  test('two rows in the same bucket are still ordered by used ratio', () => {
    const mild = positionRisk(
      perp({
        entryPrice: '100000',
        markPrice: '95000',
        liquidationPrice: '90000',
      }),
    );
    const worse = positionRisk(
      perp({
        entryPrice: '100000',
        markPrice: '93100',
        liquidationPrice: '90000',
      }),
    );
    expect(mild.liquidationBucketPct).toBe(50);
    expect(worse.liquidationBucketPct).toBe(50);
    expect(worse.liquidationBufferUsedPct).toBeCloseTo(69, 9);
    expect(
      (worse.liquidationBufferUsedPct as number) >
        (mild.liquidationBufferUsedPct as number),
    ).toBe(true);
  });

  test('missing entry price: used ratio omitted, distance still given', () => {
    const r = positionRisk(
      perp({
        entryPrice: undefined,
        markPrice: '95000',
        liquidationPrice: '90000',
      }),
    );
    expect(r.liquidationDistancePct).toBeCloseTo(5.263157894736842, 9);
    expect(r.liquidationBufferUsedPct).toBeUndefined();
  });

  test.each([
    ['开仓价回 0', '0'],
    ['开仓价落在爆仓价的危险一侧', '98000'],
  ])(
    '%s: gives a bucket (fallback 100) but no used ratio',
    (_label, entryPrice) => {
      const r = positionRisk(
        perp({ entryPrice, markPrice: '100000', liquidationPrice: '99000' }),
      );
      expect(r.liquidationDistancePct).toBeCloseTo(1, 9);
      expect(r.liquidationBucketPct).toBe(100);
      expect(r.liquidationBufferUsedPct).toBeUndefined();
    },
  );

  test('a low-leverage, far-away position can have a higher used ratio', () => {
    const lowLev = positionRisk(
      perp({
        entryPrice: '100000',
        markPrice: '85724',
        liquidationPrice: '72008',
      }),
    );
    const highLev = positionRisk(
      perp({
        entryPrice: '100000',
        markPrice: '95754',
        liquidationPrice: '90966',
      }),
    );
    expect(lowLev.liquidationDistancePct).toBeCloseTo(16, 1);
    expect(highLev.liquidationDistancePct).toBeCloseTo(5, 1);
    expect(lowLev.liquidationBufferUsedPct).toBeCloseTo(51, 1);
    expect(highLev.liquidationBufferUsedPct).toBeCloseTo(47, 1);
    expect(lowLev.liquidationBucketPct).toBe(50);
    expect(highLev.liquidationBucketPct).toBeUndefined();
  });

  test('price not yet moving toward liquidation: gives distance, no bucket', () => {
    const r = positionRisk(
      perp({
        entryPrice: '100000',
        markPrice: '100000',
        liquidationPrice: '96000',
      }),
    );
    expect(r.liquidationDistancePct).toBeCloseTo(4, 9);
    expect(r.liquidationBucketPct).toBeUndefined();
    expect(r.liquidationBufferUsedPct).toBe(0);
  });

  test('gives only distance, no bucket, when no bucket is hit', () => {
    const r = positionRisk(
      perp({ markPrice: '100000', liquidationPrice: '50000' }),
    );
    expect(r.liquidationDistancePct).toBeCloseTo(50, 9);
    expect(r.liquidationBucketPct).toBeUndefined();
  });

  test('unrealizedPnlUsd takes only the exchange-converted value, never multiplies itself', () => {
    expect(positionRisk(perp()).unrealizedPnlUsd).toBe(1000);
    const opt = positionRisk(coinOption());
    expect(opt.unrealizedPnlUsd).toBeUndefined();
    expect(opt.usdMeasurable).toBe(false);
  });

  test('missing notional exposure does not affect the "PnL countable" verdict (the two columns are independent)', () => {
    const r = positionRisk(coinOption({ unrealizedPnlUsd: '2300' }));
    expect(r.usdMeasurable).toBe(true);
    expect(r.notionalUsd).toBeUndefined();
  });
});
