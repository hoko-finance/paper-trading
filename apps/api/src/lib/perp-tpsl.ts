import type { AttachedTpSl } from '@hoko/exchange-adapters';
import type {
  ConditionalSpec,
  PerpFixedRule,
  PerpRulesSizing,
  PerpRuleTriggerSources,
  PerpTpslLeg,
  PerpTpslRule,
  PerpTriggerPriceType,
  RulesStrategyShape,
} from '@hoko/schemas';
import {
  alignTriggerAwayFromAnchor,
  isRetiredSingleLegStrategy,
  isValidLimitOffset,
  legActivationPrice,
  limitPriceFromOffsetPct,
  PERP_SINGLE_LEG_TRIGGER_SOURCE,
  perpLegTriggerSource,
  perpLegUp,
  perpRulesNeedLeverage,
  perpRulesShape,
  perpRuleTriggerSources,
  perpTpslCarrier,
  planStoredPerpStrategy,
  warnRetiredStrategy,
} from '@hoko/schemas';
import { tpslLeverage } from './perp-tpsl-leverage';

export type ResolvedPerpTemplate =
  | {
      ok: true;
      shape: RulesStrategyShape;
      triggerSource: PerpTriggerPriceType;
      triggerSources: PerpRuleTriggerSources;
    }
  | {
      ok: false;
      reason:
        | 'template_rules_unsupported'
        | 'tpsl_leverage_unavailable'
        | 'tpsl_anchor_unavailable';
    };

export function resolvePerpTemplate(
  template: {
    id?: string;
    takeProfit?: unknown;
    stopLoss?: unknown;
    breakevenAfterTp: boolean;
    rules?: PerpTpslRule[] | null;
    triggerPriceType?: string | null;
    tpTriggerPriceType?: string | null;
    slTriggerPriceType?: string | null;
  },
  sizing: PerpRulesSizing = {},
): ResolvedPerpTemplate {
  if (isRetiredSingleLegStrategy(template)) {
    warnRetiredStrategy(`template ${template.id ?? '(no id)'}`);
    return { ok: false, reason: 'template_rules_unsupported' };
  }
  if (!template.rules) {
    return {
      ok: true,
      shape: { tp: { mode: 'none' }, sl: { mode: 'none' }, breakeven: false },
      triggerSource: TRIGGER_SOURCE,
      triggerSources: perpRuleTriggerSources({
        triggerPriceType: TRIGGER_SOURCE,
      }),
    };
  }
  const shaped = perpRulesShape(template.rules, sizing);
  if (!shaped.ok)
    return {
      ok: false,
      reason:
        shaped.reason !== 'sizing_required'
          ? 'template_rules_unsupported'
          : perpRulesNeedLeverage(template.rules) &&
              !(Number(sizing.leverage) > 0)
            ? 'tpsl_leverage_unavailable'
            : 'tpsl_anchor_unavailable',
    };
  const triggerSources = perpRuleTriggerSources(template);
  return {
    ok: true,
    shape: { tp: shaped.tp, sl: shaped.sl, breakeven: shaped.breakeven },
    triggerSource: triggerSources.strategy,
    triggerSources,
  };
}

export function legCrossLevel(
  spec: ConditionalSpec,
): { level: number; direction: 'risesTo' | 'fallsTo' } | undefined {
  if (!('trigger' in spec) || !spec.trigger) return undefined;
  if ('trailing' in spec && spec.trailing) {
    const hs = Number(spec.trailing.hardStopPrice);
    if (!(hs > 0)) return undefined;
    return {
      level: hs,
      direction: spec.trigger.direction === 'risesTo' ? 'fallsTo' : 'risesTo',
    };
  }
  const level = Number(spec.trigger.price);
  return level > 0 ? { level, direction: spec.trigger.direction } : undefined;
}

