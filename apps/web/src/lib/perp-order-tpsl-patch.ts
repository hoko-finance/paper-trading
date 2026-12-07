import type {
  ActivityOrder,
  AmendPerpOrderTpslRequest,
  ExchangeId,
} from '@hoko/schemas';
import { t } from '@/i18n';
import { snapToStep } from '@/lib/grid';
import {
  type AttachedLegPatchDraft,
  attachedLegPatch,
  limitSideProblem,
  newRule,
  type PositionCtx,
  type PositionRuleDraft,
  type PriceGrid,
  pctFromTrigger,
  ruleComplete,
  sameAsSeed,
  triggerSideError,
} from '@/lib/position-tpsl-rules';
import { decimalsOf } from '@/lib/price-format';
import type { AccountScoped } from '@/lib/trade-account';
import { shiftedLimit } from '@/lib/vela/tpsl-amend';

export type OrderTpslSide = 'tp' | 'sl';
type AttachedLeg = NonNullable<ActivityOrder['perpTpsl']>[number];
type LegName = AttachedLeg['leg'];

const legOf = (side: OrderTpslSide): LegName =>
  side === 'tp' ? 'takeProfit' : 'stopLoss';
const sideOf = (leg: LegName): OrderTpslSide =>
  leg === 'takeProfit' ? 'tp' : 'sl';

export function orderTpslEntry(
  order: Pick<ActivityOrder, 'price' | 'avgFillPrice'>,
): number {
  return Number(order.price) || Number(order.avgFillPrice) || 0;
}

export function orderTpslCtx(
  order: Pick<
    ActivityOrder,
    'price' | 'avgFillPrice' | 'leverage' | 'quantity' | 'side'
  >,
  leverage?: number | undefined,
): PositionCtx {
  return {
    entry: orderTpslEntry(order),
    lev: order.leverage ?? leverage ?? 1,
    qty: Number(order.quantity) || 0,
    long: order.side === 'buy',
  };
}

export function orderTpslLiveLegs(
  order: Pick<ActivityOrder, 'perpTpsl'>,
): AttachedLeg[] {
  return (order.perpTpsl ?? []).filter(
    (l) => l.carrier !== 'platform' && l.registered !== false,
  );
}

export function orderTpslPlatformCarrier(
  order: Pick<ActivityOrder, 'perpTpsl'>,
): boolean {
  return (order.perpTpsl ?? []).some((l) => l.carrier === 'platform');
}

export function orderTpslLegsKey(legs: readonly AttachedLeg[]): string {
  return JSON.stringify(
    legs.map((l) => [l.leg, l.triggerPrice, l.source, l.orderPrice]),
  );
}

export interface OrderTpslEdit {
  focusSide?: OrderTpslSide | undefined;
  trigger?: string | undefined;
  removeSide?: OrderTpslSide | undefined;
  shiftLimit?: boolean | undefined;
}

export function orderTpslSeedRules(
  seed: readonly AttachedLeg[],
  ctx: PositionCtx,
  edit: OrderTpslEdit = {},
): PositionRuleDraft[] {
  const { focusSide, trigger: moved, removeSide, shiftLimit } = edit;
  const dragged = (side: OrderTpslSide) =>
    side === focusSide && moved !== undefined ? moved : undefined;
  const seeded = seed
    .filter((l) => sideOf(l.leg) !== removeSide)
    .map((l) => {
      const side = sideOf(l.leg);
      const trigger = dragged(side) ?? l.triggerPrice;
      const exec = l.orderPrice ? 'limit' : 'market';
      const limit = l.orderPrice ?? '';
      return newRule(side, 'fixed', {
        id: `orig:${l.leg}`,
        src: l.source,
        trigger,
        pct: pctFromTrigger(ctx, 'roi', trigger),
        qty: String(ctx.qty),
        exec,
        limit:
          shiftLimit && trigger !== l.triggerPrice
            ? shiftedLimit(
                { kind: 'fixed', exec, limit },
                l.triggerPrice,
                trigger,
              )
            : limit,
        open: side === focusSide,
      });
    });
  if (!focusSide || seeded.some((r) => r.side === focusSide)) return seeded;
  const trigger = dragged(focusSide);
  return [
    ...seeded,
    newRule(focusSide, 'fixed', {
      qty: String(ctx.qty),
      ...(trigger === undefined
        ? {}
        : { trigger, pct: pctFromTrigger(ctx, 'roi', trigger) }),
    }),
  ];
}

