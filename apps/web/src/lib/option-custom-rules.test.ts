import { describe, expect, test } from 'bun:test';
import {
  BREAKEVEN_BLOCKER_MESSAGE,
  type TpslRule,
  type TpslRulesUpsert,
  tpslRulesUpsert,
} from '@hoko/schemas';
import {
  crossTriggerPrice,
  DEFAULT_OPTION_SOURCE,
  draftsBreakevenBlocker,
  draftsFromUpsert,
  inheritedSource,
  premiumSideRef,
  draftsToRuleList as submitDrafts,
} from '@/lib/option-custom-rules';
import { OPTION_RULES_LOWER_REASON_TEXT } from '@/lib/option-rule-gate';
import {
  newRule,
  type PositionRuleDraft,
  ruleComplete,
} from '@/lib/position-tpsl-rules';
import {
  optionRulesOfLegs,
  optionStrategyLegs,
} from '../../../../packages/schemas/src/planners/legs-testkit';

const draftsToRuleList = (
  rules: PositionRuleDraft[],
  breakeven: boolean,
): ReturnType<typeof submitDrafts> => {
  const out = submitDrafts(rules, breakeven);
  return out?.ok ? { ok: true, rules: optionStrategyLegs(out.rules) } : out;
};

const rule = (r: Partial<TpslRule>): TpslRule => ({
  triggerType: 'market_trigger',
  value: '30',
  execution: 'limit',
  ...r,
});

const prefill = (initial: TpslRulesUpsert | undefined) =>
  draftsFromUpsert(
    initial && {
      breakevenAfterTp: false,
      optionRules: optionRulesOfLegs(initial),
    },
  );

const roundTrip = (initial: TpslRulesUpsert | undefined) => {
  const seed = prefill(initial);
  const out = draftsToRuleList(seed.rules, seed.breakevenAfterTp);
  return out?.ok ? out.rules : undefined;
};
const seedOf = (initial: TpslRulesUpsert | undefined) => prefill(initial).rules;
const submit = (rules: PositionRuleDraft[], breakeven = false) =>
  draftsToRuleList(rules, breakeven);

const patch = (
  rules: PositionRuleDraft[],
  id: string,
  p: Partial<PositionRuleDraft>,
) => rules.map((r) => (r.id === id ? { ...r, ...p } : r));

describe('prefill: each rule copies its own source', () => {
  test('mixed sources come out as is — the TP stays on the premium track instead of following the SL (the original #267 bug)', () => {
    const out = roundTrip({
      takeProfit: rule({ value: '30.21', triggerPriceSource: 'premium' }),
      stopLoss: rule({ value: '30', triggerPriceSource: 'underlying' }),
      breakevenAfterTp: false,
    });
    expect(out?.takeProfit?.triggerPriceSource).toBe('premium');
    expect(out?.takeProfit?.value).toBe('30.21');
    expect(out?.stopLoss?.triggerPriceSource).toBe('underlying');
    expect(out?.stopLoss?.value).toBe('30');
  });

  test('the reverse works too: cross-instrument TP, premium SL', () => {
    const out = roundTrip({
      takeProfit: rule({ triggerPriceSource: 'perp_mark' }),
      stopLoss: rule({ triggerPriceSource: 'premium' }),
      breakevenAfterTp: false,
    });
    expect(out?.takeProfit?.triggerPriceSource).toBe('perp_mark');
    expect(out?.stopLoss?.triggerPriceSource).toBe('premium');
  });

  test('spot on legacy legs is folded into underlying (same number; the form never shows spot)', () => {
    const [r] = seedOf({
      takeProfit: rule({ triggerPriceSource: 'spot' }),
      breakevenAfterTp: false,
    });
    expect(r?.src).toBe('underlying');
  });

  test('default source is premium (same basis as planRulesToSpecs on the server)', () => {
    expect(DEFAULT_OPTION_SOURCE).toBe('premium');
    const [r] = seedOf({
      takeProfit: rule({}),
      breakevenAfterTp: false,
    });
    expect(r?.src).toBe('premium');
  });

  test('with only one leg the list has only one rule; no empty rule is made up for the other side', () => {
    const initial: TpslRulesUpsert = {
      stopLoss: rule({ triggerPriceSource: 'underlying' }),
      breakevenAfterTp: false,
    };
    const rules = seedOf(initial);
    expect(rules.map((r) => r.side)).toEqual(['sl']);
    expect(roundTrip(initial)?.takeProfit).toBeUndefined();
  });

  test('the ratio of a single-stage leg is filled as 100', () => {
    const rules = seedOf({
      takeProfit: rule({}),
      stopLoss: rule({}),
      breakevenAfterTp: false,
    });
    expect(rules.map((r) => r.qty)).toEqual(['100', '100']);
  });

  test('limit concession and execution are copied too; staged / trailing are never misreported as limit', () => {
    const [lim] = seedOf({
      takeProfit: rule({ execution: 'limit', limitOffset: '0.5' }),
      breakevenAfterTp: false,
    });
    expect(lim?.exec).toBe('limit');
    expect(lim?.limit).toBe('0.5');
    const [mkt] = seedOf({
      takeProfit: rule({ execution: 'market' }),
      breakevenAfterTp: false,
    });
    expect(mkt?.exec).toBe('market');
    const staged = seedOf({
      takeProfit: rule({
        execution: 'staged',
        value: undefined,
        stages: [
          { value: '20', ratio: '50' },
          { value: '50', ratio: '50' },
        ],
      }),
      breakevenAfterTp: false,
    });
    expect(staged.map((r) => [r.pct, r.qty, r.exec])).toEqual([
      ['20', '50', 'market'],
      ['50', '50', 'market'],
    ]);
  });
});

