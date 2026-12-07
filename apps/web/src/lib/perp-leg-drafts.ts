import type {
  ConditionalAmendRequest,
  ConditionalOrderView,
  PerpPanelPosition,
  PerpPlanOrder,
  PositionTpslLeg,
} from '@hoko/schemas';
import { perpLegTriggerSource } from '@hoko/schemas';
import { decStr, planTriggerPriceStr } from './perp-format';
import {
  conditionalExecutionPatch,
  newRule,
  type PerpRuleSource,
  type PositionCtx,
  type PositionRuleDraft,
  pctFromTrigger,
  perpRuleSource,
  pnum,
  triggerFromPct,
} from './position-tpsl-rules';

export type PerpLegAmendTarget =
  | { carrier: 'exchange'; leg: PositionTpslLeg }
  | {
      carrier: 'plan';
      order: PerpPlanOrder;
      leg: 'takeProfit' | 'stopLoss';
    }
  | {
      carrier: 'platform';
      item: ConditionalOrderView;
      leg: 'takeProfit' | 'stopLoss';
    };

export function positionCtxOf(p: PerpPanelPosition): PositionCtx {
  return {
    entry: Number(p.entryPrice) || 0,
    lev: p.leverage && p.leverage > 0 ? p.leverage : 1,
    qty: Number(p.quantity) || 0,
    long: p.side === 'long',
  };
}

export function platformLegQty(
  c: Pick<
    ConditionalOrderView,
    | 'baseQty'
    | 'sourceFilledQty'
    | 'quantity'
    | 'groupId'
    | 'closedQty'
    | 'groupClosedQty'
  >,
  positionQty: number,
): number {
  const ratio = Number(c.quantity ?? '100') / 100;
  const frozen = c.baseQty
    ? Number(c.baseQty)
    : c.sourceFilledQty
      ? Number(c.sourceFilledQty)
      : undefined;
  let qty: number;
  if (frozen === undefined) {
    qty = positionQty * ratio;
  } else {
    const groupClosed = c.groupId ? Number(c.groupClosedQty ?? 0) || 0 : 0;
    const groupLeft = frozen - groupClosed;
    qty =
      c.groupId && ratio >= 1
        ? frozen * ratio - groupClosed
        : Math.min(
            frozen * ratio - (Number(c.closedQty ?? 0) || 0),
            c.groupId ? groupLeft : Number.POSITIVE_INFINITY,
          );
    qty = Math.max(0, qty);
  }
  return positionQty > 0 ? Math.min(qty, positionQty) : qty;
}

export function draftOf(
  target: PerpLegAmendTarget,
  ctx: PositionCtx,
): PositionRuleDraft {
  if (target.carrier === 'exchange') {
    const l = target.leg;
    return newRule(l.leg === 'takeProfit' ? 'tp' : 'sl', 'fixed', {
      src: l.source,
      trigger: l.triggerPrice,
      pct: pctFromTrigger(ctx, 'roi', l.triggerPrice),
      qty: l.quantity ?? String(ctx.qty),
      exec: l.execution,
      limit: l.orderPrice ?? '',
      open: true,
    });
  }
  if (target.carrier === 'plan') {
    const o = target.order;
    return newRule(target.leg === 'takeProfit' ? 'tp' : 'sl', 'fixed', {
      src: o.triggerSource,
      trigger: o.triggerPrice,
      pct: pctFromTrigger(ctx, 'roi', o.triggerPrice),
      qty: o.quantity,
      exec: o.execution,
      limit: o.price ?? '',
      open: true,
    });
  }
  const c = target.item;
  const side = target.leg === 'takeProfit' ? 'tp' : 'sl';
  const qty = decStr(platformLegQty(c, ctx.qty), 8);
  if (c.trailing) {
    return newRule(side, 'trailing', {
      src: perpLegTriggerSource(c.trigger?.source),
      pct: pctFromTrigger(ctx, 'roi', c.trailing.activationPrice),
      cb: c.trailing.callbackPct ?? c.trailing.callbackAbs ?? '',
      ...(c.trailing.callbackAbs !== undefined ? { cbAbs: true } : {}),
      ...(c.trailing.hardStopPrice
        ? {
            hardStopPct: pctFromTrigger(ctx, 'roi', c.trailing.hardStopPrice),
          }
        : {}),
      qty,
      exec: c.execution?.type ?? 'market',
      ...limitSeed(c.execution),
      open: true,
    });
  }
  return newRule(side, 'fixed', {
    src: perpLegTriggerSource(c.trigger?.source),
    trigger: c.trigger?.price ?? '',
    pct: pctFromTrigger(ctx, 'roi', c.trigger?.price ?? ''),
    qty,
    exec: c.execution?.type ?? 'market',
    ...limitSeed(c.execution),
    open: true,
  });
}