export function platformTpslViewLegs(specs: ConditionalSpec[]): PerpTpslLeg[] {
  const legs: PerpTpslLeg[] = [];
  for (const spec of specs) {
    if (spec.kind !== 'tp' && spec.kind !== 'sl') continue;
    if (!spec.trigger) continue;
    const triggerPrice = spec.trailing
      ? legActivationPrice(spec)
      : spec.trigger.price;
    if (triggerPrice === undefined) continue;
    legs.push({
      leg: spec.kind === 'tp' ? 'takeProfit' : 'stopLoss',
      triggerPrice,
      source: perpLegTriggerSource(spec.trigger.source),
      carrier: 'platform',
      ...(spec.stageIndex !== undefined ? { stageIndex: spec.stageIndex } : {}),
      ratioPct: spec.ratioPct,
      ...(spec.trailing ? { trailing: spec.trailing } : {}),
    });
  }
  return legs;
}

import { gridDecimalString } from './decimal';

export interface PerpTpslPlan {
  attached: { takeProfit?: AttachedTpSl; stopLoss?: AttachedTpSl };
  legs: PerpTpslLeg[];
}

export type PerpTpslResult =
  | { ok: true; plan: PerpTpslPlan }
  | { ok: false; reason: PerpTpslUnsupported };

export type PerpTpslUnsupported =
  | 'staged_execution'
  | 'trailing_execution'
  | 'breakeven_requires_platform'
  | 'template_invalid'
  | 'sl_beyond_max_loss';

const TRIGGER_SOURCE = PERP_SINGLE_LEG_TRIGGER_SOURCE;

const alignAway = alignTriggerAwayFromAnchor;

function alignNearest(raw: number, tick: number): number {
  if (!(tick > 0)) return raw;
  return Math.round(raw / tick) * tick;
}

function nativeAttachParams(rule: PerpFixedRule): {
  pct: number;
  execution: 'market' | 'limit';
  limitOffset?: string;
} {
  return {
    pct: rule.basis === 'price' ? Number.NaN : Number(rule.value),
    execution: rule.exec,
    ...(rule.exec === 'limit' && rule.offsetPct !== undefined
      ? { limitOffset: rule.offsetPct }
      : {}),
  };
}

function planLeg(
  leg: 'takeProfit' | 'stopLoss',
  rule: PerpFixedRule,
  anchorPrice: number,
  side: 'buy' | 'sell',
  tickSize: number,
  source: PerpTriggerPriceType,
): { attached: AttachedTpSl; view: PerpTpslLeg } | PerpTpslUnsupported {
  const params = nativeAttachParams(rule);
  const pct = params.pct;
  if (!(pct > 0)) return 'template_invalid';

  if (leg === 'stopLoss' && pct >= 100) return 'sl_beyond_max_loss';

  const up = perpLegUp(leg, side);
  const rawTrigger = anchorPrice * (1 + (up ? pct : -pct) / 100);
  if (!(rawTrigger > 0)) return 'template_invalid';
  const trigger = alignAway(rawTrigger, anchorPrice, up, tickSize);
  if (trigger === undefined || !(trigger > 0)) return 'template_invalid';

  if (params.execution === 'market') {
    const triggerPrice = gridDecimalString(trigger, tickSize);
    return {
      attached: {
        triggerPrice,
        source,
        execution: 'market',
      },
      view: { leg, triggerPrice, source },
    };
  }

  const closeSide = side === 'buy' ? ('sell' as const) : ('buy' as const);
  const price = alignNearest(
    params.limitOffset !== undefined && isValidLimitOffset(params.limitOffset)
      ? limitPriceFromOffsetPct({
          triggerPrice: trigger,
          offsetPct: Number(params.limitOffset),
          closeSide,
        })
      : trigger,
    tickSize,
  );
  if (!(price > 0)) return 'template_invalid';

  const triggerPrice = gridDecimalString(trigger, tickSize);
  const orderPrice = gridDecimalString(price, tickSize);
  return {
    attached: {
      triggerPrice,
      source,
      execution: 'limit',
      price: orderPrice,
    },
    view: { leg, triggerPrice, orderPrice, source },
  };
}