export interface OrderTpslPatches {
  takeProfit: AttachedLegPatchDraft | undefined;
  stopLoss: AttachedLegPatchDraft | undefined;
}

export function orderTpslPatches(
  rules: readonly PositionRuleDraft[],
  seed: readonly AttachedLeg[],
  grid: PriceGrid,
): OrderTpslPatches {
  const patchOf = (leg: LegName) =>
    attachedLegPatch(
      rules.find((r) => r.side === sideOf(leg)),
      seed.find((l) => l.leg === leg),
      grid,
    );
  return {
    takeProfit: patchOf('takeProfit'),
    stopLoss: patchOf('stopLoss'),
  };
}

export function orderTpslProblems(
  rules: readonly PositionRuleDraft[],
  seed: readonly AttachedLeg[],
  ctx: PositionCtx,
  grid: PriceGrid,
): string[] {
  return rules
    .filter(
      (r) =>
        !sameAsSeed(
          r,
          seed.find((l) => l.leg === legOf(r.side)),
          grid,
        ),
    )
    .flatMap((r) => {
      if (!ruleComplete(r)) return [t('tpsl-incomplete')];
      if (triggerSideError(ctx, r, ctx.entry)) {
        return [t('tpsl-trigger-price-wrong-side')];
      }
      const limit = limitSideProblem(ctx, r);
      return limit ? [limit] : [];
    });
}

export function orderTpslDirty(p: OrderTpslPatches): boolean {
  return p.takeProfit !== undefined || p.stopLoss !== undefined;
}

export function orderTpslRequest(
  order: Pick<ActivityOrder, 'accountId' | 'orderId' | 'ref'>,
  exchange: ExchangeId,
  p: OrderTpslPatches,
): AccountScoped<AmendPerpOrderTpslRequest> {
  return {
    exchange,
    accountId: order.accountId,
    symbol: order.ref.symbol,
    orderId: order.orderId,
    ...(p.takeProfit ? { takeProfit: p.takeProfit } : {}),
    ...(p.stopLoss ? { stopLoss: p.stopLoss } : {}),
  };
}

export function orderTpslGrid(tick: string | undefined): PriceGrid {
  const step = Number(tick) || 0;
  const priceDp = decimalsOf(tick);
  return {
    priceDp,
    snapPx: (v) => {
      const n = Number(v);
      return n > 0 && step > 0 ? snapToStep(n, step, priceDp) : n;
    },
  };
}

export type OrderTpslDirectPlan =
  | { kind: 'submit'; req: AccountScoped<AmendPerpOrderTpslRequest> }
  | { kind: 'unchanged' }
  | { kind: 'refused'; reason: string }
  | { kind: 'dialog' };

export function planOrderTpslDirect(args: {
  order: ActivityOrder;
  exchange: ExchangeId;
  edit: OrderTpslEdit;
  grid: PriceGrid;
  leverage?: number | undefined;
}): OrderTpslDirectPlan {
  const { order, exchange, edit, grid } = args;
  const ctx = orderTpslCtx(order, args.leverage);
  if (order.reduceOnly || orderTpslPlatformCarrier(order) || !(ctx.entry > 0))
    return { kind: 'dialog' };
  const seed = orderTpslLiveLegs(order);
  const rules = orderTpslSeedRules(seed, ctx, edit);
  const problems = orderTpslProblems(rules, seed, ctx, grid);
  if (problems[0] !== undefined)
    return { kind: 'refused', reason: problems[0] };
  const patches = orderTpslPatches(rules, seed, grid);
  if (!orderTpslDirty(patches)) return { kind: 'unchanged' };
  return { kind: 'submit', req: orderTpslRequest(order, exchange, patches) };
}
