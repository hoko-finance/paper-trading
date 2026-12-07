import { describe, expect, test } from 'bun:test';
import { currentRulesOf } from '../apps/api/src/lib/option-activity';

const rulesWith = (sl: string) => ({
  breakevenAfterTp: false,
  optionRules: [
    {
      kind: 'fixed' as const,
      side: 'tp' as const,
      basis: 'change' as const,
      value: '35',
      ratio: '100',
      exec: 'limit' as const,
      source: 'premium' as const,
    },
    {
      kind: 'fixed' as const,
      side: 'sl' as const,
      basis: 'change' as const,
      value: sl,
      ratio: '100',
      exec: 'market' as const,
      source: 'premium' as const,
    },
  ],
});
const RULES = rulesWith('15');

const rowWith = (tpsl: Record<string, unknown>) =>
  ({ tpsl }) as unknown as Parameters<typeof currentRulesOf>[0];

const bareLeg = (kind: 'tp' | 'sl') =>
  ({
    kind,
    spec: { kind, execution: { type: 'market' } },
  }) as unknown as Parameters<typeof currentRulesOf>[1][number];

const snapshot = { rules: RULES, origin: 'post_attach' as const };

describe('currentRulesOf: the frozen original is a fallback only when something actually backs that direction', () => {
  test('no legs at all (protection canceled) → reports no rules', () => {
    expect(currentRulesOf(rowWith(snapshot), [])).toBeUndefined();
  });

  test('only a take-profit leg left → stop-loss is no longer resurrected from the frozen original (ghost leg)', () => {
    const out = currentRulesOf(rowWith(snapshot), [bareLeg('tp')]);
    expect(out?.takeProfit?.value).toBe('35');
    expect(out?.stopLoss).toBeUndefined();
  });

  test('legs present but not reversible (staged/trailing/unanchored) → falls back to the frozen original as before', () => {
    const out = currentRulesOf(rowWith(snapshot), [
      bareLeg('tp'),
      bareLeg('sl'),
    ]);
    expect(out?.takeProfit?.value).toBe('35');
    expect(out?.stopLoss?.value).toBe('15');
  });

  test('protection on the exchange side (no platform legs) → still falls back per the attached direction', () => {
    const out = currentRulesOf(
      rowWith({
        ...snapshot,
        attached: [{ leg: 'stopLoss', triggerPrice: '0.01' }],
      }),
      [],
    );
    expect(out?.stopLoss?.value).toBe('15');
    expect(out?.takeProfit).toBeUndefined();
  });

  test('currentRules takes precedence over frozen rules (current state after rebinding to custom)', () => {
    const out = currentRulesOf(
      rowWith({
        ...snapshot,
        currentTemplate: 'custom',
        currentRules: rulesWith('8'),
      }),
      [bareLeg('sl')],
    );
    expect(out?.stopLoss?.value).toBe('8');
  });
});

describe('currentRulesOf: cross-contract source legs reversed via refPrice, restoring perp_mark', () => {
  const liveLeg = (
    kind: 'tp' | 'sl',
    trigger: Record<string, unknown>,
    breakevenFloor?: string,
  ) =>
    ({
      kind,
      spec: {
        kind,
        execution: { type: 'market' },
        anchorPremium: '0.04',
        trigger,
      },
      ...(breakevenFloor ? { state: { breakevenFloor } } : {}),
    }) as unknown as Parameters<typeof currentRulesOf>[1][number];

  test('put underlying-index take-profit (down to 95000, anchor 100000) → underlying 5%', () => {
    const r = currentRulesOf(rowWith({ rules: RULES, origin: 'post_attach' }), [
      liveLeg('tp', {
        source: 'underlying',
        direction: 'fallsTo',
        price: '95000',
        refPrice: '100000',
      }),
    ]);
    expect(r?.takeProfit).toMatchObject({
      triggerPriceSource: 'underlying',
      value: '5',
      execution: 'market',
    });
  });

  test('perp + basis mark → perp_mark; the effective line (breakeven floor above the stop) takes precedence over the creation price', () => {
    const r = currentRulesOf(rowWith({ rules: RULES, origin: 'post_attach' }), [
      liveLeg(
        'sl',
        {
          source: 'perp',
          basis: 'mark',
          direction: 'fallsTo',
          price: '95000',
          refPrice: '100000',
        },
        '97000',
      ),
    ]);
    expect(r?.stopLoss).toMatchObject({
      triggerPriceSource: 'perp_mark',
      value: '3',
    });
  });

  test('premium_last legs restore to premium_last (same anchor as premium, same magnitude)', () => {
    const r = currentRulesOf(rowWith({ rules: RULES, origin: 'post_attach' }), [
      liveLeg('tp', {
        source: 'premium_last',
        direction: 'risesTo',
        price: '0.05',
        refPrice: '0.04',
      }),
      liveLeg('sl', {
        source: 'premium_last',
        direction: 'fallsTo',
        price: '0.03',
        refPrice: '0.04',
      }),
    ]);
    expect(r?.takeProfit).toMatchObject({
      triggerPriceSource: 'premium_last',
      value: '25',
    });
    expect(r?.stopLoss).toMatchObject({
      triggerPriceSource: 'premium_last',
      value: '25',
    });
  });

  test('premium legs still convert via anchorPremium', () => {
    const r = currentRulesOf(rowWith({ rules: RULES, origin: 'post_attach' }), [
      liveLeg('tp', {
        source: 'premium',
        direction: 'risesTo',
        price: '0.05',
        refPrice: '0.04',
      }),
    ]);
    expect(r?.takeProfit).toMatchObject({
      triggerPriceSource: 'premium',
      value: '25',
    });
  });
});

describe('currentRulesOf: the breakeven backstop is never raised as a user rule (#1488)', () => {
  const backstop = {
    kind: 'sl',
    spec: {
      kind: 'sl',
      role: 'breakevenBackstop',
      execution: { type: 'market' },
      ratioPct: '100',
      anchorPremium: '0.04',
      trigger: { source: 'premium', direction: 'fallsTo', refPrice: '0.04' },
      breakevenAfterTp: true,
    },
    state: { breakevenApplied: true, breakevenFloor: '0.045' },
  } as unknown as Parameters<typeof currentRulesOf>[1][number];

  test('next to a staged user stop → the stop falls back to the frozen rule, not "stop at the floor"', () => {
    const out = currentRulesOf(rowWith(snapshot), [
      bareLeg('tp'),
      backstop,
      bareLeg('sl'),
    ]);
    expect(out?.stopLoss?.value).toBe('15');
  });

  test('alone (the user stops are gone) → it backs no stop rule', () => {
    const out = currentRulesOf(rowWith(snapshot), [bareLeg('tp'), backstop]);
    expect(out?.stopLoss).toBeUndefined();
  });
});
