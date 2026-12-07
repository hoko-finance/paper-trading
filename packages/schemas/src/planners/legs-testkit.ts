import type { ConditionalSpec } from '../conditional-order';
import type { OptionTriggerPriceSource } from '../option-source';
import type {
  PerpFixedRule,
  PerpRuleBasis,
  PerpRuleSide,
  PerpTpslRule,
  PerpTriggerPriceType,
} from '../rules-schema';
import {
  type OptionRulesLowerReason,
  type OptionTpslRule,
  optionRuleListVerdict,
  optionRuleSideSources,
  type PerpRulesLowerReason,
  type PerpRulesSizing,
  perpRulesShape,
  type RulesSideShape,
} from '../rules-shape';
import type { TpslRule } from '../tpsl-template';
import {
  PERP_RULES_DEFAULT_TRIGGER_SOURCE,
  PERP_SINGLE_LEG_TRIGGER_SOURCE,
} from '../tpsl-trigger-defaults';
import type { DeferredPlanOutcome, OptionRefSource } from './option';
import { planRulesToSpecs, type TpslLegName } from './rules';

type LegName = TpslLegName;

export type RaiseLegsReason = 'trigger_type_unsupported' | 'mixed_sources';
export interface RaisableLeg {
  triggerType: 'market_trigger' | 'order_trigger' | 'rr_ratio';
  triggerPriceSource?: OptionTriggerPriceSource | undefined;
  execution: 'market' | 'limit' | 'staged' | 'trailing';
  value?: string | undefined;
  triggerPrice?: string | undefined;
  limitOffset?: string | undefined;
  stages?:
    | {
        value?: string | undefined;
        triggerPrice?: string | undefined;
        ratio: string;
        execution?: 'limit' | undefined;
        limitOffset?: string | undefined;
      }[]
    | undefined;
  trailingOffset?: string | undefined;
  trailingTail?:
    | { value: string; trailingOffset: string; ratio: string }
    | undefined;
}

function raisedTrigger(leg: {
  value?: string | undefined;
  triggerPrice?: string | undefined;
}): { basis: PerpRuleBasis; value: string } {
  return leg.triggerPrice !== undefined
    ? { basis: 'price', value: leg.triggerPrice }
    : { basis: 'change', value: leg.value ?? '' };
}
export type RaiseLegsResult =
  | {
      ok: true;
      rules: PerpTpslRule[];
      triggerPriceSource: OptionTriggerPriceSource | undefined;
    }
  | { ok: false; reason: RaiseLegsReason };

export function raiseLegsToRules(input: {
  takeProfit?: RaisableLeg | null | undefined;
  stopLoss?: RaisableLeg | null | undefined;
  breakevenAfterTp: boolean;
}): RaiseLegsResult {
  const legs: [PerpRuleSide, RaisableLeg][] = [];
  if (input.takeProfit) legs.push(['tp', input.takeProfit]);
  if (input.stopLoss) legs.push(['sl', input.stopLoss]);

  const sources = new Set(
    legs.map(([, leg]) => leg.triggerPriceSource ?? undefined),
  );
  if (sources.size > 1) return { ok: false, reason: 'mixed_sources' };
  if (legs.some(([, leg]) => leg.triggerType !== 'market_trigger'))
    return { ok: false, reason: 'trigger_type_unsupported' };

  const rules: PerpTpslRule[] = [];
  for (const [side, leg] of legs) {
    if (leg.execution === 'staged') {
      const oneFullStage =
        leg.stages?.length === 1 &&
        !leg.trailingTail &&
        Number(leg.stages[0]?.ratio) === 100;
      for (const s of leg.stages ?? []) {
        const limit = s.execution === 'limit';
        rules.push({
          kind: 'fixed',
          side,
          ...raisedTrigger(s),
          ratio: s.ratio,
          exec: limit ? 'limit' : 'market',
          ...(limit && s.limitOffset !== undefined
            ? { offsetPct: String(Math.abs(Number(s.limitOffset))) }
            : {}),
          ...(oneFullStage ? { staged: true as const } : {}),
        });
      }
      if (leg.trailingTail) {
        rules.push({
          kind: 'trailing',
          side,
          actBasis: 'change',
          act: leg.trailingTail.value,
          cbMode: 'ratio',
          cb: leg.trailingTail.trailingOffset,
          ratio: leg.trailingTail.ratio,
        });
      }
    } else if (leg.execution === 'trailing') {
      rules.push({
        kind: 'trailing',
        side,
        actBasis: 'change',
        ...(leg.value !== undefined ? { act: leg.value } : {}),
        cbMode: 'ratio',
        cb: leg.trailingOffset ?? '',
        ratio: '100',
      });
    } else {
      const offset =
        leg.execution === 'limit' && leg.limitOffset !== undefined
          ? String(Math.abs(Number(leg.limitOffset)))
          : undefined;
      rules.push({
        kind: 'fixed',
        side,
        ...raisedTrigger(leg),
        ratio: '100',
        exec: leg.execution,
        ...(offset !== undefined ? { offsetPct: offset } : {}),
      });
    }
  }
  if (input.breakevenAfterTp) rules.push({ kind: 'breakeven', side: 'sl' });
  return {
    ok: true,
    rules,
    triggerPriceSource: [...sources][0] ?? undefined,
  };
}