describe('submit: the source is taken only from the rule itself', () => {
  test('changing the source of one rule does not touch another (a structural guarantee of the list model)', () => {
    const rules = seedOf({
      takeProfit: rule({ triggerPriceSource: 'premium' }),
      stopLoss: rule({ triggerPriceSource: 'premium' }),
      breakevenAfterTp: false,
    });
    const tpId = rules.find((r) => r.side === 'tp')?.id ?? '';
    const out = submit(patch(rules, tpId, { src: 'perp' }));
    expect(out?.ok && out.rules.takeProfit?.triggerPriceSource).toBe('perp');
    expect(out?.ok && out.rules.stopLoss?.triggerPriceSource).toBe('premium');
  });

  test('no rules at all → undefined (callers disable the submit button on it)', () => {
    expect(submit([])).toBeUndefined();
    const zero = newRule('tp', 'fixed', {
      src: 'premium',
      pct: '0',
      qty: '100',
    });
    expect(ruleComplete(zero, 'offsetPct', 'relative')).toBe(false);
  });

  test('empty concession does not send an empty string (empty = no concession, placed at the reference price at trigger time)', () => {
    const r = newRule('tp', 'fixed', {
      src: 'premium',
      pct: '30',
      exec: 'limit',
      limit: '  ',
    });
    const out = submit([r]);
    expect(out?.ok && out.rules.takeProfit).not.toHaveProperty('limitOffset');
  });

  test('single-stage TP with breakeven cannot be lowered (the first stage closes everything, nothing left to protect)', () => {
    const rules = seedOf({
      takeProfit: rule({ execution: 'market' }),
      stopLoss: rule({ execution: 'market' }),
      breakevenAfterTp: false,
    });
    const out = submit(rules, true);
    expect(out?.ok && out.rules.takeProfit?.execution).toBe('market');
  });

  test('throws when the source cannot be expressed instead of falling back to the default (falling back = silently switching source)', () => {
    const r = newRule('tp', 'fixed', { src: 'mark', pct: '30', qty: '100' });
    expect(() => submit([r])).toThrow();
  });
});