function limitSeed(
  execution: ConditionalOrderView['execution'],
): Pick<PositionRuleDraft, 'limit'> & { limitAbs?: boolean } {
  const abs = execution?.limitOffsetAbs;
  if (abs !== undefined) return { limit: abs, limitAbs: true };
  return { limit: execution?.limitOffsetPct ?? '' };
}

export function platformLegPatch(
  item: ConditionalOrderView,
  rule: PositionRuleDraft,
  grid: {
    snapPx: (v: string) => number;
    priceDp: number;
    ctx?: PositionCtx | undefined;
    seedCtx?: PositionCtx | undefined;
  },
): Omit<ConditionalAmendRequest, 'expectedRevision'> {
  const execution = conditionalExecutionPatch(item.execution, rule);
  if (rule.kind === 'trailing') {
    const cb = pnum(rule.cb);
    const cur = pnum(item.trailing?.callbackPct ?? item.trailing?.callbackAbs);
    const hardStop = grid.ctx
      ? hardStopPatch(item, rule, { ...grid, ctx: grid.ctx })
      : undefined;
    const trailing = {
      ...(cb > 0 && cb !== cur
        ? rule.cbAbs
          ? { callbackAbs: rule.cb }
          : { callbackPct: rule.cb }
        : {}),
      ...(hardStop ?? {}),
    };
    return {
      ...(Object.keys(trailing).length ? { trailing } : {}),
      ...(execution ? { execution } : {}),
    };
  }
  const trig = grid.snapPx(rule.trigger);
  const curSrc = perpLegTriggerSource(item.trigger?.source);
  return {
    ...(trig > 0 && trig !== Number(item.trigger?.price ?? 0)
      ? { triggerPrice: decStr(trig, grid.priceDp || 8) }
      : {}),
    ...(rule.src !== curSrc ? { triggerSource: perpRuleSource(rule.src) } : {}),
    ...(execution ? { execution } : {}),
  };
}

export function hardStopPatch(
  item: ConditionalOrderView,
  rule: Pick<PositionRuleDraft, 'kind' | 'hardStopPct'>,
  grid: {
    snapPx: (v: string) => number;
    priceDp: number;
    ctx: PositionCtx;
    seedCtx?: PositionCtx | undefined;
  },
): { hardStopPrice: string | null } | undefined {
  if (rule.kind !== 'trailing') return undefined;
  const cur = item.trailing?.hardStopPrice;
  const seed = cur ? pctFromTrigger(grid.seedCtx ?? grid.ctx, 'roi', cur) : '';
  const want = (rule.hardStopPct ?? '').trim();
  if (want === seed) return undefined;
  if (want === '') return cur ? { hardStopPrice: null } : undefined;
  const px = grid.snapPx(triggerFromPct(grid.ctx, 'roi', want, grid.priceDp));
  if (!(px > 0) || (cur !== undefined && px === Number(cur))) return undefined;
  return { hardStopPrice: decStr(px, grid.priceDp || 8) };
}

export interface LegGrid {
  snapPx: (v: string) => number;
  snapQty: (v: string) => number;
  priceDp?: number | undefined;
  qtyDp?: number | undefined;
  ctx?: PositionCtx | undefined;
  seedCtx?: PositionCtx | undefined;
}

