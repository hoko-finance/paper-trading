import type { OptionTriggerPriceSource } from './option-source';
import type { DeferredPlanOutcome } from './planners/option';
import {
  type OptionPriceAxis,
  planRulesToSpecs,
  type TpslLegName,
} from './planners/rules';
import type { PerpFixedRule, PerpTpslRule } from './rules-schema';
import { type OptionTpslRule, optionRuleSideSources } from './rules-shape';
import {
  isRetiredSingleLegStrategy,
  type StoredOptionStrategy,
  TPSL_LEGACY_FORMAT_RETIRED,
  type TpslRule,
  warnRetiredStrategy,
} from './tpsl-template';

export function canonicalLimitOffset(v: string): string {
  return String(Math.abs(Number(v)));
}

export function normalizeRuleOffsets<T extends PerpTpslRule>(
  rules: readonly T[],
): T[] {
  return rules.map((r) =>
    r.kind === 'fixed' && r.offsetPct !== undefined
      ? { ...r, offsetPct: canonicalLimitOffset(r.offsetPct) }
      : r,
  );
}

export function optionStrategyOfRules(
  optionRules: readonly OptionTpslRule[],
): StoredOptionStrategy {
  return {
    breakevenAfterTp: false,
    optionRules: normalizeRuleOffsets(optionRules),
  };
}

export interface StoredOptionStrategyRead {
  takeProfit?: TpslRule | null | undefined;
  stopLoss?: TpslRule | null | undefined;
  breakevenAfterTp: boolean;
  optionRules?: readonly OptionTpslRule[] | null | undefined;
  rules?: undefined;
}

const EMPTY: StoredOptionStrategy = { breakevenAfterTp: false };

export function optionStrategyOfTemplateRow(row: {
  scope: 'option' | 'perp';
  rules?: readonly PerpTpslRule[] | null;
}): StoredOptionStrategy {
  if (row.rules && row.scope === 'option')
    return {
      breakevenAfterTp: false,
      optionRules: row.rules as OptionTpslRule[],
    };
  return { ...EMPTY };
}

export function copyStoredOptionStrategy(
  s: StoredOptionStrategyRead,
): StoredOptionStrategy {
  if (s.optionRules)
    return { breakevenAfterTp: false, optionRules: [...s.optionRules] };
  return { ...EMPTY };
}

const SIDE_OF: Record<TpslLegName, 'tp' | 'sl'> = {
  takeProfit: 'tp',
  stopLoss: 'sl',
};

export function optionStrategyLegSources(
  s: StoredOptionStrategyRead,
): Partial<Record<TpslLegName, OptionTriggerPriceSource>> {
  const out: Partial<Record<TpslLegName, OptionTriggerPriceSource>> = {};
  if (!s.optionRules) return out;
  for (const leg of ['takeProfit', 'stopLoss'] as const) {
    const r = s.optionRules.find(
      (x) => x.side === SIDE_OF[leg] && x.kind !== 'breakeven',
    );
    if (r) out[leg] = r.source ?? 'premium';
  }
  return out;
}

export function optionStrategyHasAbsolutePrice(
  s: StoredOptionStrategyRead,
  leg: TpslLegName,
): boolean {
  return (s.optionRules ?? []).some(
    (r): r is PerpFixedRule & OptionTpslRule =>
      r.side === SIDE_OF[leg] && r.kind === 'fixed' && r.basis === 'price',
  );
}

export function planStoredOptionStrategy(
  s: StoredOptionStrategyRead,
  axis: Omit<OptionPriceAxis, 'market' | 'source'>,
  ctx: { legs: readonly TpslLegName[]; ref?: string | undefined },
): DeferredPlanOutcome {
  const skipAll = (reason: string): DeferredPlanOutcome => ({
    specs: [],
    skipped: ctx.legs.map((leg) => ({ leg, reason })),
  });
  if (!s.optionRules) {
    if (!isRetiredSingleLegStrategy(s)) return skipAll('rule_missing');
    if (ctx.ref) warnRetiredStrategy(ctx.ref);
    return skipAll(TPSL_LEGACY_FORMAT_RETIRED);
  }
  const sides = optionRuleSideSources(s.optionRules);
  if (!sides.ok) return skipAll(`rules_rejected:${sides.reason}`);
  const planned = planRulesToSpecs(
    s.optionRules,
    { market: 'option', ...axis, source: sides.sources },
    { legs: ctx.legs },
  );
  if (!planned.ok) return skipAll(`rules_rejected:${planned.reason}`);
  return { specs: planned.specs, skipped: planned.skipped };
}