function lossyShape(
  legs: {
    takeProfit?: RaisableLeg | null | undefined;
    stopLoss?: RaisableLeg | null | undefined;
  },
  market: 'option' | 'perp',
): string | undefined {
  for (const side of ['takeProfit', 'stopLoss'] as const) {
    const l = legs[side];
    if (!l) continue;
    if (l.triggerType !== 'market_trigger') return 'trigger_type';
    if (
      (l.value !== undefined && l.triggerPrice !== undefined) ||
      (l.execution === 'trailing' && l.triggerPrice !== undefined)
    )
      return 'dirty_value';
    if (l.execution === 'trailing' && !l.trailingOffset)
      return 'trailing_no_cb';
    if (l.execution !== 'staged') continue;
    const stages = l.stages ?? [];
    if (!stages.length) return 'empty_staged';
    if (side === 'stopLoss' && stages.some((s) => s.execution === 'limit'))
      return 'stop_limit_stage';
    if (market === 'option' && side === 'stopLoss' && l.trailingTail)
      return 'stop_tail';
    if (
      stages.some((s) => s.value !== undefined && s.triggerPrice !== undefined)
    )
      return 'dirty_value';
  }
  return undefined;
}

function raiseOrThrow(
  legs: {
    takeProfit?: RaisableLeg | null | undefined;
    stopLoss?: RaisableLeg | null | undefined;
    breakevenAfterTp: boolean;
  },
  market: 'option' | 'perp',
): PerpTpslRule[] {
  const loss = lossyShape(legs, market);
  if (loss) throw new Error(`legs not expressible as a rule list: ${loss}`);
  const raised = raiseLegsToRules(legs);
  if (!raised.ok)
    throw new Error(`legs not expressible as a rule list: ${raised.reason}`);
  return raised.rules;
}

export interface OptionLegsPlanInput {
  rules: {
    takeProfit?: TpslRule | null;
    stopLoss?: TpslRule | null;
    breakevenAfterTp: boolean;
  };
  deferred: { leg: LegName }[];
  anchorPremium: string;
  optionType: 'call' | 'put';
  refPrices: Partial<Record<OptionRefSource, string>>;
  currentPremium?: Partial<Record<'premium' | 'premium_last', string>>;
}