function nativeExecPatch(
  cur: { execution: 'market' | 'limit'; orderPrice?: string | undefined },
  rule: PositionRuleDraft,
  grid: LegGrid,
): { execution?: 'market' | 'limit'; orderPrice?: string } {
  const dp = grid.priceDp || 8;
  const execChanged = rule.exec !== cur.execution;
  if (rule.exec === 'market') {
    return execChanged ? { execution: 'market' } : {};
  }
  const px = grid.snapPx(rule.limit);
  const priceChanged =
    px > 0 && (execChanged || px !== Number(cur.orderPrice ?? 0));
  return {
    ...(execChanged ? { execution: 'limit' as const } : {}),
    ...(priceChanged ? { orderPrice: decStr(px, dp) } : {}),
  };
}

export function nativeLimitMissing(
  rule: Pick<PositionRuleDraft, 'exec' | 'limit'>,
  grid: Pick<LegGrid, 'snapPx'>,
): boolean {
  return rule.exec === 'limit' && !(grid.snapPx(rule.limit) > 0);
}

export function exchangeLegPatch(
  leg: PositionTpslLeg,
  rule: PositionRuleDraft,
  grid: LegGrid,
): {
  triggerPrice?: string;
  execution?: 'market' | 'limit';
  orderPrice?: string;
  triggerSource?: PerpRuleSource;
} {
  const trig = grid.snapPx(rule.trigger);
  return {
    ...(trig > 0 && trig !== Number(leg.triggerPrice)
      ? { triggerPrice: decStr(trig, grid.priceDp || 8) }
      : {}),
    ...(rule.src !== leg.source
      ? { triggerSource: perpRuleSource(rule.src) }
      : {}),
    ...nativeExecPatch(
      { execution: leg.execution, orderPrice: leg.orderPrice },
      rule,
      grid,
    ),
  };
}

export function planLegPatch(
  o: PerpPlanOrder,
  rule: PositionRuleDraft,
  grid: LegGrid,
): {
  triggerPrice?: string;
  price?: string;
  quantity?: string;
  execution?: 'market' | 'limit';
  triggerSource?: PerpRuleSource;
} {
  const trig = Number(rule.trigger);
  if (rule.qtyPct === true) {
    throw new Error('planLegPatch: percent-track qty reached the amend path');
  }
  const qty = grid.snapQty(rule.qty);
  const { execution, orderPrice } = nativeExecPatch(
    { execution: o.execution, orderPrice: o.price },
    rule,
    grid,
  );
  return {
    ...(trig > 0 && trig !== Number(o.triggerPrice)
      ? { triggerPrice: planTriggerPriceStr(rule.trigger, grid.priceDp ?? 0) }
      : {}),
    ...(orderPrice !== undefined ? { price: orderPrice } : {}),
    ...(qty > 0 && qty !== Number(o.quantity)
      ? { quantity: decStr(qty, grid.qtyDp || 8) }
      : {}),
    ...(execution !== undefined ? { execution } : {}),
    ...(rule.src !== o.triggerSource
      ? { triggerSource: perpRuleSource(rule.src) }
      : {}),
  };
}

export function legChanged(
  target: PerpLegAmendTarget,
  rule: PositionRuleDraft,
  grid: LegGrid,
): boolean {
  if (target.carrier === 'exchange') {
    return Object.keys(exchangeLegPatch(target.leg, rule, grid)).length > 0;
  }
  if (target.carrier === 'plan') {
    return Object.keys(planLegPatch(target.order, rule, grid)).length > 0;
  }
  const c = target.item;
  if (rule.kind === 'trailing') {
    const cur = pnum(c.trailing?.callbackPct ?? c.trailing?.callbackAbs);
    const next = pnum(rule.cb);
    return (
      (next > 0 && next !== cur) ||
      conditionalExecutionPatch(c.execution, rule) !== undefined ||
      (grid.ctx !== undefined &&
        hardStopPatch(c, rule, {
          snapPx: grid.snapPx,
          priceDp: grid.priceDp ?? 0,
          ctx: grid.ctx,
          seedCtx: grid.seedCtx,
        }) !== undefined)
    );
  }
  const next = grid.snapPx(rule.trigger);
  return (
    (next > 0 && next !== Number(c.trigger?.price ?? 0)) ||
    conditionalExecutionPatch(c.execution, rule) !== undefined
  );
}
