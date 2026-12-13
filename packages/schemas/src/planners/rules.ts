import { absDistanceWithinBound } from '../abs-distance-bound';
import { withBreakevenBackstop } from '../breakeven-backstop';
import type {
  ConditionalExecution,
  ConditionalSpec,
  ConditionalTrigger,
} from '../conditional-order';
import { formatGridDecimal } from '../decimal-format';
import {
  isPremiumAxisSource,
  type OptionTriggerPriceSource,
} from '../option-source';
import { alignTriggerAwayFromAnchor, perpLegUp } from '../perp-leg-math';
import {
  isValidCallbackPct,
  type PerpFixedRule,
  type PerpRuleSide,
  type PerpRuleTriggerSources,
  type PerpTpslRule,
  type PerpTrailingRule,
  type PerpTriggerPriceType,
  perpRuleTriggerSources,
} from '../rules-schema';
import {
  type OptionRulesLowerReason,
  type PerpRulesLowerReason,
  type PerpRulesSizing,
  perpRulesShape,
  type RulesSideShape,
  rulesStrategyShape,
} from '../rules-shape';
import {
  isRetiredSingleLegStrategy,
  isValidLimitOffset,
  warnRetiredStrategy,
} from '../tpsl-template';
import { optionAxisFavorableUp } from '../trailing-line';
import type { OptionRefSource } from './option';
import { decStr } from './shared';

export type TpslLegName = 'takeProfit' | 'stopLoss';

export interface PerpPriceAxis {
  market: 'perp';
  side: 'buy' | 'sell';
  anchorPrice: string;
  tickSize?: number | undefined;
  source?: PerpTriggerPriceType | PerpRuleTriggerSources | undefined;
}

export interface OptionPriceAxis {
  market: 'option';
  optionType: 'call' | 'put';
  source:
    | OptionTriggerPriceSource
    | { tp: OptionTriggerPriceSource; sl: OptionTriggerPriceSource };
  anchorPremium: string;
  refPrices: Partial<Record<OptionRefSource, string>>;
  currentPremium?: Partial<Record<'premium' | 'premium_last', string>>;
}

export type RulesPriceAxis = PerpPriceAxis | OptionPriceAxis;

export interface PerpRulesPlanCtx {
  sizing?: PerpRulesSizing;
  baseQty?: string;
  baseManualClosed?: string;
  baseLotId?: string;
  marginMode?: 'cross' | 'isolated';
}

export interface OptionRulesPlanCtx {
  legs?: readonly TpslLegName[];
}

export interface RulesPlanSkip {
  leg: TpslLegName;
  reason: string;
}

export type RulesPlanOutcome<R extends string, Extra = unknown> =
  | ({
      ok: true;
      specs: ConditionalSpec[];
      skipped: RulesPlanSkip[];
    } & Extra)
  | { ok: false; reason: R };

export type PerpRulesPlanOutcome = RulesPlanOutcome<
  PerpRulesLowerReason,
  { triggerSource: PerpTriggerPriceType }
>;
export type OptionRulesPlanOutcome = RulesPlanOutcome<OptionRulesLowerReason>;

export function planRulesToSpecs(
  rules: readonly PerpTpslRule[],
  axis: PerpPriceAxis,
  ctx?: PerpRulesPlanCtx,
): PerpRulesPlanOutcome;
export function planRulesToSpecs(
  rules: readonly PerpTpslRule[],
  axis: OptionPriceAxis,
  ctx?: OptionRulesPlanCtx,
): OptionRulesPlanOutcome;
export function planRulesToSpecs(
  rules: readonly PerpTpslRule[],
  axis: RulesPriceAxis,
  ctx: PerpRulesPlanCtx | OptionRulesPlanCtx = {},
): PerpRulesPlanOutcome | OptionRulesPlanOutcome {
  return axis.market === 'perp'
    ? planPerp(rules, axis, ctx as PerpRulesPlanCtx)
    : planOption(rules, axis, ctx as OptionRulesPlanCtx);
}

