import { formatDecimal } from './decimal-format';
import {
  isPremiumAxisSource,
  type OptionTriggerPriceSource,
} from './option-source';
import { sortPerpRulesByDistance } from './rules-check';
import type {
  PerpFixedRule,
  PerpRuleBasis,
  PerpRuleSide,
  PerpTpslRule,
  PerpTrailingRule,
} from './rules-schema';

export type PerpRulesLowerReason =
  | 'basis_unsupported'
  | 'spread_callback_unsupported'
  | 'multiple_trailing'
  | 'partial_ratio'
  | 'staged_limit_unsupported'
  | 'too_many_stages'
  | 'duplicate_trigger'
  | 'sizing_required';

export type OptionRulesLowerReason =
  | PerpRulesLowerReason
  | 'mixed_kinds'
  | 'breakeven_requires_premium';

export const PERP_RULES_MAX_STAGES = 6;

const RATIO_EPS = 1e-9;

export type RulesSideShape =
  | { mode: 'none' }
  | { mode: 'single'; rule: PerpFixedRule }
  | { mode: 'trailing'; rule: PerpTrailingRule; partial: boolean }
  | {
      mode: 'staged';
      stages: PerpFixedRule[];
      inputIndex: number[];
      tail?: PerpTrailingRule;
    };

type SideReason =
  | Exclude<PerpRulesLowerReason, 'sizing_required'>
  | 'mixed_kinds';

export function rulesSideShape(
  rules: readonly PerpTpslRule[],
  side: PerpRuleSide,
  market: 'perp' | 'option',
): { ok: true; shape: RulesSideShape } | { ok: false; reason: SideReason } {
  const option = market === 'option';
  const entered = rules.filter(
    (r): r is PerpFixedRule => r.side === side && r.kind === 'fixed',
  );
  const fixed = sortPerpRulesByDistance(entered);
  const trailing = rules.filter(
    (r): r is PerpTrailingRule => r.side === side && r.kind === 'trailing',
  );
  if (!fixed.length && !trailing.length)
    return { ok: true, shape: { mode: 'none' } };
  if (trailing.length > 1) return { ok: false, reason: 'multiple_trailing' };
  if (option && side === 'sl' && trailing.length && fixed.length)
    return { ok: false, reason: 'mixed_kinds' };

  const t = trailing[0];
  const fromEntry = side === 'sl';
  if (t) {
    if (!fromEntry && t.actBasis !== 'change')
      return { ok: false, reason: 'basis_unsupported' };
    if (t.cbMode !== 'ratio' && option)
      return { ok: false, reason: 'spread_callback_unsupported' };
    if (!fixed.length) {
      const partial = Math.abs(Number(t.ratio) - 100) > RATIO_EPS;
      if (partial && option) return { ok: false, reason: 'partial_ratio' };
      return { ok: true, shape: { mode: 'trailing', rule: t, partial } };
    }
  }

  if (fixed.some((r) => r.basis !== 'change' && r.basis !== 'price'))
    return { ok: false, reason: 'basis_unsupported' };
  const f = fixed[0];
  if (
    f &&
    fixed.length === 1 &&
    !t &&
    !f.staged &&
    Math.abs(Number(f.ratio) - 100) <= RATIO_EPS
  )
    return { ok: true, shape: { mode: 'single', rule: f } };
  if (fixed.length > PERP_RULES_MAX_STAGES)
    return { ok: false, reason: 'too_many_stages' };
  if (side !== 'tp' && fixed.some((r) => r.exec !== 'market'))
    return { ok: false, reason: 'staged_limit_unsupported' };
  if (option) {
    for (const basis of ['change', 'price'] as const) {
      const same = fixed.filter((r) => r.basis === basis);
      for (let i = 1; i < same.length; i++) {
        if (Number(same[i]?.value) <= Number(same[i - 1]?.value))
          return { ok: false, reason: 'duplicate_trigger' };
      }
    }
  }
  return {
    ok: true,
    shape: {
      mode: 'staged',
      stages: fixed,
      inputIndex: fixed.map((r) => entered.indexOf(r)),
      ...(t ? { tail: t } : {}),
    },
  };
}