describe('lowering: staged / trailing / breakeven (#326)', () => {
  const fixed = (
    side: 'tp' | 'sl',
    pct: string,
    qty: string,
    init: Partial<PositionRuleDraft> = {},
  ) =>
    newRule(side, 'fixed', {
      src: 'premium',
      basis: 'change',
      pct,
      qty,
      exec: 'market',
      ...init,
    });
  const trail = (side: 'tp' | 'sl', act: string, cb: string, qty: string) =>
    newRule(side, 'trailing', {
      src: 'premium',
      basis: 'change',
      pct: act,
      cb,
      qty,
      exec: 'market',
    });

  test('several fixed rules on one side → staged (stages ordered by increasing move)', () => {
    const out = submit([fixed('tp', '20', '40'), fixed('tp', '60', '60')]);
    expect(out?.ok && out.rules.takeProfit).toMatchObject({
      execution: 'staged',
      stages: [
        { value: '20', ratio: '40' },
        { value: '60', ratio: '60' },
      ],
      triggerPriceSource: 'premium',
    });
  });

  test('limit chosen for a staged TP stage → that stage carries execution / concession; limit on a staged SL stage is still rejected', () => {
    const out = submit([
      fixed('tp', '20', '40', { exec: 'limit', limit: '1' }),
      fixed('tp', '60', '60'),
    ]);
    expect(out?.ok && out.rules.takeProfit?.stages).toEqual([
      { value: '20', ratio: '40', execution: 'limit', limitOffset: '1' },
      { value: '60', ratio: '60' },
    ]);
    expect(
      submit([
        fixed('sl', '20', '40', { exec: 'limit', limit: '1' }),
        fixed('sl', '60', '60'),
      ]),
    ).toEqual({
      ok: false,
      side: 'sl',
      reason: 'staged_limit_unsupported',
    });
  });

  test('two stages with the same move cannot be lowered (triggering at the same moment = one rule split in two)', () => {
    const out = submit([fixed('tp', '20', '40'), fixed('tp', '20', '60')]);
    expect(out).toEqual({ ok: false, side: 'tp', reason: 'duplicate_trigger' });
  });

  test('SL trailing → trailing leg without value; an empty activation move still counts as complete', () => {
    for (const act of ['', '60']) {
      const out = submit([trail('sl', act, '6', '100')]);
      expect(out?.ok && out.rules.stopLoss).toEqual({
        triggerType: 'market_trigger',
        execution: 'trailing',
        trailingOffset: '6',
        triggerPriceSource: 'premium',
      });
    }
  });

  test('a single trailing rule → trailing leg; rejected unless it closes 100%', () => {
    const ok = submit([trail('tp', '60', '6', '100')]);
    expect(ok?.ok && ok.rules.takeProfit).toMatchObject({
      execution: 'trailing',
      value: '60',
      trailingOffset: '6',
    });
    expect(submit([trail('tp', '60', '6', '80')])).toEqual({
      ok: false,
      side: 'tp',
      reason: 'partial_ratio',
    });
  });

  test('fixed TP + trailing → staged + trailing final leg; mixing on the SL side is still rejected', () => {
    const out = submit([fixed('tp', '20', '50'), trail('tp', '60', '6', '50')]);
    expect(out?.ok && out.rules.takeProfit).toEqual({
      triggerType: 'market_trigger',
      execution: 'staged',
      stages: [{ value: '20', ratio: '50' }],
      trailingTail: { value: '60', trailingOffset: '6', ratio: '50' },
      triggerPriceSource: 'premium',
    });
    expect(
      submit([fixed('sl', '20', '50'), trail('sl', '', '6', '50')]),
    ).toEqual({ ok: false, side: 'sl', reason: 'mixed_kinds' });
  });

  test('two rules on one side with different sources → rejected, naming the side', () => {
    const out = submit([
      fixed('tp', '20', '40'),
      fixed('tp', '60', '60', { src: 'underlying' }),
    ]);
    expect(out).toEqual({ ok: false, side: 'tp', reason: 'mixed_sources' });
  });

  test('each side using its own source is still allowed (the #267 check still holds after the relaxation)', () => {
    const out = submit([
      fixed('tp', '20', '100'),
      fixed('sl', '30', '100', { src: 'underlying' }),
    ]);
    expect(out?.ok && out.rules.takeProfit?.triggerPriceSource).toBe('premium');
    expect(out?.ok && out.rules.stopLoss?.triggerPriceSource).toBe(
      'underlying',
    );
  });

  test('breakeven: holds with staged TP, with or without a premium SL', () => {
    const staged = [fixed('tp', '20', '40'), fixed('tp', '60', '60')];
    const ok = submit([...staged, fixed('sl', '30', '100')], true);
    expect(ok?.ok && ok.rules.breakevenAfterTp).toBe(true);
    const bare = submit(staged, true);
    expect(bare?.ok && bare.rules.breakevenAfterTp).toBe(true);
    expect(bare?.ok && bare.rules.stopLoss).toBeUndefined();
    expect(
      submit(
        [...staged, fixed('sl', '30', '100', { src: 'underlying' })],
        true,
      ),
    ).toEqual({
      ok: false,
      side: 'sl',
      reason: 'breakeven_requires_premium',
    });
  });

  test('the breakeven rule is excluded from the "mixed sources on one side" check (it never triggers, only moves the line)', () => {
    const out = submit(
      [
        fixed('tp', '20', '40'),
        fixed('tp', '60', '60'),
        fixed('sl', '30', '100'),
      ],
      true,
    );
    expect(out?.ok).toBe(true);
  });

  test('prefill lifting: staged TP + breakeven survive a round trip without losing information', () => {
    const initial = {
      takeProfit: rule({
        triggerPriceSource: 'premium' as const,
        value: undefined,
        execution: 'staged' as const,
        stages: [
          { value: '20', ratio: '40' },
          { value: '60', ratio: '60' },
        ],
      }),
      stopLoss: rule({
        triggerPriceSource: 'premium' as const,
        value: '30',
        execution: 'market' as const,
      }),
      breakevenAfterTp: true,
    };
    const seed = prefill(initial);
    expect(seed.breakevenAfterTp).toBe(true);
    const back = draftsToRuleList(seed.rules, seed.breakevenAfterTp);
    expect(back?.ok && back.rules).toMatchObject({
      takeProfit: { execution: 'staged' },
      stopLoss: { execution: 'market', value: '30' },
      breakevenAfterTp: true,
    });
  });
});

