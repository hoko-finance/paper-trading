import { describe, expect, test } from 'bun:test';
import {
  amendPerpOrderRequest,
  displaySymbol,
  estimatePerpRisk,
  maxPerpQuantity,
  PERP_MAX_TTL_MINUTES,
  perpCostForQuantity,
  perpOrderRequest,
  perpPlanOrderRequest,
  perpQuantityForCost,
  perpSymbol,
  perpTpslCarrier,
  reversePerpPositionRequest,
} from './perp';
import type { RulesSideShape } from './rules-shape';

describe('perpSymbol', () => {
  test('accepts unified perp symbols', () => {
    expect(perpSymbol.safeParse('BTC-USDT-PERP').success).toBe(true);
    expect(perpSymbol.safeParse('DOGE-USDT-PERP').success).toBe(true);
  });

  test('rejects spot / option / exchange-native formats', () => {
    for (const s of [
      'BTC-USDT',
      'BTC-USDT-SWAP',
      'BTC-27MAR26-70000-C',
      'btc-usdt-perp',
    ]) {
      expect(perpSymbol.safeParse(s).success).toBe(false);
    }
  });
});

describe('displaySymbol (display name)', () => {
  test('strips separators for both perp and spot', () => {
    expect(displaySymbol('BTC-USDT-PERP')).toBe('BTCUSDT');
    expect(displaySymbol('DOGE-USDT-PERP')).toBe('DOGEUSDT');
    expect(displaySymbol('BTC-USDT')).toBe('BTCUSDT');
  });

  test('option symbols returned unchanged (unreadable once split)', () => {
    expect(displaySymbol('BTC-26DEC25-100000-C')).toBe('BTC-26DEC25-100000-C');
    expect(displaySymbol('ETH-26DEC25-3000-P')).toBe('ETH-26DEC25-3000-P');
  });

  test('keepPerp keeps the suffix: mixed lists must tell spot from perp', () => {
    expect(displaySymbol('BTC-USDT-PERP', { keepPerp: true })).toBe(
      'BTCUSDT-PERP',
    );
    expect(displaySymbol('BTC-USDT', { keepPerp: true })).toBe('BTCUSDT');
    expect(displaySymbol('BTC-26DEC25-100000-C', { keepPerp: true })).toBe(
      'BTC-26DEC25-100000-C',
    );
  });
});

describe('amendPerpOrderRequest', () => {
  const base = { exchange: 'okx', symbol: 'BTC-USDT-PERP', orderId: '1' };

  test('rejects when neither new price nor new size is given (nothing to amend)', () => {
    expect(amendPerpOrderRequest.safeParse(base).success).toBe(false);
  });

  test('either one is enough', () => {
    expect(
      amendPerpOrderRequest.safeParse({ ...base, newPrice: '100' }).success,
    ).toBe(true);
    expect(
      amendPerpOrderRequest.safeParse({ ...base, newQuantity: '0.1' }).success,
    ).toBe(true);
  });
});

