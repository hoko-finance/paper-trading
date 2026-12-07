import {
  type BreakevenBlocker,
  OPTION_NEW_RULE_DEFAULTS,
  type OptionTpslRule,
  type OptionTriggerPriceSource,
  type PerpTpslRule,
  perpRulesBreakevenBlocker,
  type TpslRulesUpsert,
} from '@hoko/schemas';
import {
  type OptionRulesSubmit,
  optionRulesGate,
} from '@/lib/option-rule-gate';
import {
  newRule,
  type OptionRuleSource,
  type PositionRuleDraft,
  pnum,
  type RuleKind,
  type RuleSide,
} from '@/lib/position-tpsl-rules';
import {
  foldLegacyOptionSource,
  isTpslTriggerSource,
} from '@/lib/trigger-source-labels';

export const DEFAULT_OPTION_SOURCE: OptionRuleSource = 'premium';

function draftFromPerpRule(
  r: PerpTpslRule,
  src: OptionRuleSource,
  id: string,
): PositionRuleDraft {
  if (r.kind === 'trailing') {
    return newRule(r.side, 'trailing', {
      id,
      src,
      basis: 'change',
      pct: r.act,
      cb: r.cb,
      qty: r.ratio,
      exec: 'market',
      open: true,
    });
  }
  if (r.kind === 'breakeven') {
    throw new Error('breakeven rule reached draftFromPerpRule');
  }
  const byPrice = r.basis === 'price';
  return newRule(r.side, 'fixed', {
    id,
    src,
    basis: 'change',
    ...(byPrice ? { byPrice: true, trigger: r.value } : { pct: r.value }),
    qty: r.ratio,
    exec: r.exec,
    limit: r.offsetPct ?? '',
    open: true,
  });
}

export function draftsFromUpsert(initial: TpslRulesUpsert | undefined): {
  rules: PositionRuleDraft[];
  breakevenAfterTp: boolean;
} {
  if (!initial?.optionRules) return { rules: [], breakevenAfterTp: false };
  return {
    rules: initial.optionRules.flatMap((r, i) =>
      r.kind === 'breakeven'
        ? []
        : [
            draftFromPerpRule(
              r,
              foldLegacyOptionSource(r.source ?? DEFAULT_OPTION_SOURCE),
              `seed:${r.side}:${i}`,
            ),
          ],
    ),
    breakevenAfterTp: initial.optionRules.some((r) => r.kind === 'breakeven'),
  };
}

export function draftToPerpRule(r: PositionRuleDraft): PerpTpslRule {
  if (r.kind === 'trailing') {
    return {
      kind: 'trailing',
      side: r.side,
      actBasis: 'change',
      ...(r.side === 'sl' ? {} : { act: r.pct }),
      cbMode: 'ratio',
      cb: r.cb,
      ratio: r.qty,
    };
  }
  return {
    kind: 'fixed',
    side: r.side,
    ...(r.byPrice
      ? { basis: 'price' as const, value: r.trigger }
      : { basis: 'change' as const, value: r.pct }),
    ratio: r.qty,
    exec: r.exec,
    ...(r.exec === 'limit' && r.limit.trim() !== ''
      ? { offsetPct: r.limit }
      : {}),
  };
}

export function unnameableSource(r: PositionRuleDraft): boolean {
  return !isTpslTriggerSource(r.src);
}

export function draftsToRuleList(
  rules: PositionRuleDraft[],
  breakevenAfterTp: boolean,
): OptionRulesSubmit | undefined {
  if (!rules.length) return undefined;
  const perpRules: PerpTpslRule[] = rules.map(draftToPerpRule);
  const srcOf = new Map<PerpTpslRule, OptionTriggerPriceSource>();
  rules.forEach((r, i) => {
    const rule = perpRules[i];
    if (!rule) return;
    if (!isTpslTriggerSource(r.src)) {
      throw new Error(`unnameable option trigger source: ${r.src}`);
    }
    srcOf.set(rule, r.src);
  });
  if (breakevenAfterTp) perpRules.push({ kind: 'breakeven', side: 'sl' });
  const sourceOf = (r: PerpTpslRule) => srcOf.get(r) ?? DEFAULT_OPTION_SOURCE;
  const gate = optionRulesGate({ rules: perpRules, sourceOf });
  if (!gate.ok) return gate;
  return {
    ok: true,
    rules: {
      breakevenAfterTp: false,
      optionRules: perpRules.map(
        (r): OptionTpslRule =>
          r.kind === 'breakeven' ? r : { ...r, source: sourceOf(r) },
      ),
    },
  };
}

export function draftsBreakevenBlocker(
  rules: readonly PositionRuleDraft[],
  ratioOf: (r: PositionRuleDraft) => string = (r) => r.qty,
): BreakevenBlocker | null {
  return perpRulesBreakevenBlocker(
    rules.map((r) => ({ kind: r.kind, side: r.side, ratio: ratioOf(r) })),
  );
}

export function inheritedSource(rules: PositionRuleDraft[]): OptionRuleSource {
  const src = rules[0]?.src;
  return src !== undefined &&
    src !== 'last' &&
    src !== 'mark' &&
    src !== 'index'
    ? src
    : DEFAULT_OPTION_SOURCE;
}

export function optionNewRuleInit(
  rules: PositionRuleDraft[],
): (side: RuleSide, kind: RuleKind) => Partial<PositionRuleDraft> {
  return (side, kind) => {
    const d =
      kind === 'trailing'
        ? OPTION_NEW_RULE_DEFAULTS[side].trailing
        : OPTION_NEW_RULE_DEFAULTS[side].fixed;
    return {
      src: inheritedSource(rules),
      basis: 'change',
      exec: d.exec,
      limit: d.offsetPct,
    };
  };
}

export function crossTriggerPrice(args: {
  ref: number | undefined;
  pct: string;
  kind: 'tp' | 'sl';
  isPut: boolean;
}): number | undefined {
  const { ref, pct, kind, isPut } = args;
  const v = pnum(pct);
  if (ref === undefined || !(ref > 0) || !(v > 0)) return undefined;
  const favorSign = isPut ? -1 : 1;
  const legSign = kind === 'tp' ? favorSign : -favorSign;
  const price = ref * (1 + (legSign * v) / 100);
  return price > 0 ? price : 0;
}

export function premiumSideRef(
  src: 'premium' | 'premium_last' | string,
  entry: number,
  filled: boolean,
  liveMark: number | undefined,
): number | undefined {
  const anchor = entry > 0 ? entry : undefined;
  if (!filled) return anchor;
  if (src === 'premium') return liveMark ?? anchor;
  return undefined;
}