function fixedExecution(r: PerpFixedRule): ConditionalExecution {
  return r.exec === 'limit'
    ? {
        type: 'limit',
        ...(r.offsetPct !== undefined && isValidLimitOffset(r.offsetPct)
          ? { limitOffsetPct: r.offsetPct }
          : {}),
      }
    : { type: 'market' };
}

function activationPctOf(t: PerpTrailingRule, fromEntry: boolean): number {
  return fromEntry || t.act === undefined ? 0 : Number(t.act);
}

const sideOf = (leg: TpslLegName): PerpRuleSide =>
  leg === 'takeProfit' ? 'tp' : 'sl';

function planPerp(
  rules: readonly PerpTpslRule[],
  axis: PerpPriceAxis,
  ctx: PerpRulesPlanCtx,
): PerpRulesPlanOutcome {
  const shaped = perpRulesShape(rules, ctx.sizing);
  if (!shaped.ok) return shaped;
  const sources: PerpRuleTriggerSources =
    typeof axis.source === 'object'
      ? axis.source
      : perpRuleTriggerSources({ triggerPriceType: axis.source });
  const source = sources.strategy;
  const shapes: Record<TpslLegName, RulesSideShape> = {
    takeProfit: shaped.tp,
    stopLoss: shaped.sl,
  };
  const specs: ConditionalSpec[] = [];
  const skipped: RulesPlanSkip[] = [];
  const done = (out: ConditionalSpec[]) => ({
    ok: true as const,
    specs: out,
    skipped,
    triggerSource: source,
  });

  const anchor = Number(axis.anchorPrice);
  if (!(anchor > 0)) {
    for (const leg of ['takeProfit', 'stopLoss'] as const) {
      if (shapes[leg].mode !== 'none')
        skipped.push({ leg, reason: 'no_anchor' });
    }
    return done(specs);
  }
  const tick = axis.tickSize ?? 0;
  const favorUp = axis.side === 'buy';
  const common = {
    anchorPremium: axis.anchorPrice,
    positionSide: favorUp ? ('long' as const) : ('short' as const),
    ...(ctx.baseQty !== undefined ? { baseQty: ctx.baseQty } : {}),
    ...(ctx.baseManualClosed !== undefined
      ? { baseManualClosed: ctx.baseManualClosed }
      : {}),
    ...(ctx.baseLotId !== undefined ? { baseLotId: ctx.baseLotId } : {}),
    ...(ctx.marginMode !== undefined ? { marginMode: ctx.marginMode } : {}),
  };

  const trailingSpec = (args: {
    kind: 'tp' | 'sl';
    rule: PerpTrailingRule;
    ratioPct: string;
    stageIndex?: number;
    breakevenFlag: { breakevenAfterTp?: boolean; breakevenMode?: 'ladder' };
  }): { ok: true; spec: ConditionalSpec } | { ok: false; reason: string } => {
    const fromEntry = args.kind === 'sl';
    const activationPct = activationPctOf(args.rule, fromEntry);
    const abs = args.rule.cbMode === 'spread' ? args.rule.cb : undefined;
    const callback = args.rule.cbMode === 'spread' ? undefined : args.rule.cb;
    if (!fromEntry && !(activationPct > 0))
      return { ok: false, reason: 'trailing_params_missing' };
    const activation = fromEntry
      ? anchor
      : alignTriggerAwayFromAnchor(
          anchor * (1 + (favorUp ? 1 : -1) * (activationPct / 100)),
          anchor,
          favorUp,
          tick,
        );
    if (activation === undefined)
      return { ok: false, reason: 'activation_beyond_zero' };
    if (
      abs !== undefined &&
      !absDistanceWithinBound({
        distance: Number(abs),
        reference: activation,
        lineBelow: favorUp,
      })
    )
      return { ok: false, reason: 'callback_beyond_zero' };
    let hardStop: number | undefined;
    if (fromEntry) {
      const cb = Number(abs ?? callback);
      if (abs !== undefined ? !(cb > 0) : !isValidCallbackPct(cb))
        return { ok: false, reason: 'trailing_params_missing' };
      const distance = abs !== undefined ? cb : anchor * (cb / 100);
      hardStop = alignTriggerAwayFromAnchor(
        anchor + (favorUp ? -1 : 1) * distance,
        anchor,
        !favorUp,
        tick,
      );
      if (hardStop === undefined)
        return { ok: false, reason: 'hard_stop_beyond_zero' };
    }
    return {
      ok: true,
      spec: {
        kind: args.kind,
        trigger: {
          source,
          direction: favorUp ? 'risesTo' : 'fallsTo',
          refPrice: decStr(anchor),
        },
        execution: { type: 'market' },
        ratioPct: args.ratioPct,
        ...(args.stageIndex !== undefined
          ? { stageIndex: args.stageIndex }
          : {}),
        trailing: {
          activationPrice: formatGridDecimal(activation, tick),
          ...(abs !== undefined
            ? { callbackAbs: abs }
            : { callbackPct: callback }),
          ...(hardStop !== undefined
            ? { hardStopPrice: formatGridDecimal(hardStop, tick) }
            : {}),
        },
        ...common,
        ...args.breakevenFlag,
      },
    };
  };

  const fixedPct = (r: PerpFixedRule) =>
    r.basis === 'price' ? Number.NaN : Number(r.value);

  for (const leg of ['stopLoss', 'takeProfit'] as const) {
    const shape = shapes[leg];
    if (shape.mode === 'none') continue;
    const kind = sideOf(leg);
    const breakevenFlag: {
      breakevenAfterTp?: boolean;
      breakevenMode?: 'ladder';
    } =
      kind === 'sl' && shaped.breakeven && shaped.tp.mode !== 'none'
        ? {
            breakevenAfterTp: true,
            ...(shaped.breakevenLadder ? { breakevenMode: 'ladder' } : {}),
          }
        : {};
    const up = perpLegUp(leg, axis.side);
    const direction: ConditionalTrigger['direction'] = up
      ? 'risesTo'
      : 'fallsTo';

    if (shape.mode === 'staged') {
      let produced = 0;
      const skip = (reason: string) => {
        if (!skipped.some((s) => s.leg === leg && s.reason === reason))
          skipped.push({ leg, reason });
      };
      for (const [i, stage] of shape.stages.entries()) {
        const n = shape.inputIndex[i] ?? i;
        const pct = fixedPct(stage);
        if (!(pct > 0)) {
          skip(`stage_${n}_invalid`);
          continue;
        }
        if (kind === 'sl' && pct >= 100) {
          skip('sl_beyond_max_loss');
          continue;
        }
        const raw = anchor * (1 + (up ? pct : -pct) / 100);
        const price = alignTriggerAwayFromAnchor(raw, anchor, up, tick);
        if (price === undefined) {
          skip(`stage_${n}_beyond_zero`);
          continue;
        }
        produced += 1;
        specs.push({
          kind,
          trigger: {
            source: sources[kind],
            direction,
            price: formatGridDecimal(price, tick),
            refPrice: decStr(anchor),
          },
          execution: kind === 'tp' ? fixedExecution(stage) : { type: 'market' },
          ratioPct: stage.ratio,
          stageIndex: i,
          ...common,
          ...breakevenFlag,
        });
      }
      if (shape.tail) {
        const r = trailingSpec({
          kind,
          rule: shape.tail,
          ratioPct: shape.tail.ratio,
          stageIndex: shape.stages.length,
          breakevenFlag,
        });
        if (r.ok) {
          produced += 1;
          specs.push(r.spec);
        } else skip(r.reason);
      }
      if (!produced && !skipped.some((s) => s.leg === leg))
        skipped.push({ leg, reason: 'template_invalid' });
      continue;
    }

    if (shape.mode === 'trailing') {
      const r = trailingSpec({
        kind,
        rule: shape.rule,
        ratioPct: shape.partial ? shape.rule.ratio : '100',
        ...(shape.partial ? { stageIndex: 0 } : {}),
        breakevenFlag,
      });
      if (r.ok) specs.push(r.spec);
      else skipped.push({ leg, reason: r.reason });
      continue;
    }

    const pct = fixedPct(shape.rule);
    if (!(pct > 0)) {
      skipped.push({ leg, reason: 'invalid_trigger_value' });
      continue;
    }
    if (kind === 'sl' && pct >= 100) {
      skipped.push({ leg, reason: 'sl_beyond_max_loss' });
      continue;
    }
    const raw = anchor * (1 + (up ? pct : -pct) / 100);
    const price = alignTriggerAwayFromAnchor(raw, anchor, up, tick);
    if (price === undefined) {
      skipped.push({ leg, reason: 'trigger_beyond_zero' });
      continue;
    }
    specs.push({
      kind,
      trigger: {
        source: sources[kind],
        direction,
        price: formatGridDecimal(price, tick),
        refPrice: decStr(anchor),
      },
      execution: fixedExecution(shape.rule),
      ratioPct: '100',
      ...common,
      ...breakevenFlag,
    });
  }
  return done(
    withBreakevenBackstop(specs, {
      breakeven:
        shaped.breakeven &&
        shaped.tp.mode !== 'none' &&
        shaped.sl.mode === 'none',
      ...(shaped.breakevenLadder ? { ladder: true } : {}),
      source: sources.sl,
    }),
  );
}