describe('estimatePerpRisk', () => {
  test('margin = notional ÷ leverage', () => {
    const r = estimatePerpRisk({
      price: 100_000,
      quantity: 0.1,
      leverage: 10,
      side: 'buy',
    });
    expect(r?.notional).toBe(10_000);
    expect(r?.margin).toBe(1_000);
  });

  test('liquidation price side: below for long, above for short', () => {
    const long = estimatePerpRisk({
      price: 100,
      quantity: 1,
      leverage: 10,
      side: 'buy',
    });
    const short = estimatePerpRisk({
      price: 100,
      quantity: 1,
      leverage: 10,
      side: 'sell',
    });
    expect(long?.liquidationPrice).toBeCloseTo(90.6, 8);
    expect(short?.liquidationPrice).toBeCloseTo(109.4, 8);
  });

  test('maintenance margin rate included: liquidation price closer to entry than when ignored (conservative)', () => {
    const long = estimatePerpRisk({
      price: 100,
      quantity: 1,
      leverage: 10,
      side: 'buy',
      maintenanceMarginRate: 0.01,
    });
    expect(long?.liquidationPrice).toBeCloseTo(91.1, 8);
  });

  test('fees included: liquidation price closer to entry than when ignored (same direction as mmr)', () => {
    const args = {
      price: 100,
      quantity: 1,
      leverage: 10,
      side: 'buy' as const,
      maintenanceMarginRate: 0.005,
    };
    const withFee = estimatePerpRisk({ ...args, takerFeeRate: 0.001 });
    const noFee = estimatePerpRisk({ ...args, takerFeeRate: 0 });
    expect(withFee?.liquidationPrice).toBeGreaterThan(
      noFee?.liquidationPrice ?? 0,
    );
    expect(noFee?.liquidationPrice).toBeCloseTo(90.5, 8);
    expect(withFee?.liquidationPrice).toBeCloseTo(90.7, 8);
  });

  test('maintenance margin rate above margin rate clamps to the entry price instead of a liquidation price on the wrong side', () => {
    const long = estimatePerpRisk({
      price: 100,
      quantity: 1,
      leverage: 125,
      side: 'buy',
      maintenanceMarginRate: 0.05,
    });
    const short = estimatePerpRisk({
      price: 100,
      quantity: 1,
      leverage: 125,
      side: 'sell',
      maintenanceMarginRate: 0.05,
    });
    expect(long?.liquidationPrice).toBe(100);
    expect(short?.liquidationPrice).toBe(100);
  });

  test('invalid input returns null (rather than NaN leaking into the UI)', () => {
    expect(
      estimatePerpRisk({ price: 0, quantity: 1, leverage: 10, side: 'buy' }),
    ).toBeNull();
    expect(
      estimatePerpRisk({ price: 100, quantity: 0, leverage: 10, side: 'buy' }),
    ).toBeNull();
    expect(
      estimatePerpRisk({ price: 100, quantity: 1, leverage: 0, side: 'buy' }),
    ).toBeNull();
  });
});

