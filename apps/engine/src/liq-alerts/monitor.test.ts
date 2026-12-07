import { describe, expect, test } from 'bun:test';
import {
  LIQUIDATION_BUCKETS,
  LIQUIDATION_IMMINENT_BUCKET,
  LIQUIDATION_PROTECTED_BUCKET,
} from '@hoko/position-risk';
import type { PositionTpslLeg } from '@hoko/schemas';
import { liquidationAlertDecision, wrongSideStopLossDecision } from './monitor';

const LONG = {
  side: 'long' as const,
  liquidationPrice: 50000,
  entryPrice: 100000,
  quantity: 1,
};

function markAt(used: number): number {
  return 100000 - (100000 - 50000) * (used / 100);
}

const GOOD_LEG: PositionTpslLeg = {
  leg: 'stopLoss',
  orderId: 'algo-1',
  triggerPrice: '55000',
  source: 'mark',
  execution: 'market',
};

function bucketsFiredWith(tpsl: PositionTpslLeg[] | null): number[] {
  const fired: number[] = [];
  for (const used of LIQUIDATION_BUCKETS) {
    const decision = liquidationAlertDecision({
      ...LONG,
      markPrice: markAt(used),
      tpsl,
    });
    if (decision) fired.push(decision.bucketPct);
  }
  return fired;
}

function imminent(tpsl: PositionTpslLeg[] | null): number | undefined {
  return liquidationAlertDecision({ ...LONG, markPrice: 50900, tpsl })
    ?.bucketPct;
}

describe('no protection (or unreadable): all tiers as usual', () => {
  test('empty array (really no SL) → three tiers + the absolute fallback tier all send', () => {
    expect(bucketsFiredWith([])).toEqual([...LIQUIDATION_BUCKETS]);
    expect(imminent([])).toBe(LIQUIDATION_IMMINENT_BUCKET);
  });

  test('tpsl is NULL (not read) → sends all tiers like a naked position, never silenced', () => {
    expect(bucketsFiredWith(null)).toEqual([...LIQUIDATION_BUCKETS]);
    expect(imminent(null)).toBe(LIQUIDATION_IMMINENT_BUCKET);
  });

  test('NULL carries unknown into the notification, so the body never falsely claims "you have a stop-loss"', () => {
    const d = liquidationAlertDecision({
      ...LONG,
      markPrice: markAt(85),
      tpsl: null,
    });
    expect(d?.protection.effective).toBe(false);
    expect(d?.protection.flaws).toEqual(['unknown']);
  });
});

describe('valid protection: downgraded to a single send at the strictest tier', () => {
  test('earlier tiers do not send, the strictest tier sends one', () => {
    expect(bucketsFiredWith([GOOD_LEG])).toEqual([
      LIQUIDATION_PROTECTED_BUCKET,
    ]);
  });

  test('right at the liquidation price, valid protection still sends that one alert', () => {
    const d = liquidationAlertDecision({
      ...LONG,
      markPrice: 50900,
      tpsl: [{ ...GOOD_LEG, triggerPrice: '50600' }],
    });
    expect(d?.protection.effective).toBe(true);
    expect(d?.bucketPct).toBe(LIQUIDATION_IMMINENT_BUCKET);
  });

  test('the downgraded alert carries the trigger price so the body can say "your stop-loss is at X"', () => {
    const d = liquidationAlertDecision({
      ...LONG,
      markPrice: markAt(LIQUIDATION_PROTECTED_BUCKET),
      tpsl: [GOOD_LEG],
    });
    expect(d?.protection.effective).toBe(true);
    expect(d?.protection.triggerPrice).toBe(55000);
  });

  test('once price crosses the SL trigger price, protection is void → back to all tiers', () => {
    const d = liquidationAlertDecision({
      ...LONG,
      markPrice: 54000,
      tpsl: [GOOD_LEG],
    });
    expect(d?.protection.effective).toBe(false);
    expect(d?.protection.flaws).toContain('already_passed');
    expect(d?.bucketPct).toBe(85);
  });
});

describe('invalid protection: all tiers as usual, with the reason', () => {
  test.each([
    [
      '挂在爆仓价的另一侧',
      { ...GOOD_LEG, triggerPrice: '49000' },
      'wrong_side',
    ],
    [
      '限价执行',
      { ...GOOD_LEG, execution: 'limit' as const },
      'limit_execution',
    ],
    ['被交易所暂停', { ...GOOD_LEG, paused: true }, 'paused'],
    ['只覆盖三成', { ...GOOD_LEG, quantity: '0.3' }, 'partial_coverage'],
  ])('%s → all tiers send, flaws names %s', (_label, leg, flaw) => {
    expect(bucketsFiredWith([leg])).toEqual([...LIQUIDATION_BUCKETS]);
    const d = liquidationAlertDecision({
      ...LONG,
      markPrice: markAt(50),
      tpsl: [leg],
    });
    expect(d?.protection.flaws).toContain(flaw as never);
  });
});