describe('source of a new rule: inherits the one already in the list (#270 item 3)', () => {
  test('an existing rule using the underlying index price → the new rule lands on the same source', () => {
    const rules = seedOf({
      stopLoss: rule({ triggerPriceSource: 'underlying' }),
      breakevenAfterTp: false,
    });
    expect(inheritedSource(rules)).toBe('underlying');
  });

  test('empty list → the default premium axis', () => {
    expect(inheritedSource([])).toBe('premium');
  });

  test('perp sources never leak onto option legs (falls back to the default when a caller passes the wrong form)', () => {
    expect(inheritedSource([newRule('tp', 'fixed', { src: 'mark' })])).toBe(
      'premium',
    );
  });
});

describe('absolute trigger price of cross-instrument legs (#270 item 2)', () => {
  test('call: TP above, SL below', () => {
    const ref = 100_000;
    expect(
      crossTriggerPrice({ ref, pct: '30', kind: 'tp', isPut: false }),
    ).toBe(130_000);
    expect(
      crossTriggerPrice({ ref, pct: '30', kind: 'sl', isPut: false }),
    ).toBe(70_000);
  });

  test('put: the whole direction flips', () => {
    const ref = 100_000;
    expect(crossTriggerPrice({ ref, pct: '30', kind: 'tp', isPut: true })).toBe(
      70_000,
    );
    expect(crossTriggerPrice({ ref, pct: '30', kind: 'sl', isPut: true })).toBe(
      130_000,
    );
  });

  test('the 30.21% from the #267 incident: at an index price of 81,106 it comes out around 105,568', () => {
    const px = crossTriggerPrice({
      ref: 81_106,
      pct: '30.21',
      kind: 'tp',
      isPut: false,
    });
    expect(px).toBeCloseTo(105_608.13, 1);
  });

  test('no reference price / no move entered → undefined (callers honestly say "Unavailable" instead of inventing a number)', () => {
    expect(
      crossTriggerPrice({
        ref: undefined,
        pct: '30',
        kind: 'tp',
        isPut: false,
      }),
    ).toBeUndefined();
    expect(
      crossTriggerPrice({ ref: 0, pct: '30', kind: 'tp', isPut: false }),
    ).toBeUndefined();
    expect(
      crossTriggerPrice({ ref: 100, pct: '', kind: 'tp', isPut: false }),
    ).toBeUndefined();
  });

  test('results ≤ 0 give 0 (the server skips it as trigger_beyond_zero and the protection cannot be placed)', () => {
    expect(
      crossTriggerPrice({ ref: 100, pct: '100', kind: 'sl', isPut: false }),
    ).toBe(0);
    expect(
      crossTriggerPrice({ ref: 100, pct: '150', kind: 'tp', isPut: true }),
    ).toBe(0);
  });
});