describe('maxPerpQuantity', () => {
  const costOf = (q: number, price: number, lev: number, reserve = 0.001206) =>
    (q * price) / lev + q * price * reserve;

  test('margin plus open and close fees are both included; the computed size can actually be opened', () => {
    const q = maxPerpQuantity({
      availableMargin: 1_000,
      price: 100,
      leverage: 10,
    });
    expect(q).toBeCloseTo(98.3201581, 6);
    expect(costOf(q, 100, 10)).toBeLessThanOrEqual(1_000);
  });

  test.each([1, 10, 20, 50, 100])(
    'at %ix leverage never computes a size above what the exchange actually freezes (counting a single fee overshoots at high leverage)',
    (leverage) => {
      const available = 1_000;
      const price = 50_000;
      const q = maxPerpQuantity({
        availableMargin: available,
        price,
        leverage,
      });
      expect(costOf(q, price, leverage)).toBeLessThanOrEqual(available);
    },
  );

  test('market orders estimate at a price 5% higher (Bitget isolated market needs 3.5%–4.5% higher to pass, measured)', () => {
    const base = { availableMargin: 9_550.73, price: 2_694.66, leverage: 20 };
    const market = maxPerpQuantity({ ...base, marketOrder: true });
    expect(market).toBeLessThanOrEqual(66.24);
    expect(market).toBeLessThan(maxPerpQuantity(base));
  });

  test('higher fee rate means smaller openable size', () => {
    const base = { availableMargin: 1_000, price: 100, leverage: 100 };
    expect(maxPerpQuantity({ ...base, takerFeeRate: 0.001 })).toBeLessThan(
      maxPerpQuantity({ ...base, takerFeeRate: 0.0002 }),
    );
  });

  describe('immediate unrealized loss of limit orders is included by side', () => {
    const M = 83_886.8;
    const at = (side: 'buy' | 'sell', leverage: number, offset: number) =>
      maxPerpQuantity({
        availableMargin: 10_000,
        price: M * (1 + offset),
        markPrice: M,
        leverage,
        side,
        takerFeeRate: 0.0005,
      });
    const ratio = (side: 'buy' | 'sell', leverage: number, offset: number) =>
      at(side, leverage, offset) / at(side, leverage, 0);

    test.each([
      [3, 'buy', 0.02, 0.926],
      [10, 'buy', 0.02, 0.8206],
      [3, 'sell', -0.02, 0.9436],
      [10, 'sell', -0.02, 0.834],
    ] as const)(
      '%ix %s order placed at mark price %f, openable size ratio ≈ %f (measured)',
      (leverage, side, offset, expected) => {
        expect(ratio(side, leverage, offset)).toBeCloseTo(expected, 2);
      },
    );

    test('the favorable side uses the order price, not the mark price (buys below mark, sells above mark)', () => {
      expect(ratio('buy', 3, -0.02)).toBeCloseTo(1.0204, 3);
      expect(ratio('sell', 3, 0.02)).toBeCloseTo(0.9804, 3);
    });

    test('market execution excludes this gap (fill price is the market price)', () => {
      const base = {
        availableMargin: 10_000,
        price: M * 1.02,
        markPrice: M,
        leverage: 10,
        marketOrder: true,
      } as const;
      expect(maxPerpQuantity({ ...base, side: 'buy' })).toBe(
        maxPerpQuantity(base),
      );
    });

    test('mark price without side, or the reverse: uses the old formula', () => {
      const base = { availableMargin: 10_000, price: M * 1.02, leverage: 10 };
      expect(maxPerpQuantity({ ...base, markPrice: M })).toBe(
        maxPerpQuantity(base),
      );
      expect(maxPerpQuantity({ ...base, side: 'buy' })).toBe(
        maxPerpQuantity(base),
      );
    });
  });

  test('0 when there is no balance / no price', () => {
    expect(
      maxPerpQuantity({ availableMargin: 0, price: 100, leverage: 10 }),
    ).toBe(0);
    expect(
      maxPerpQuantity({ availableMargin: 100, price: 0, leverage: 10 }),
    ).toBe(0);
  });
});

describe('perpQuantityForCost / perpCostForQuantity (cost-based order conversion)', () => {
  test('cost includes fees: the computed size uses exactly the cost entered', () => {
    const q = perpQuantityForCost({ cost: 100, price: 50_000, leverage: 10 });
    expect(q).toBeCloseTo(0.019900497512, 10);
    expect(
      perpCostForQuantity({ quantity: q, price: 50_000, leverage: 10 }),
    ).toBeCloseTo(100, 6);
  });

  test('no safety margin: same money and fee basis, filling by cost opens 0.5% more than max size (that 0.5% is the drift buffer reserved for max size)', () => {
    const args = { price: 100, leverage: 10 };
    const byCost = perpQuantityForCost({
      cost: 1_000,
      ...args,
      takerFeeRate: 0.0012,
    });
    const byMax = maxPerpQuantity({ availableMargin: 1_000, ...args });
    expect(byMax).toBeCloseTo(byCost * 0.995, 10);
  });

  test('higher leverage opens more for the same cost, and the two conversions are inverses', () => {
    const args = { cost: 100, price: 100 };
    const lo = perpQuantityForCost({ ...args, leverage: 5 });
    const hi = perpQuantityForCost({ ...args, leverage: 20 });
    expect(hi).toBeGreaterThan(lo);
    for (const [q, leverage] of [
      [lo, 5],
      [hi, 20],
    ] as const) {
      expect(
        perpCostForQuantity({ quantity: q, price: 100, leverage }),
      ).toBeCloseTo(100, 6);
    }
  });

  test('0 when there is no cost / price / leverage (never emits Infinity or NaN into order input)', () => {
    expect(perpQuantityForCost({ cost: 0, price: 100, leverage: 10 })).toBe(0);
    expect(perpQuantityForCost({ cost: 100, price: 0, leverage: 10 })).toBe(0);
    expect(perpQuantityForCost({ cost: 100, price: 100, leverage: 0 })).toBe(0);
    expect(perpCostForQuantity({ quantity: 1, price: 0, leverage: 10 })).toBe(
      0,
    );
  });
});