describe('still silent when there is nothing to report', () => {
  test('moving out of danger (liquidation price above the mark price instead): no alert with or without an SL', () => {
    for (const tpsl of [null, [], [GOOD_LEG]]) {
      expect(
        liquidationAlertDecision({
          ...LONG,
          liquidationPrice: 110000,
          markPrice: 95000,
          tpsl,
        }),
      ).toBeUndefined();
    }
  });

  test('buffer consumption not yet in the widest tier → no alert', () => {
    expect(
      liquidationAlertDecision({
        ...LONG,
        markPrice: markAt(40),
        tpsl: null,
      }),
    ).toBeUndefined();
  });

  test('missing open price: consumption ratio cannot be computed, only the absolute fallback tier remains', () => {
    const noEntry = { ...LONG, entryPrice: undefined };
    expect(
      liquidationAlertDecision({
        ...noEntry,
        markPrice: markAt(85),
        tpsl: null,
      })?.bucketPct,
    ).toBeUndefined();
    expect(
      liquidationAlertDecision({ ...noEntry, markPrice: 50900, tpsl: null })
        ?.bucketPct,
    ).toBe(LIQUIDATION_IMMINENT_BUCKET);
  });
});

describe('wrong side: independent of tiers', () => {
  const WRONG_LEG: PositionTpslLeg = {
    leg: 'stopLoss',
    orderId: 'algo-2',
    triggerPrice: '49000',
    source: 'mark',
    execution: 'market',
  };

  function wrongSideAt(markPrice: number, liquidationPrice = 50000) {
    return wrongSideStopLossDecision({
      side: 'long',
      markPrice,
      liquidationPrice,
      tpsl: [WRONG_LEG],
    });
  }

  test('alerts even when no tier has been entered: it is not "one tier more dangerous"', () => {
    const mark = markAt(20);
    expect(
      liquidationAlertDecision({ ...LONG, markPrice: mark, tpsl: [WRONG_LEG] }),
    ).toBeUndefined();
    expect(wrongSideAt(mark)?.triggerPrices).toEqual([49000]);
  });

  test('right side / none / unreadable → no alert', () => {
    expect(
      wrongSideStopLossDecision({
        side: 'long',
        markPrice: markAt(20),
        liquidationPrice: 50000,
        tpsl: [GOOD_LEG],
      }),
    ).toBeUndefined();
    for (const tpsl of [[], null]) {
      expect(
        wrongSideStopLossDecision({
          side: 'long',
          markPrice: markAt(20),
          liquidationPrice: 50000,
          tpsl,
        }),
      ).toBeUndefined();
    }
  });

  test('short mirror: SL price above the liquidation price → alerts', () => {
    const d = wrongSideStopLossDecision({
      side: 'short',
      markPrice: 95000,
      liquidationPrice: 100000,
      tpsl: [{ ...WRONG_LEG, triggerPrice: '101000' }],
    });
    expect(d?.triggerPrices).toEqual([101000]);
  });

  test('flip: a liquidation price move turns the same leg from the right side to the wrong side', () => {
    const leg: PositionTpslLeg = { ...WRONG_LEG, triggerPrice: '49000' };
    const ask = (liq: number) =>
      wrongSideStopLossDecision({
        side: 'long',
        markPrice: 60000,
        liquidationPrice: liq,
        tpsl: [leg],
      });
    expect(ask(48000)).toBeUndefined();
    const first = ask(50000);
    expect(first?.triggerPrices).toEqual([49000]);
    expect(ask(48000)).toBeUndefined();
    const again = ask(52000);
    expect(again?.triggerPrices).toEqual([49000]);
    expect(again?.fingerprint).not.toBe(first?.fingerprint);
  });

  test('small liquidation price jitter → fingerprint changes at most once, no spam', () => {
    const seen = new Set<string | undefined>();
    for (let i = 0; i <= 50; i++) {
      seen.add(wrongSideAt(60000, 50000 + i * 10)?.fingerprint);
    }
    expect(seen.size).toBeLessThanOrEqual(2);
  });

  test('user changed the trigger price → fingerprint changes too, one more reminder allowed', () => {
    const a = wrongSideAt(60000)?.fingerprint;
    const b = wrongSideStopLossDecision({
      side: 'long',
      markPrice: 60000,
      liquidationPrice: 50000,
      tpsl: [{ ...WRONG_LEG, triggerPrice: '48000' }],
    })?.fingerprint;
    expect(a).not.toBe(b);
  });

  test('moving out of danger → no alert', () => {
    expect(
      wrongSideStopLossDecision({
        side: 'long',
        markPrice: 40000,
        liquidationPrice: 50000,
        tpsl: [WRONG_LEG],
      }),
    ).toBeUndefined();
  });
});