describe('reason copy for failed lowering: carries no side itself', () => {
  test('no reason copy calls itself "TP side" / "SL side"', () => {
    const named = Object.entries(OPTION_RULES_LOWER_REASON_TEXT).filter(
      ([, text]) => text.includes('止盈侧') || text.includes('止损侧'),
    );
    expect(named).toEqual([]);
  });

  test('mixing on the SL side really reaches mixed_kinds (the previous check is not vacuous)', () => {
    const out = draftsToRuleList(
      [
        newRule('sl', 'fixed', {
          src: 'premium',
          basis: 'change',
          pct: '20',
          qty: '50',
          exec: 'market',
        }),
        newRule('sl', 'trailing', {
          src: 'premium',
          basis: 'change',
          pct: '',
          cb: '6',
          qty: '50',
          exec: 'market',
        }),
      ],
      false,
    );
    expect(out).toEqual({ ok: false, side: 'sl', reason: 'mixed_kinds' });
  });
});

describe('entered by price: submits triggerPrice, prefill restores byPrice', () => {
  test('submit: a byPrice rule lands as triggerPrice without value', () => {
    const out = submit([
      newRule('tp', 'fixed', {
        id: 'p1',
        src: 'underlying',
        basis: 'change',
        byPrice: true,
        trigger: '82000',
        pct: '',
        qty: '100',
        exec: 'limit',
      }),
      newRule('sl', 'fixed', {
        id: 's1',
        src: 'underlying',
        basis: 'change',
        pct: '30',
        qty: '100',
        exec: 'market',
      }),
    ]);
    if (!out?.ok) throw new Error('expected ok');
    expect(out.rules.takeProfit).toEqual({
      triggerType: 'market_trigger',
      execution: 'limit',
      triggerPrice: '82000',
      triggerPriceSource: 'underlying',
    });
    expect(out.rules.stopLoss).toMatchObject({ value: '30' });
  });

  test('prefill: a triggerPrice rule → byPrice=true, trigger=that price, pct empty', () => {
    const [draft] = seedOf({
      takeProfit: rule({
        value: undefined,
        triggerPrice: '82000',
        triggerPriceSource: 'underlying',
      }),
      breakevenAfterTp: false,
    });
    expect(draft).toMatchObject({
      side: 'tp',
      src: 'underlying',
      byPrice: true,
      trigger: '82000',
      pct: '',
      qty: '100',
      exec: 'limit',
    });
    expect(
      roundTrip({
        takeProfit: rule({
          value: undefined,
          triggerPrice: '82000',
          triggerPriceSource: 'underlying',
        }),
        breakevenAfterTp: false,
      })?.takeProfit,
    ).toMatchObject({ triggerPrice: '82000' });
  });

  test('completeness: byPrice checks whether trigger is filled, not pct', () => {
    const byPrice = newRule('tp', 'fixed', {
      src: 'underlying',
      byPrice: true,
      trigger: '82000',
      pct: '',
      qty: '100',
    });
    expect(ruleComplete(byPrice, 'offsetPct', 'relative')).toBe(true);
    expect(
      ruleComplete({ ...byPrice, trigger: '' }, 'offsetPct', 'relative'),
    ).toBe(false);
    expect(
      ruleComplete(
        { ...byPrice, byPrice: false, trigger: '', pct: '30' },
        'offsetPct',
        'relative',
      ),
    ).toBe(true);
  });
});

describe('premiumSideRef (absolute premium trigger side reference)', () => {
  test('unfilled order: the entry', () => {
    expect(premiumSideRef('premium', 0.01, false, 0.014)).toBe(0.01);
  });
  test('filled, mark rule: the live mark, entry while it loads', () => {
    expect(premiumSideRef('premium', 0.01, true, 0.014)).toBe(0.014);
    expect(premiumSideRef('premium', 0.01, true, undefined)).toBe(0.01);
  });
  test('filled, last-price rule: not judged on the client', () => {
    expect(premiumSideRef('premium_last', 0.01, true, 0.014)).toBeUndefined();
  });
});