describe('perpOrderRequest.timeInForce (advanced limit)', () => {
  const base = {
    exchange: 'okx',
    symbol: 'BTC-USDT-PERP',
    side: 'buy',
    quantity: '0.01',
    marginMode: 'cross',
  };

  test('limit + postOnly/ioc/fok passes', () => {
    for (const tif of ['postOnly', 'ioc', 'fok', 'gtc']) {
      expect(
        perpOrderRequest.safeParse({
          ...base,
          type: 'limit',
          price: '100000',
          timeInForce: tif,
        }).success,
      ).toBe(true);
    }
  });

  test('market + postOnly rejected (no resting form); market + ioc allowed', () => {
    expect(
      perpOrderRequest.safeParse({
        ...base,
        type: 'market',
        timeInForce: 'postOnly',
      }).success,
    ).toBe(false);
    expect(
      perpOrderRequest.safeParse({
        ...base,
        type: 'market',
        timeInForce: 'ioc',
      }).success,
    ).toBe(true);
  });
});

describe('perpOrderRequest.ttlMinutes (order TTL)', () => {
  const limit = {
    exchange: 'okx',
    symbol: 'BTC-USDT-PERP',
    side: 'buy',
    quantity: '0.01',
    marginMode: 'cross',
    type: 'limit',
    price: '100000',
  };

  test('limit orders that rest on the book may carry it: default gtc, explicit gtc, postOnly', () => {
    expect(
      perpOrderRequest.safeParse({ ...limit, ttlMinutes: 30 }).success,
    ).toBe(true);
    for (const tif of ['gtc', 'postOnly']) {
      expect(
        perpOrderRequest.safeParse({
          ...limit,
          timeInForce: tif,
          ttlMinutes: 30,
        }).success,
      ).toBe(true);
    }
  });

  test('market orders must not carry it (a true market order matches immediately, leaving nothing to cancel)', () => {
    expect(
      perpOrderRequest.safeParse({
        ...limit,
        type: 'market',
        price: undefined,
        ttlMinutes: 30,
      }).success,
    ).toBe(false);
  });

  test('IOC / FOK must not carry it (they terminate immediately, so a TTL is meaningless)', () => {
    for (const tif of ['ioc', 'fok']) {
      expect(
        perpOrderRequest.safeParse({
          ...limit,
          timeInForce: tif,
          ttlMinutes: 30,
        }).success,
      ).toBe(false);
    }
  });

  test('limit/market orders without the field still pass (default = no TTL)', () => {
    expect(perpOrderRequest.safeParse(limit).success).toBe(true);
    expect(
      perpOrderRequest.safeParse({ ...limit, type: 'market', price: undefined })
        .success,
    ).toBe(true);
    expect(
      perpOrderRequest.safeParse({ ...limit, ttlMinutes: null }).success,
    ).toBe(false);
  });

  test('non-positive integers and over-limit values always rejected (0 / negative / fractional / > 30 days)', () => {
    for (const v of [0, -1, 1.5, PERP_MAX_TTL_MINUTES + 1]) {
      expect(
        perpOrderRequest.safeParse({ ...limit, ttlMinutes: v }).success,
      ).toBe(false);
    }
    expect(
      perpOrderRequest.safeParse({
        ...limit,
        ttlMinutes: PERP_MAX_TTL_MINUTES,
      }).success,
    ).toBe(true);
  });
});