export function planPerpTpsl(
  shape: RulesStrategyShape,
  anchorPrice: string,
  side: 'buy' | 'sell',
  tickSize = 0,
  triggerSource: PerpTriggerPriceType | PerpRuleTriggerSources = TRIGGER_SOURCE,
): PerpTpslResult {
  const anchor = Number(anchorPrice);
  if (!(anchor > 0)) return { ok: false, reason: 'template_invalid' };

  if ([shape.tp, shape.sl].some((s) => s.mode === 'staged' && s.tail)) {
    console.error(
      '[ALERT][perp-tpsl] trailingTail reached the native carrier planner (routing invariant violated)',
    );
    return { ok: false, reason: 'template_invalid' };
  }

  if (shape.breakeven) {
    console.error(
      '[ALERT][perp-tpsl] breakevenAfterTp reached the native carrier planner (routing invariant violated)',
    );
    return { ok: false, reason: 'breakeven_requires_platform' };
  }

  const plan: PerpTpslPlan = { attached: {}, legs: [] };
  for (const leg of ['stopLoss', 'takeProfit'] as const) {
    const sideShape = leg === 'takeProfit' ? shape.tp : shape.sl;
    if (sideShape.mode === 'none') continue;
    if (sideShape.mode === 'staged')
      return { ok: false, reason: 'staged_execution' };
    if (sideShape.mode === 'trailing')
      return { ok: false, reason: 'trailing_execution' };
    const planned = planLeg(
      leg,
      sideShape.rule,
      anchor,
      side,
      tickSize,
      typeof triggerSource === 'object'
        ? triggerSource[leg === 'takeProfit' ? 'tp' : 'sl']
        : triggerSource,
    );
    if (typeof planned === 'string') return { ok: false, reason: planned };
    plan.attached[leg] = planned.attached;
    plan.legs.push(planned.view);
  }
  plan.legs.sort((a, b) =>
    a.leg === b.leg ? 0 : a.leg === 'takeProfit' ? -1 : 1,
  );
  return { ok: true, plan };
}

export type PerpTemplateTpsl =
  | { ok: false; status: 422 | 502; reason: string }
  | {
      ok: true;
      tpslPlan: Extract<PerpTpslResult, { ok: true }>;
      platformSpecs?: undefined;
      platformLegs?: undefined;
    }
  | {
      ok: true;
      tpslPlan?: undefined;
      platformSpecs: ConditionalSpec[];
      platformLegs: PerpTpslLeg[];
    };

export async function planPerpTemplateTpsl(args: {
  template: Parameters<typeof resolvePerpTemplate>[0];
  side: 'buy' | 'sell';
  qty: number;
  anchorPrice: string;
  tickSize: number;
  marginMode: 'cross' | 'isolated';
  nativeAvailable: boolean;
  leverage: Omit<Parameters<typeof tpslLeverage>[0], 'rules'>;
}): Promise<PerpTemplateTpsl> {
  const lev = await tpslLeverage({
    rules: args.template.rules,
    ...args.leverage,
  });
  if (!lev.ok) return { ok: false, status: lev.status, reason: lev.reason };
  const sizing = {
    leverage: lev.leverage,
    notional: args.qty * Number(args.anchorPrice),
  };
  const resolved = resolvePerpTemplate(args.template, sizing);
  if (!resolved.ok) return { ok: false, status: 422, reason: resolved.reason };
  if (
    perpTpslCarrier({
      nativeAvailable: args.nativeAvailable,
      breakeven: resolved.shape.breakeven,
      shape: resolved.shape,
    }) === 'platform'
  ) {
    const planned = planStoredPerpStrategy(
      args.template,
      {
        market: 'perp',
        side: args.side,
        anchorPrice: args.anchorPrice,
        tickSize: args.tickSize,
      },
      { sizing, marginMode: args.marginMode },
    );
    if (!planned.ok)
      return { ok: false, status: 422, reason: 'template_rules_unsupported' };
    if (planned.skipped.length || !planned.specs.length) {
      return {
        ok: false,
        status: 422,
        reason: planned.skipped.some((sk) => sk.reason === 'sl_beyond_max_loss')
          ? 'sl_beyond_max_loss'
          : 'template_invalid',
      };
    }
    return {
      ok: true,
      platformSpecs: planned.specs,
      platformLegs: platformTpslViewLegs(planned.specs),
    };
  }
  const tpslPlan = planPerpTpsl(
    resolved.shape,
    args.anchorPrice,
    args.side,
    args.tickSize,
    resolved.triggerSources,
  );
  if (!tpslPlan.ok) return { ok: false, status: 422, reason: tpslPlan.reason };
  return { ok: true, tpslPlan };
}