export function planOptionLegs(
  input: OptionLegsPlanInput,
): DeferredPlanOutcome {
  const list: OptionTpslRule[] = [];
  for (const side of ['takeProfit', 'stopLoss'] as const) {
    const leg = input.rules[side];
    if (!leg) continue;
    const source: OptionTriggerPriceSource =
      leg.triggerPriceSource ?? 'premium';
    for (const r of raiseOrThrow(
      {
        [side]: leg as RaisableLeg,
        breakevenAfterTp: side === 'stopLoss' && input.rules.breakevenAfterTp,
      },
      'option',
    ))
      list.push(r.kind === 'breakeven' ? r : { ...r, source });
  }
  if (input.rules.breakevenAfterTp && !input.rules.stopLoss)
    list.push({ kind: 'breakeven', side: 'sl' });
  const sides = optionRuleSideSources(list);
  if (!sides.ok) throw new Error(`mixed sources on ${sides.side}`);
  const planned = planRulesToSpecs(
    list,
    {
      market: 'option',
      optionType: input.optionType,
      anchorPremium: input.anchorPremium,
      refPrices: input.refPrices,
      ...(input.currentPremium ? { currentPremium: input.currentPremium } : {}),
      source: sides.sources,
    },
    { legs: input.deferred.map((d) => d.leg) },
  );
  if (!planned.ok) throw new Error(`rule list rejected: ${planned.reason}`);
  return { specs: planned.specs, skipped: planned.skipped };
}

export type PerpLegNotation = Omit<TpslRule, 'trailingTail'> & {
  trailingRatio?: string;
  trailingCallbackAbs?: string;
  trailingTail?: {
    value: string;
    trailingOffset?: string;
    callbackAbs?: string;
    ratio: string;
  };
};

export interface PerpLegsPlanInput {
  rules: {
    takeProfit?: PerpLegNotation | null;
    stopLoss?: PerpLegNotation | null;
    breakevenAfterTp: boolean;
  };
  side: 'buy' | 'sell';
  anchorPrice: string;
  tickSize?: number;
  triggerSource?: 'last' | 'mark' | 'index';
  baseQty?: string;
  baseManualClosed?: string;
  baseLotId?: string;
  marginMode?: 'cross' | 'isolated';
}

export function planPerpLegs(input: PerpLegsPlanInput): {
  specs: ConditionalSpec[];
  skipped: { leg: LegName; reason: string }[];
} {
  const rules: PerpTpslRule[] = [];
  for (const side of ['takeProfit', 'stopLoss'] as const) {
    const leg = input.rules[side];
    if (!leg) continue;
    const { trailingRatio, trailingCallbackAbs, trailingTail, ...plain } = leg;
    const tailAbs = trailingTail?.callbackAbs;
    const raised = raiseOrThrow(
      {
        [side]: {
          ...plain,
          ...(plain.trailingOffset === undefined && trailingCallbackAbs
            ? { trailingOffset: trailingCallbackAbs }
            : {}),
          ...(trailingTail
            ? {
                trailingTail: {
                  value: trailingTail.value,
                  trailingOffset: trailingTail.trailingOffset ?? tailAbs ?? '',
                  ratio: trailingTail.ratio,
                },
              }
            : {}),
        } as RaisableLeg,
        breakevenAfterTp: false,
      },
      'perp',
    );
    for (const r of raised) {
      if (r.kind !== 'trailing') {
        rules.push(r);
        continue;
      }
      const isTail = Boolean(trailingTail);
      const abs = isTail ? tailAbs : trailingCallbackAbs;
      rules.push({
        ...r,
        ...(abs !== undefined ? { cbMode: 'spread' as const, cb: abs } : {}),
        ...(!isTail && trailingRatio !== undefined
          ? { ratio: trailingRatio }
          : {}),
      });
    }
  }
  if (input.rules.breakevenAfterTp)
    rules.push({ kind: 'breakeven', side: 'sl' });
  const planned = planRulesToSpecs(
    rules,
    {
      market: 'perp',
      side: input.side,
      anchorPrice: input.anchorPrice,
      ...(input.tickSize !== undefined ? { tickSize: input.tickSize } : {}),
      source: input.triggerSource ?? PERP_SINGLE_LEG_TRIGGER_SOURCE,
    },
    {
      ...(input.baseQty !== undefined ? { baseQty: input.baseQty } : {}),
      ...(input.baseManualClosed !== undefined
        ? { baseManualClosed: input.baseManualClosed }
        : {}),
      ...(input.baseLotId !== undefined ? { baseLotId: input.baseLotId } : {}),
      ...(input.marginMode !== undefined
        ? { marginMode: input.marginMode }
        : {}),
    },
  );
  if (!planned.ok) throw new Error(`rule list rejected: ${planned.reason}`);
  return { specs: planned.specs, skipped: planned.skipped };
}