describe('perpPlanOrderRequest (plan order)', () => {
  const base = {
    exchange: 'bitget',
    symbol: 'BTC-USDT-PERP',
    side: 'sell',
    quantity: '0.01',
    triggerPrice: '120000',
    triggerSource: 'mark',
    marginMode: 'cross',
  };

  test('market execution needs no price; limit execution without price is rejected', () => {
    expect(
      perpPlanOrderRequest.safeParse({ ...base, execution: 'market' }).success,
    ).toBe(true);
    expect(
      perpPlanOrderRequest.safeParse({ ...base, execution: 'limit' }).success,
    ).toBe(false);
    expect(
      perpPlanOrderRequest.safeParse({
        ...base,
        execution: 'limit',
        price: '119900',
      }).success,
    ).toBe(true);
  });

  test('trigger source accepts last/mark/index, everything else still rejected', () => {
    for (const triggerSource of ['last', 'mark', 'index']) {
      expect(
        perpPlanOrderRequest.safeParse({
          ...base,
          execution: 'market',
          triggerSource,
        }).success,
      ).toBe(true);
    }
    expect(
      perpPlanOrderRequest.safeParse({
        ...base,
        execution: 'market',
        triggerSource: 'premium',
      }).success,
    ).toBe(false);
  });
});

describe('reversePerpPositionRequest (reverse)', () => {
  const base = { exchange: 'okx', symbol: 'BTC-USDT-PERP' };

  test('positionSide is required — it doubles as the replay guard after a successful reverse', () => {
    expect(reversePerpPositionRequest.safeParse(base).success).toBe(false);
    expect(
      reversePerpPositionRequest.safeParse({ ...base, positionSide: 'long' })
        .success,
    ).toBe(true);
  });

  test('does not accept size/price: reverse is always a full-position market order with no tunable parameters', () => {
    const parsed = reversePerpPositionRequest.parse({
      ...base,
      positionSide: 'short',
      quantity: '1',
    });
    expect(parsed).not.toHaveProperty('quantity');
  });
});

describe('reduce-only must not carry a TP/SL strategy', () => {
  const TEMPLATE_ID = '11111111-2222-4333-8444-555555555555';
  const order = {
    exchange: 'okx',
    symbol: 'BTC-USDT-PERP',
    side: 'buy',
    type: 'market',
    quantity: '0.01',
    marginMode: 'cross',
  };

  test('reduceOnly + templateId together → rejected (buy under reduce-only closes a short, so the direction flips)', () => {
    expect(
      perpOrderRequest.safeParse({
        ...order,
        reduceOnly: true,
        templateId: TEMPLATE_ID,
      }).success,
    ).toBe(false);
  });

  test('each alone is valid', () => {
    expect(
      perpOrderRequest.safeParse({ ...order, reduceOnly: true }).success,
    ).toBe(true);
    expect(
      perpOrderRequest.safeParse({ ...order, templateId: TEMPLATE_ID }).success,
    ).toBe(true);
  });

  test('plan orders follow the same rule', () => {
    const plan = {
      exchange: 'okx',
      symbol: 'BTC-USDT-PERP',
      side: 'sell',
      quantity: '0.01',
      triggerPrice: '120000',
      triggerSource: 'mark',
      execution: 'market',
      marginMode: 'cross',
    };
    expect(
      perpPlanOrderRequest.safeParse({
        ...plan,
        reduceOnly: true,
        templateId: TEMPLATE_ID,
      }).success,
    ).toBe(false);
    expect(
      perpPlanOrderRequest.safeParse({ ...plan, reduceOnly: true }).success,
    ).toBe(true);
  });
});