export interface RulesStrategyShape {
  tp: RulesSideShape;
  sl: RulesSideShape;
  breakeven: boolean;
  breakevenLadder?: boolean;
}

export function rulesStrategyShape(
  rules: readonly PerpTpslRule[],
  market: 'perp' | 'option',
): ({ ok: true } & RulesStrategyShape) | { ok: false; reason: SideReason } {
  const tp = rulesSideShape(rules, 'tp', market);
  if (!tp.ok) return tp;
  const sl = rulesSideShape(rules, 'sl', market);
  if (!sl.ok) return sl;
  const breakeven = rules.some((r) => r.kind === 'breakeven');
  const breakevenLadder = rules.some(
    (r) => r.kind === 'breakeven' && r.mode === 'ladder',
  );
  return {
    ok: true,
    tp: tp.shape,
    sl: sl.shape,
    breakeven,
    ...(breakevenLadder ? { breakevenLadder } : {}),
  };
}

export function sideNeedsPlatform(shape: RulesSideShape): boolean {
  return shape.mode === 'staged' || shape.mode === 'trailing';
}

export function perpRulesNeedLeverage(rules: readonly PerpTpslRule[]): boolean {
  return rules.some((r) => readsBasis(r, 'roi'));
}

export function perpRulesNeedNotional(rules: readonly PerpTpslRule[]): boolean {
  return rules.some((r) => readsBasis(r, 'pnl'));
}

function readsBasis(r: PerpTpslRule, basis: PerpRuleBasis): boolean {
  return (
    (r.kind === 'fixed' && r.basis === basis) ||
    (r.kind === 'trailing' && r.side === 'tp' && r.actBasis === basis)
  );
}

const SIZING_PCT_DP = 8;

export interface PerpRulesSizing {
  leverage?: number | undefined;
  notional?: number | undefined;
}

export function perpRulesAtSizing(
  rules: readonly PerpTpslRule[],
  sizing: PerpRulesSizing,
): PerpTpslRule[] {
  const lev = validSizing(sizing.leverage);
  const notional = validSizing(sizing.notional);
  const toChange = (
    basis: PerpRuleBasis,
    v: string,
    ratio: string,
  ): string | undefined => {
    if (basis === 'roi' && lev !== undefined)
      return formatDecimal(Number(v) / lev, SIZING_PCT_DP);
    if (basis === 'pnl' && notional !== undefined) {
      const slice = (notional * Number(ratio)) / 100;
      return slice > 0
        ? formatDecimal((Number(v) / slice) * 100, SIZING_PCT_DP)
        : undefined;
    }
    return undefined;
  };
  return rules.map((r) => {
    if (r.kind === 'fixed') {
      const value = toChange(r.basis, r.value, r.ratio);
      return value === undefined
        ? r
        : { ...r, basis: 'change' as const, value };
    }
    if (r.kind === 'trailing' && r.side === 'tp' && r.act !== undefined) {
      const act = toChange(r.actBasis, r.act, r.ratio);
      return act === undefined ? r : { ...r, actBasis: 'change' as const, act };
    }
    return r;
  });
}

function validSizing(n: number | undefined): number | undefined {
  return n !== undefined && Number.isFinite(n) && n > 0 ? n : undefined;
}

export function perpRulesDuplicateTrigger(
  rules: readonly PerpTpslRule[],
): boolean {
  const seen = new Set<string>();
  for (const r of rules) {
    if (r.kind !== 'fixed') continue;
    const key = `${r.side}|${r.basis}|${Number(r.value)}`;
    if (seen.has(key)) return true;
    seen.add(key);
  }
  return false;
}