describe('breakeven: the form criterion agrees with the server on every lowerable shape (#1480)', () => {
  const fixed = (side: 'tp' | 'sl', pct: string, qty: string) =>
    newRule(side, 'fixed', {
      src: 'premium',
      basis: 'change',
      pct,
      qty,
      exec: 'market',
    });
  const trail = (side: 'tp' | 'sl', qty: string) =>
    newRule(side, 'trailing', {
      src: 'premium',
      basis: 'change',
      pct: side === 'tp' ? '30' : '',
      cb: '5',
      qty,
      exec: 'market',
    });
  const sl = fixed('sl', '30', '100');
  const cases: [string, PositionRuleDraft[], boolean][] = [
    ['one TP 100% + SL', [fixed('tp', '30', '100'), sl], false],
    ['one TP 50% + SL', [fixed('tp', '30', '50'), sl], true],
    [
      'two TPs 40/60 + SL',
      [fixed('tp', '20', '40'), fixed('tp', '60', '60'), sl],
      true,
    ],
    [
      'two TPs 50/30 + SL',
      [fixed('tp', '20', '50'), fixed('tp', '60', '30'), sl],
      true,
    ],
    ['trailing TP 100% + SL', [trail('tp', '100'), sl], false],
    [
      'TP stage + trailing tail + SL',
      [fixed('tp', '20', '50'), trail('tp', '50'), sl],
      true,
    ],
    [
      'one TP 50% + trailing SL',
      [fixed('tp', '30', '50'), trail('sl', '100')],
      true,
    ],
    ['SL only', [sl], false],
  ];
  test.each(cases)('%s', (_name, rules, holds) => {
    expect(draftsBreakevenBlocker(rules) === null).toBe(holds);
    const lowered = draftsToRuleList(rules, true);
    if (!lowered?.ok) {
      expect(holds).toBe(false);
      return;
    }
    const submitted = submitDrafts(rules, true);
    if (!submitted?.ok) throw new Error('lowered above, so submits too');
    const parsed = tpslRulesUpsert.safeParse(submitted.rules);
    const beIssue =
      !parsed.success &&
      parsed.error.issues.some((i) =>
        Object.values(BREAKEVEN_BLOCKER_MESSAGE).includes(i.message),
      );
    expect(!beIssue).toBe(holds);
    expect(parsed.success).toBe(holds);
  });

  test('the modify dialog passes coins converted to ratios; empty ratio counts as 0', () => {
    const coins = [fixed('tp', '30', '0.5'), sl];
    expect(draftsBreakevenBlocker(coins)).toBeNull();
    expect(draftsBreakevenBlocker(coins, () => '100')).toBe('tp_closes_all');
    expect(draftsBreakevenBlocker([fixed('tp', '30', ''), sl])).toBeNull();
  });
});

describe('submits the rule list (#1491 phase ②)', () => {
  test('each rule carries its own source; breakeven is a rule, not the flag', () => {
    const rules = prefill({
      takeProfit: rule({
        execution: 'staged',
        value: undefined,
        triggerPriceSource: 'perp',
        stages: [
          { value: '20', ratio: '50' },
          { value: '40', ratio: '50' },
        ],
      }),
      stopLoss: rule({ execution: 'market', value: '30' }),
      breakevenAfterTp: true,
    });
    const out = submitDrafts(rules.rules, rules.breakevenAfterTp);
    expect(out?.ok).toBe(true);
    if (!out?.ok) return;
    expect(out.rules.breakevenAfterTp).toBe(false);
    expect(out.rules.takeProfit).toBeUndefined();
    expect(
      out.rules.optionRules?.map((r) => [
        r.side,
        r.kind,
        r.kind === 'breakeven' ? undefined : r.source,
      ]),
    ).toEqual([
      ['tp', 'fixed', 'perp'],
      ['tp', 'fixed', 'perp'],
      ['sl', 'fixed', 'premium'],
      ['sl', 'breakeven', undefined],
    ]);
    expect(tpslRulesUpsert.safeParse(out.rules).success).toBe(true);
    const again = draftsFromUpsert(out.rules);
    expect(again.breakevenAfterTp).toBe(true);
    expect(submitDrafts(again.rules, true)).toEqual(out);
  });
});