describe('perpTpslCarrier (the single perp TP/SL carrier decision)', () => {
  const fixed = (value: string, ratio = '100') =>
    ({
      kind: 'fixed',
      side: 'tp',
      basis: 'change',
      value,
      ratio,
      exec: 'market',
    }) as const;
  const single = (): RulesSideShape => ({
    mode: 'single',
    rule: fixed('10'),
  });
  const staged = (tail = false): RulesSideShape => ({
    mode: 'staged',
    stages: [fixed('10', '50'), fixed('20', '50')],
    inputIndex: [0, 1],
    ...(tail
      ? {
          tail: {
            kind: 'trailing',
            side: 'tp',
            actBasis: 'change',
            act: '5',
            cbMode: 'ratio',
            cb: '1',
            ratio: '50',
          },
        }
      : {}),
  });
  const trailing = (): RulesSideShape => ({
    mode: 'trailing',
    rule: {
      kind: 'trailing',
      side: 'sl',
      actBasis: 'change',
      cbMode: 'ratio',
      cb: '3',
      ratio: '100',
    },
    partial: false,
  });
  const ofRules = (
    nativeAvailable: boolean,
    sides: { takeProfit?: RulesSideShape; stopLoss?: RulesSideShape },
    breakeven = false,
  ) =>
    perpTpslCarrier({
      nativeAvailable,
      breakeven,
      shape: {
        tp: sides.takeProfit ?? { mode: 'none' },
        sl: sides.stopLoss ?? { mode: 'none' },
      },
    });

  test('native whenever possible: single-stage TP/SL uses the exchange-attached form', () => {
    expect(ofRules(true, { takeProfit: single(), stopLoss: single() })).toBe(
      'native',
    );
  });

  test('an empty template (neither leg) is native too — nothing for the platform to take over', () => {
    expect(ofRules(true, {})).toBe('native');
  });

  test('context that cannot carry native protection (Bitget plan orders) → always platform legs', () => {
    expect(ofRules(false, { takeProfit: single() })).toBe('platform');
    expect(ofRules(false, {})).toBe('platform');
  });

  test('staged / trailing / trailing tail / breakeven: native cannot do it, falls to platform legs', () => {
    expect(ofRules(true, { takeProfit: staged() })).toBe('platform');
    expect(ofRules(true, { stopLoss: trailing() })).toBe('platform');
    expect(ofRules(true, { takeProfit: staged(true) })).toBe('platform');
    expect(
      ofRules(true, { takeProfit: single(), stopLoss: single() }, true),
    ).toBe('platform');
  });

  test('breakeven + single-stage TP → platform in every context', () => {
    for (const nativeAvailable of [true, false]) {
      expect(ofRules(nativeAvailable, { takeProfit: single() }, true)).toBe(
        'platform',
      );
    }
  });

  test('one leg staged + the other single-stage → the whole set goes platform, no mixed placement', () => {
    expect(ofRules(true, { takeProfit: staged(), stopLoss: single() })).toBe(
      'platform',
    );
  });

  describe('protection-set legs', () => {
    const fresh = { kind: 'fixed', origin: { type: 'new' } } as const;
    const keptPlan = {
      kind: 'fixed',
      origin: { type: 'existing', carrier: 'plan' },
    } as const;
    const keptPlatform = {
      kind: 'fixed',
      origin: { type: 'existing', carrier: 'platform' },
    } as const;
    const ofLegs = (
      legs: Parameters<typeof perpTpslCarrier>[0]['legs'],
      { nativeAvailable = true, breakeven = false } = {},
    ) => perpTpslCarrier({ nativeAvailable, breakeven, legs });

    test('fixed legs on a capable account → native', () => {
      expect(ofLegs([fresh, keptPlan])).toBe('native');
    });

    test('a trailing leg, breakeven, or a kept platform leg → platform', () => {
      expect(ofLegs([{ ...fresh, kind: 'trailing' }])).toBe('platform');
      expect(ofLegs([fresh], { breakeven: true })).toBe('platform');
      expect(ofLegs([fresh, keptPlatform])).toBe('platform');
    });

    test('no native capability only matters when new legs are placed', () => {
      expect(ofLegs([fresh], { nativeAvailable: false })).toBe('platform');
      expect(ofLegs([keptPlan], { nativeAvailable: false })).toBe('native');
    });
  });
});