function planOption(
  rules: readonly PerpTpslRule[],
  axis: OptionPriceAxis,
  ctx: OptionRulesPlanCtx,
): OptionRulesPlanOutcome {
  const sourceOf = (side: PerpRuleSide): OptionTriggerPriceSource =>
    typeof axis.source === 'string' ? axis.source : axis.source[side];
  const shaped = rulesStrategyShape(rules, 'option');
  if (!shaped.ok) return shaped;
  if (shaped.breakeven && !isPremiumAxisSource(sourceOf('sl')))
    return { ok: false, reason: 'breakeven_requires_premium' };
  const shapes: Record<TpslLegName, RulesSideShape> = {
    takeProfit: shaped.tp,
    stopLoss: shaped.sl,
  };
  const wanted = new Set<TpslLegName>(
    ctx.legs ??
      (['takeProfit', 'stopLoss'] as const).filter(
        (l) => shapes[l].mode !== 'none',
      ),
  );
  const specs: ConditionalSpec[] = [];
  const skipped: RulesPlanSkip[] = [];

  for (const leg of ['takeProfit', 'stopLoss'] as const) {
    if (!wanted.has(leg)) continue;
    const shape = shapes[leg];
    if (shape.mode === 'none') {
      skipped.push({ leg, reason: 'rule_missing' });
      continue;
    }
    const kind = sideOf(leg);
    const source = sourceOf(kind);
    const triggerSource = source === 'perp_mark' ? 'perp' : source;
    const basis = source === 'perp_mark' ? ({ basis: 'mark' } as const) : {};
    const premiumAxis = isPremiumAxisSource(source);
    const favorSign = optionAxisFavorableUp(source, axis.optionType) ? 1 : -1;
    const legSign = kind === 'tp' ? favorSign : -favorSign;
    const direction: ConditionalTrigger['direction'] =
      legSign > 0 ? 'risesTo' : 'fallsTo';
    const ref = premiumAxis ? axis.anchorPremium : axis.refPrices[source];
    if (!ref || !(Number(ref) > 0)) {
      skipped.push({ leg, reason: `no_ref_price:${source}` });
      continue;
    }
    const refNum = Number(ref);
    const breakevenFlag =
      kind === 'sl' && shaped.breakeven && shaped.tp.mode !== 'none'
        ? { breakevenAfterTp: true }
        : {};
    const liveNum = premiumAxis
      ? Number(
          axis.currentPremium?.[source as 'premium' | 'premium_last'] ??
            Number.NaN,
        )
      : Number.NaN;
    const sideRef = liveNum > 0 ? liveNum : refNum;
    const absoluteOf = (raw: string): number | undefined => {
      const price = Number(raw);
      if (!(price > 0)) return undefined;
      const onRightSide = legSign > 0 ? price > sideRef : price < sideRef;
      return onRightSide ? price : undefined;
    };

    if (shape.mode === 'staged') {
      const resolved: {
        i: number;
        stage: PerpFixedRule;
        price: number;
        absolute: boolean;
      }[] = [];
      shape.stages.forEach((stage, i) => {
        const n = shape.inputIndex[i] ?? i;
        if (stage.basis === 'price') {
          const price = absoluteOf(stage.value);
          if (price === undefined)
            skipped.push({ leg, reason: `stage_${n}_price_crossed` });
          else resolved.push({ i, stage, price, absolute: true });
          return;
        }
        const price = refNum * (1 + (legSign * Number(stage.value)) / 100);
        if (!(price > 0))
          skipped.push({ leg, reason: `stage_${n}_beyond_zero` });
        else resolved.push({ i, stage, price, absolute: false });
      });
      resolved.sort(
        (a, b) =>
          Math.abs(a.price - refNum) - Math.abs(b.price - refNum) || a.i - b.i,
      );
      const legSpecsFrom = specs.length;
      resolved.forEach((r, stageIndex) => {
        specs.push({
          kind,
          trigger: {
            source: triggerSource,
            ...basis,
            direction,
            price: decStr(r.price),
            refPrice: decStr(refNum),
            ...(r.absolute ? { absolute: true } : {}),
          },
          execution:
            kind === 'tp' ? fixedExecution(r.stage) : { type: 'market' },
          ratioPct: r.stage.ratio,
          anchorPremium: axis.anchorPremium,
          stageIndex,
          ...breakevenFlag,
        });
      });
      const tail = shape.tail;
      if (tail) {
        const fromEntry = kind === 'sl';
        const act = activationPctOf(tail, fromEntry);
        const cb = Number(tail.cb);
        const activation = refNum * (1 + (favorSign * act) / 100);
        const bad =
          kind !== 'tp'
            ? 'not_take_profit'
            : !(act > 0) || !isValidCallbackPct(cb)
              ? 'params_missing'
              : !(activation > 0)
                ? 'activation_beyond_zero'
                : undefined;
        if (bad) {
          specs.splice(legSpecsFrom);
          skipped.push({ leg, reason: `trailing_tail_${bad}` });
          continue;
        }
        specs.push({
          kind,
          trigger: {
            source: triggerSource,
            ...basis,
            direction: favorSign > 0 ? 'risesTo' : 'fallsTo',
            refPrice: decStr(refNum),
          },
          execution: { type: 'market' },
          ratioPct: tail.ratio,
          trailing: {
            activationPrice: decStr(activation),
            callbackPct: tail.cb,
          },
          anchorPremium: axis.anchorPremium,
          stageIndex: resolved.length,
          ...breakevenFlag,
        });
      }
      continue;
    }

    if (shape.mode === 'trailing') {
      const fromEntry = kind === 'sl';
      const activationPct = activationPctOf(shape.rule, fromEntry);
      const callback = shape.rule.cb;
      if (!fromEntry && !(activationPct > 0)) {
        skipped.push({ leg, reason: 'trailing_params_missing' });
        continue;
      }
      const activation = fromEntry
        ? refNum
        : refNum * (1 + (favorSign * activationPct) / 100);
      if (!(activation > 0)) {
        skipped.push({ leg, reason: 'activation_beyond_zero' });
        continue;
      }
      let hardStop: number | undefined;
      if (fromEntry) {
        const cb = Number(callback);
        if (!isValidCallbackPct(cb)) {
          skipped.push({ leg, reason: 'trailing_params_missing' });
          continue;
        }
        hardStop = refNum * (1 - (favorSign * cb) / 100);
        if (!(hardStop > 0)) {
          skipped.push({ leg, reason: 'hard_stop_beyond_zero' });
          continue;
        }
      }
      specs.push({
        kind,
        trigger: {
          source: triggerSource,
          ...basis,
          direction: favorSign > 0 ? 'risesTo' : 'fallsTo',
          refPrice: decStr(refNum),
        },
        execution: { type: 'market' },
        ratioPct: '100',
        trailing: {
          activationPrice: decStr(activation),
          callbackPct: callback,
          ...(hardStop !== undefined
            ? { hardStopPrice: decStr(hardStop) }
            : {}),
        },
        anchorPremium: axis.anchorPremium,
        ...breakevenFlag,
      });
      continue;
    }

    const rule = shape.rule;
    let price: number;
    const absoluteTrigger = rule.basis === 'price';
    if (absoluteTrigger) {
      const abs = absoluteOf(rule.value);
      if (abs === undefined) {
        skipped.push({ leg, reason: 'trigger_price_crossed' });
        continue;
      }
      price = abs;
    } else {
      const pct = Number(rule.value);
      if (!(pct > 0)) {
        skipped.push({ leg, reason: 'invalid_trigger_value' });
        continue;
      }
      if (kind === 'sl' && premiumAxis && pct >= 100) {
        skipped.push({ leg, reason: 'sl_beyond_max_loss' });
        continue;
      }
      price = refNum * (1 + (legSign * pct) / 100);
      if (!(price > 0)) {
        skipped.push({ leg, reason: 'trigger_beyond_zero' });
        continue;
      }
    }
    specs.push({
      kind,
      trigger: {
        source: triggerSource,
        ...basis,
        direction,
        price: decStr(price),
        refPrice: decStr(refNum),
        ...(absoluteTrigger ? { absolute: true } : {}),
      },
      execution: fixedExecution(rule),
      ratioPct: '100',
      anchorPremium: axis.anchorPremium,
      ...breakevenFlag,
    });
  }
  return {
    ok: true,
    specs: withBreakevenBackstop(specs, {
      breakeven:
        shaped.breakeven &&
        shaped.tp.mode !== 'none' &&
        shaped.sl.mode === 'none',
      ...(isPremiumAxisSource(sourceOf('sl'))
        ? { source: sourceOf('sl') as 'premium' | 'premium_last' }
        : {}),
    }),
    skipped,
  };
}

export interface StoredPerpStrategy {
  rules?: readonly PerpTpslRule[] | null | undefined;
  triggerPriceType?: string | null | undefined;
  tpTriggerPriceType?: string | null | undefined;
  slTriggerPriceType?: string | null | undefined;
  takeProfit?: unknown;
  stopLoss?: unknown;
  breakevenAfterTp?: boolean | null | undefined;
}

export function planStoredPerpStrategy(
  strategy: StoredPerpStrategy,
  market: Omit<PerpPriceAxis, 'source'>,
  ctx: PerpRulesPlanCtx & { ref?: string | undefined } = {},
): PerpRulesPlanOutcome {
  const sources = perpRuleTriggerSources(strategy);
  const { ref, ...planCtx } = ctx;
  if (!strategy.rules) {
    if (ref && isRetiredSingleLegStrategy(strategy)) warnRetiredStrategy(ref);
    return {
      ok: true,
      specs: [],
      skipped: [],
      triggerSource: sources.strategy,
    };
  }
  return planRulesToSpecs(
    strategy.rules,
    { ...market, source: sources },
    planCtx,
  );
}