export function perpRulesShape(
  rules: readonly PerpTpslRule[],
  sizing: PerpRulesSizing = {},
):
  | ({ ok: true } & RulesStrategyShape)
  | { ok: false; reason: PerpRulesLowerReason } {
  if (perpRulesDuplicateTrigger(rules))
    return { ok: false, reason: 'duplicate_trigger' };
  const missing =
    (perpRulesNeedLeverage(rules) &&
      validSizing(sizing.leverage) === undefined) ||
    (perpRulesNeedNotional(rules) &&
      validSizing(sizing.notional) === undefined);
  if (missing) {
    const shape = rulesStrategyShape(
      perpRulesAtSizing(rules, { leverage: 1, notional: 1 }),
      'perp',
    );
    return shape.ok
      ? { ok: false, reason: 'sizing_required' }
      : { ok: false, reason: shape.reason as PerpRulesLowerReason };
  }
  const shaped = rulesStrategyShape(perpRulesAtSizing(rules, sizing), 'perp');
  return shaped.ok
    ? shaped
    : { ok: false, reason: shaped.reason as PerpRulesLowerReason };
}

export function perpRulesSaveRejection(
  rules: readonly PerpTpslRule[],
): PerpRulesLowerReason | undefined {
  const shaped = perpRulesShape(rules);
  if (shaped.ok || shaped.reason === 'sizing_required') return undefined;
  return shaped.reason;
}

export type OptionTpslRule = PerpTpslRule & {
  source?: OptionTriggerPriceSource | undefined;
};

export function optionRuleSideSources(rules: readonly OptionTpslRule[]):
  | {
      ok: true;
      sources: { tp: OptionTriggerPriceSource; sl: OptionTriggerPriceSource };
    }
  | { ok: false; side: PerpRuleSide; reason: 'mixed_sources' } {
  const out = {
    tp: 'premium' as OptionTriggerPriceSource,
    sl: 'premium' as OptionTriggerPriceSource,
  };
  for (const side of ['tp', 'sl'] as const) {
    const seen = new Set(
      rules
        .filter((r) => r.side === side && r.kind !== 'breakeven')
        .map((r) => r.source ?? 'premium'),
    );
    if (seen.size > 1) return { ok: false, side, reason: 'mixed_sources' };
    const [only] = [...seen];
    if (only) out[side] = only;
  }
  return { ok: true, sources: out };
}

export type OptionRuleListVerdict =
  | ({
      ok: true;
      sources: { tp: OptionTriggerPriceSource; sl: OptionTriggerPriceSource };
    } & RulesStrategyShape)
  | {
      ok: false;
      side: PerpRuleSide;
      reason: OptionRulesLowerReason | 'mixed_sources';
    };

export function optionRuleListVerdict(
  rules: readonly OptionTpslRule[],
  sourceOf: (rule: OptionTpslRule) => OptionTriggerPriceSource = (r) =>
    r.source ?? 'premium',
): OptionRuleListVerdict {
  const out: {
    tp: RulesSideShape;
    sl: RulesSideShape;
    breakeven: boolean;
    sources: { tp: OptionTriggerPriceSource; sl: OptionTriggerPriceSource };
  } = {
    tp: { mode: 'none' },
    sl: { mode: 'none' },
    breakeven: false,
    sources: { tp: 'premium', sl: 'premium' },
  };
  for (const side of ['tp', 'sl'] as const) {
    const mine = rules.filter((r) => r.side === side);
    if (!mine.length) continue;
    const sources = new Set(
      mine.filter((r) => r.kind !== 'breakeven').map(sourceOf),
    );
    if (sources.size > 1) return { ok: false, side, reason: 'mixed_sources' };
    const [source = 'premium'] = [...sources];
    const shaped = rulesSideShape(mine, side, 'option');
    if (!shaped.ok) return { ok: false, side, reason: shaped.reason };
    out[side] = shaped.shape;
    out.sources[side] = source;
    if (side === 'sl') {
      const breakeven = mine.some((r) => r.kind === 'breakeven');
      if (breakeven && !isPremiumAxisSource(source))
        return { ok: false, side, reason: 'breakeven_requires_premium' };
      out.breakeven = breakeven;
    }
  }
  return { ok: true, ...out };
}