export function optionRulesOfLegs(legs: {
  takeProfit?: TpslRule | null | undefined;
  stopLoss?: TpslRule | null | undefined;
  breakevenAfterTp?: boolean | undefined;
}): OptionTpslRule[] {
  const list: OptionTpslRule[] = [];
  for (const side of ['takeProfit', 'stopLoss'] as const) {
    const leg = legs[side];
    if (!leg) continue;
    const source: OptionTriggerPriceSource =
      leg.triggerPriceSource ?? 'premium';
    for (const r of raiseOrThrow(
      {
        [side]: leg as RaisableLeg,
        breakevenAfterTp: side === 'stopLoss' && Boolean(legs.breakevenAfterTp),
      },
      'option',
    ))
      list.push(r.kind === 'breakeven' ? r : { ...r, source });
  }
  if (legs.breakevenAfterTp && !legs.stopLoss)
    list.push({ kind: 'breakeven', side: 'sl' });
  return list;
}

export interface LoweredStage {
  value?: string;
  triggerPrice?: string;
  ratio: string;
  execution?: 'limit';
  limitOffset?: string;
}

export interface LoweredLeg {
  triggerType: 'market_trigger';
  execution: 'market' | 'limit' | 'staged' | 'trailing';
  value?: string;
  triggerPrice?: string;
  limitOffset?: string;
  stages?: LoweredStage[];
  trailingOffset?: string;
  trailingTail?: {
    value: string;
    trailingOffset?: string;
    callbackAbs?: string;
    ratio: string;
  };
  trailingRatio?: string;
  trailingCallbackAbs?: string;
}

export interface LoweredOptionLeg
  extends Omit<
    LoweredLeg,
    'trailingTail' | 'trailingRatio' | 'trailingCallbackAbs'
  > {
  triggerPriceSource: OptionTriggerPriceSource;
  trailingTail?: { value: string; trailingOffset: string; ratio: string };
}

export interface LoweredOptionRules {
  takeProfit?: LoweredOptionLeg;
  stopLoss?: LoweredOptionLeg;
  breakevenAfterTp: boolean;
}

function legOfShape(
  shape: RulesSideShape,
  side: PerpRuleSide,
): LoweredLeg | undefined {
  const fromEntry = side === 'sl';
  const triggerOf = (r: PerpFixedRule) =>
    r.basis === 'price' ? { triggerPrice: r.value } : { value: r.value };
  if (shape.mode === 'none') return undefined;
  if (shape.mode === 'trailing') {
    const t = shape.rule;
    return {
      triggerType: 'market_trigger',
      execution: 'trailing',
      ...(fromEntry || t.act === undefined ? {} : { value: t.act }),
      ...(t.cbMode === 'spread'
        ? { trailingCallbackAbs: t.cb }
        : { trailingOffset: t.cb }),
      ...(shape.partial ? { trailingRatio: t.ratio } : {}),
    };
  }
  if (shape.mode === 'single') {
    const f = shape.rule;
    return {
      triggerType: 'market_trigger',
      execution: f.exec,
      ...triggerOf(f),
      ...(f.exec === 'limit' && f.offsetPct !== undefined
        ? { limitOffset: f.offsetPct }
        : {}),
    };
  }
  const t = shape.tail;
  return {
    triggerType: 'market_trigger',
    execution: 'staged',
    stages: shape.stages.map(
      (r): LoweredStage => ({
        ...triggerOf(r),
        ratio: r.ratio,
        ...(r.exec === 'limit'
          ? {
              execution: 'limit' as const,
              ...(r.offsetPct !== undefined
                ? { limitOffset: r.offsetPct }
                : {}),
            }
          : {}),
      }),
    ),
    ...(t
      ? {
          trailingTail: {
            value: fromEntry ? '' : (t.act ?? ''),
            ...(t.cbMode === 'spread'
              ? { callbackAbs: t.cb }
              : { trailingOffset: t.cb }),
            ratio: t.ratio,
          },
        }
      : {}),
  };
}

export function lowerPerpRules(
  input: {
    rules: readonly PerpTpslRule[];
    triggerPriceType?: PerpTriggerPriceType | undefined;
  } & PerpRulesSizing,
):
  | {
      ok: true;
      rules: {
        takeProfit?: LoweredLeg;
        stopLoss?: LoweredLeg;
        breakevenAfterTp: boolean;
      };
      triggerSource: PerpTriggerPriceType;
    }
  | { ok: false; reason: PerpRulesLowerReason } {
  const shaped = perpRulesShape(input.rules, input);
  if (!shaped.ok) return shaped;
  const tp = legOfShape(shaped.tp, 'tp');
  const sl = legOfShape(shaped.sl, 'sl');
  return {
    ok: true,
    rules: {
      ...(tp ? { takeProfit: tp } : {}),
      ...(sl ? { stopLoss: sl } : {}),
      breakevenAfterTp: shaped.breakeven,
    },
    triggerSource: input.triggerPriceType ?? PERP_RULES_DEFAULT_TRIGGER_SOURCE,
  };
}

function optionLegOf(
  leg: LoweredLeg | undefined,
  source: OptionTriggerPriceSource,
): LoweredOptionLeg | undefined {
  if (!leg) return undefined;
  const {
    trailingTail,
    trailingRatio: _ratio,
    trailingCallbackAbs: _abs,
    ...rest
  } = leg;
  return {
    ...rest,
    ...(trailingTail
      ? {
          trailingTail: {
            value: trailingTail.value,
            trailingOffset: trailingTail.trailingOffset ?? '',
            ratio: trailingTail.ratio,
          },
        }
      : {}),
    triggerPriceSource: source,
  };
}

export function lowerOptionRuleList(
  rules: readonly OptionTpslRule[],
  sourceOf?: (rule: OptionTpslRule) => OptionTriggerPriceSource,
):
  | { ok: true; rules: LoweredOptionRules }
  | {
      ok: false;
      side: PerpRuleSide;
      reason: OptionRulesLowerReason | 'mixed_sources';
    } {
  const verdict = optionRuleListVerdict(rules, sourceOf);
  if (!verdict.ok) return verdict;
  const tp = optionLegOf(legOfShape(verdict.tp, 'tp'), verdict.sources.tp);
  const sl = optionLegOf(legOfShape(verdict.sl, 'sl'), verdict.sources.sl);
  return {
    ok: true,
    rules: {
      ...(tp ? { takeProfit: tp } : {}),
      ...(sl ? { stopLoss: sl } : {}),
      breakevenAfterTp: verdict.breakeven,
    },
  };
}

export function lowerOptionRules(input: {
  rules: readonly PerpTpslRule[];
  triggerPriceSource: OptionTriggerPriceSource;
}):
  | { ok: true; rules: LoweredOptionRules }
  | { ok: false; reason: OptionRulesLowerReason } {
  const out = lowerOptionRuleList(input.rules, () => input.triggerPriceSource);
  if (out.ok) return out;
  if (out.reason === 'mixed_sources') throw new Error('unreachable');
  return { ok: false, reason: out.reason };
}

export function optionStrategyLegs(s: {
  breakevenAfterTp?: boolean;
  optionRules?: readonly OptionTpslRule[] | null | undefined;
}): LoweredOptionRules {
  if (!s.optionRules) return { breakevenAfterTp: false };
  const lowered = lowerOptionRuleList(s.optionRules);
  return lowered.ok ? lowered.rules : { breakevenAfterTp: false };
}
