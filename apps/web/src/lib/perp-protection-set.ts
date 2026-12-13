import type {
  ConditionalOrderView,
  PerpPanelPosition,
  PerpPlanOrder,
  PerpProtectionCarrier,
  PerpProtectionExistingOrigin,
  PerpProtectionLeg,
  PerpProtectionRemoval,
  PerpProtectionSetRequestInput,
} from '@hoko/schemas';
import {
  breakevenOnBy,
  formatDecimal,
  perpBreakevenFeePct,
  perpBreakevenHold,
  perpBreakevenLine,
  perpProtectionBreakevenBlocker,
  perpProtectionLadderBlocker,
  perpProtectionTargetCarrier,
  stopLineCrossed,
  withHeldFloor,
} from '@hoko/schemas';
import {
  armedLineOf,
  backstopFate,
  backstopPlanned,
} from './breakeven-backstop';
import {
  type BreakevenFloor,
  breakevenFloorOf,
  floorHeldAt,
  userPriceUnderFloor,
} from './breakeven-floor-hint';
import {
  draftOf,
  exchangeLegPatch,
  type LegGrid,
  type PerpLegAmendTarget,
  planLegPatch,
} from './perp-leg-drafts';
import {
  limitOrderPrice,
  type PositionCtx,
  type PositionRuleDraft,
  perpRuleSource,
  pnum,
  ruleQty,
  triggerFromPct,
} from './position-tpsl-rules';
import { decimalsOf } from './price-format';

export interface ExistingLeg {
  carrier: PerpProtectionCarrier;
  origin: PerpProtectionExistingOrigin;
  side: 'tp' | 'sl';
  seed: PositionRuleDraft;
  effectiveTriggerPrice?: string | undefined;
  breakevenFloor?: BreakevenFloor | undefined;
  floorUserPrice?: string | undefined;
  activationPrice?: string | undefined;
  breakevenAfterTp?: boolean | undefined;
  groupId?: string | undefined;
  orderId?: string | undefined;
}

export interface ProtectionSeed {
  drafts: PositionRuleDraft[];
  existing: Record<string, ExistingLeg>;
}

type Triggers = {
  exchangeSide: readonly PerpPlanOrder[];
  platformSide: readonly ConditionalOrderView[];
};

export function derivedPriceString(
  px: number,
  ...sources: readonly (string | undefined)[]
): string {
  return formatDecimal(px, Math.max(8, ...sources.map((s) => decimalsOf(s))));
}

export function platformLimitPrice(
  item: ConditionalOrderView,
  long: boolean,
): string | undefined {
  const exec = item.execution;
  if (exec?.type !== 'limit') return undefined;
  const trigger = item.trigger?.price;
  const trig = Number(trigger);
  if (!(trig > 0)) return undefined;
  const off =
    exec.limitOffsetAbs !== undefined
      ? Number(exec.limitOffsetAbs)
      : exec.limitOffsetPct !== undefined
        ? (trig * Number(exec.limitOffsetPct)) / 100
        : 0;
  const px = long ? trig - off : trig + off;
  return px > 0
    ? derivedPriceString(px, trigger, exec.limitOffsetAbs)
    : undefined;
}

export function liveBackstopsOf(
  p: Pick<PerpPanelPosition, 'platformBackstops'>,
  triggers: Pick<Triggers, 'platformSide'> | undefined,
): ConditionalOrderView[] {
  if (!triggers) return [];
  return (p.platformBackstops ?? []).flatMap((b) => {
    const v = triggers.platformSide.find((o) => o.id === b.conditionalId);
    return v && v.backstopRetired !== true ? [v] : [];
  });
}

export function tpFilledOf(
  p: Pick<PerpPanelPosition, 'platformTpsl' | 'platformBackstops'>,
  triggers: Pick<Triggers, 'platformSide'> | undefined,
): boolean {
  if (!triggers) return false;
  const ids = new Set([
    ...(p.platformTpsl ?? []).map((l) => l.conditionalId),
    ...(p.platformBackstops ?? []).map((b) => b.conditionalId),
  ]);
  return triggers.platformSide.some(
    (v) => ids.has(v.id) && v.breakevenTpFilled === true,
  );
}

export function breakevenOnOf(
  p: Pick<PerpPanelPosition, 'platformTpsl' | 'platformBackstops'>,
  triggers: Pick<Triggers, 'platformSide'> | undefined,
): boolean {
  return breakevenOnBy({
    platformStops: (p.platformTpsl ?? [])
      .filter((l) => l.leg === 'stopLoss')
      .map((l) => ({
        breakevenAfterTp: triggers?.platformSide.find(
          (o) => o.id === l.conditionalId,
        )?.breakevenAfterTp,
      })),
    backstopLive: liveBackstopsOf(p, triggers).length > 0,
  });
}

export function ladderOnOf(
  p: Pick<PerpPanelPosition, 'platformTpsl' | 'platformBackstops'>,
  triggers: Pick<Triggers, 'platformSide'> | undefined,
): boolean {
  if (!triggers) return false;
  const ids = new Set([
    ...(p.platformTpsl ?? [])
      .filter((l) => l.leg === 'stopLoss')
      .map((l) => l.conditionalId),
    ...(p.platformBackstops ?? []).map((b) => b.conditionalId),
  ]);
  return triggers.platformSide.some(
    (v) => ids.has(v.id) && v.breakevenMode === 'ladder',
  );
}

export function seedProtection(
  p: PerpPanelPosition,
  triggers: Triggers | undefined,
  ctx: PositionCtx,
): ProtectionSeed & { missing: string[] } {
  const drafts: PositionRuleDraft[] = [];
  const existing: Record<string, ExistingLeg> = {};
  const missing: string[] = [];
  const add = (draft: PositionRuleDraft, leg: Omit<ExistingLeg, 'seed'>) => {
    const d = { ...draft, open: false };
    drafts.push(d);
    existing[d.id] = { ...leg, seed: d };
  };
  for (const l of p.tpsl ?? []) {
    const target = { carrier: 'exchange', leg: l } as const;
    add(draftOf(target, ctx), {
      carrier: 'exchange',
      side: l.leg === 'takeProfit' ? 'tp' : 'sl',
      orderId: l.orderId,
      origin: nativeExistingOrigin(target),
    });
  }
  for (const l of p.planTpsl ?? []) {
    const order = triggers?.exchangeSide.find(
      (o) => o.planOrderId === l.planOrderId,
    );
    if (!order) {
      missing.push(l.planOrderId);
      continue;
    }
    const target = { carrier: 'plan', order, leg: l.leg } as const;
    add(draftOf(target, ctx), {
      carrier: 'plan',
      side: l.leg === 'takeProfit' ? 'tp' : 'sl',
      origin: nativeExistingOrigin(target),
    });
  }
  for (const l of p.platformTpsl ?? []) {
    const item = triggers?.platformSide.find((o) => o.id === l.conditionalId);
    if (!item || item.revision === undefined) {
      missing.push(l.conditionalId);
      continue;
    }
    const base = draftOf({ carrier: 'platform', item, leg: l.leg }, ctx);
    const limit = platformLimitPrice(item, ctx.long);
    const draft: PositionRuleDraft = {
      ...base,
      ...(base.kind === 'fixed' ? { limit: limit ?? '', limitAbs: false } : {}),
    };
    add(draft, {
      carrier: 'platform',
      side: l.leg === 'takeProfit' ? 'tp' : 'sl',
      origin: {
        type: 'existing',
        carrier: 'platform',
        conditionalId: l.conditionalId,
        seen: { revision: item.revision },
      },
      ...(l.effectiveTriggerPrice
        ? { effectiveTriggerPrice: l.effectiveTriggerPrice }
        : {}),
      ...floorFactsOf(item),
      ...(item.trailing
        ? { activationPrice: item.trailing.activationPrice }
        : {}),
      ...(item.breakevenAfterTp ? { breakevenAfterTp: true } : {}),
      ...(item.groupId ? { groupId: item.groupId } : {}),
    });
  }
  return { drafts, existing, missing };
}

function floorFactsOf(
  item: ConditionalOrderView,
): Pick<ExistingLeg, 'breakevenFloor' | 'floorUserPrice'> {
  const floor = breakevenFloorOf(item);
  if (!floor) return {};
  const user = userPriceUnderFloor(item);
  return { breakevenFloor: floor, ...(user ? { floorUserPrice: user } : {}) };
}

type NativeTarget = Extract<
  PerpLegAmendTarget,
  { carrier: 'exchange' | 'plan' }
>;

export function nativeExistingOrigin(
  target: NativeTarget,
): Extract<PerpProtectionExistingOrigin, { carrier: 'exchange' | 'plan' }> {
  if (target.carrier === 'exchange') {
    const l = target.leg;
    return {
      type: 'existing',
      carrier: 'exchange',
      orderId: l.orderId,
      seen: {
        triggerPrice: l.triggerPrice,
        ...(l.quantity ? { quantity: l.quantity } : {}),
        ...(l.orderPrice ? { orderPrice: l.orderPrice } : {}),
        source: l.source,
      },
    };
  }
  const o = target.order;
  return {
    type: 'existing',
    carrier: 'plan',
    planOrderId: o.planOrderId,
    seen: {
      triggerPrice: o.triggerPrice,
      quantity: o.quantity,
      ...(o.price ? { orderPrice: o.price } : {}),
      source: o.triggerSource,
    },
  };
}

export function rowAmendViaProtectionSet(
  p: Pick<PerpPanelPosition, 'platformTpsl' | 'platformBackstops'>,
  triggers: Pick<Triggers, 'platformSide'> | undefined,
): boolean {
  if (!p.platformTpsl?.length && !p.platformBackstops?.length) return true;
  return triggers !== undefined && !breakevenOnOf(p, triggers);
}

export function nativeRowLeg(args: {
  ref: string;
  target: NativeTarget;
  rule: PositionRuleDraft;
  grid: LegGrid;
  positionQty: string;
}): PerpProtectionLeg {
  const { target, rule, grid } = args;
  let cur: {
    trigger: string;
    qty: string;
    execution: 'market' | 'limit';
    orderPrice: string | undefined;
    src: PerpProtectionLeg['src'];
  };
  let patch: {
    triggerPrice?: string;
    quantity?: string;
    execution?: 'market' | 'limit';
    orderPrice?: string;
    triggerSource?: PerpProtectionLeg['src'];
  };
  if (target.carrier === 'exchange') {
    const l = target.leg;
    cur = {
      trigger: l.triggerPrice,
      qty: l.quantity ?? args.positionQty,
      execution: l.execution,
      orderPrice: l.orderPrice,
      src: l.source,
    };
    patch = exchangeLegPatch(l, rule, grid);
  } else {
    const o = target.order;
    cur = {
      trigger: o.triggerPrice,
      qty: o.quantity,
      execution: o.execution,
      orderPrice: o.price,
      src: o.triggerSource,
    };
    const { price, ...rest } = planLegPatch(o, rule, grid);
    patch = { ...rest, ...(price !== undefined ? { orderPrice: price } : {}) };
  }
  const execution = patch.execution ?? cur.execution;
  const orderPrice = patch.orderPrice ?? cur.orderPrice;
  let exec: PerpProtectionLeg['exec'] = { type: 'market' };
  if (execution === 'limit') {
    if (orderPrice === undefined) {
      throw new Error('nativeRowLeg: limit execution without an order price');
    }
    exec = { type: 'limit', price: orderPrice };
  }
  return {
    ref: args.ref,
    side: rule.side,
    kind: 'fixed',
    trigger: patch.triggerPrice ?? cur.trigger,
    qty: patch.quantity ?? cur.qty,
    exec,
    src: patch.triggerSource ?? cur.src,
    origin: nativeExistingOrigin(target),
  };
}

export function rowProtectionRequest(args: {
  p: PerpPanelPosition;
  legs: PerpProtectionLeg[];
  idempotencyKey: string;
}): PerpProtectionSetRequestInput & { accountId: string } {
  const { p } = args;
  return {
    exchange: p.ref.exchange,
    accountId: p.accountId,
    symbol: p.ref.symbol,
    positionSide: p.side,
    ...(p.marginMode ? { marginMode: p.marginMode } : {}),
    legs: args.legs,
    remove: [],
    breakeven: false,
    idempotencyKey: args.idempotencyKey,
  };
}

export interface QtyGrid {
  qtyDp: number;
  lotSize: number;
}

export function truncQty(v: number, grid: QtyGrid): string {
  if (!Number.isFinite(v) || v <= 0) return '';
  const { qtyDp, lotSize } = grid;
  if (lotSize > 0) {
    const lots = Math.floor(v / lotSize + 1e-6);
    return lots > 0 ? formatDecimal(lots * lotSize, qtyDp) : '';
  }
  const f = 10 ** qtyDp;
  return formatDecimal(Math.floor(v * f + 1e-9) / f, qtyDp);
}

export function draftQty(
  rule: PositionRuleDraft,
  ctx: PositionCtx,
  grid: QtyGrid,
): string {
  return truncQty(ruleQty(ctx, rule), grid);
}

const sameNum = (a: string | undefined, b: string | undefined) => {
  const x = pnum(a);
  const y = pnum(b);
  if (Number.isNaN(x) || Number.isNaN(y))
    return Number.isNaN(x) === Number.isNaN(y);
  return Math.abs(x - y) <= Math.max(1e-12, Math.abs(y) * 1e-9);
};

export function draftChanged(
  seed: PositionRuleDraft,
  rule: PositionRuleDraft,
  ctx: PositionCtx,
  grid: QtyGrid,
): boolean {
  if (rule.src !== seed.src) return true;
  if (rule.exec !== seed.exec) return true;
  if (rule.exec === 'limit' && !sameNum(rule.limit, seed.limit)) return true;
  if (draftQty(rule, ctx, grid) !== draftQty(seed, ctx, grid)) return true;
  if (rule.kind === 'trailing') return !sameNum(rule.cb, seed.cb);
  return !sameNum(rule.trigger, seed.trigger);
}

export function legOfDraft(
  rule: PositionRuleDraft,
  ex: ExistingLeg | undefined,
  ctx: PositionCtx,
  grid: QtyGrid & { priceDp: number },
): PerpProtectionLeg {
  const exec: PerpProtectionLeg['exec'] =
    rule.exec === 'limit' && rule.kind === 'fixed'
      ? { type: 'limit', price: limitOrderPrice(rule) }
      : { type: 'market' };
  const trigger =
    rule.kind === 'fixed'
      ? rule.trigger
      : ex?.activationPrice !== undefined
        ? ex.activationPrice
        : rule.side === 'tp'
          ? triggerFromPct(ctx, 'roi', rule.pct, grid.priceDp)
          : undefined;
  return {
    ref: rule.id,
    side: rule.side,
    kind: rule.kind,
    ...(trigger ? { trigger } : {}),
    ...(rule.kind === 'trailing'
      ? {
          callback: {
            type: rule.cbAbs ? ('abs' as const) : ('pct' as const),
            value: rule.cb,
          },
        }
      : {}),
    qty: draftQty(rule, ctx, grid),
    exec,
    src: perpRuleSource(rule.src),
    origin: ex?.origin ?? { type: 'new' },
  };
}

export function protectionRequest(args: {
  p: PerpPanelPosition;
  drafts: readonly PositionRuleDraft[];
  existing: Readonly<Record<string, ExistingLeg>>;
  removed: readonly string[];
  breakeven: boolean;
  ladder: boolean;
  tpFilled: boolean;
  idempotencyKey: string;
  ctx: PositionCtx;
  grid: QtyGrid & { priceDp: number };
}): PerpProtectionSetRequestInput & { accountId: string } {
  const { p } = args;
  const breakeven = breakevenCarried(
    args.breakeven,
    args.drafts,
    args.ctx,
    args.grid,
    args.tpFilled,
  );
  return {
    exchange: p.ref.exchange,
    accountId: p.accountId,
    symbol: p.ref.symbol,
    positionSide: p.side,
    ...(p.marginMode ? { marginMode: p.marginMode } : {}),
    legs: args.drafts.map((d) =>
      legOfDraft(d, args.existing[d.id], args.ctx, args.grid),
    ),
    remove: args.removed.flatMap((id): PerpProtectionRemoval[] => {
      const ex = args.existing[id];
      if (!ex) return [];
      return [{ ref: id, side: ex.side, origin: ex.origin }];
    }),
    breakeven,
    ...(breakeven &&
    args.ladder &&
    ladderBlockerOf(args.drafts, args.ctx, args.grid, args.tpFilled) === null
      ? { breakevenMode: 'ladder' as const }
      : {}),
    idempotencyKey: args.idempotencyKey,
  };
}

export function breakevenCarried(
  on: boolean,
  drafts: readonly PositionRuleDraft[],
  ctx: PositionCtx,
  grid: QtyGrid,
  tpFilled: boolean,
): boolean {
  return on && breakevenBlockerOf(drafts, ctx, grid, tpFilled) === null;
}

export function breakevenBlockerOf(
  drafts: readonly PositionRuleDraft[],
  ctx: PositionCtx,
  grid: QtyGrid,
  tpFilled: boolean,
) {
  return perpProtectionBreakevenBlocker(
    drafts.map((d) => ({ side: d.side, qty: draftQty(d, ctx, grid) || '0' })),
    String(ctx.qty),
    { tpFilled },
  );
}

export function ladderBlockerOf(
  drafts: readonly PositionRuleDraft[],
  ctx: PositionCtx,
  grid: QtyGrid,
  tpFilled: boolean,
) {
  return perpProtectionLadderBlocker(
    drafts.map((d) => ({
      side: d.side,
      kind: d.kind,
      qty: draftQty(d, ctx, grid) || '0',
    })),
    String(ctx.qty),
    { filledRungs: tpFilled ? 1 : 0 },
  );
}

export function protectionBackstopPlanned(
  drafts: readonly PositionRuleDraft[],
  ctx: PositionCtx,
  grid: QtyGrid,
  breakeven: boolean,
): boolean {
  if (!(ctx.qty > 0)) return false;
  const qty = (d: PositionRuleDraft) => {
    const q = Number(draftQty(d, ctx, grid));
    return Number.isFinite(q) ? q : 0;
  };
  return backstopPlanned({
    breakeven,
    hasTakeProfit: drafts.some((d) => d.side === 'tp' && qty(d) > 0),
    stopCoverPct:
      (drafts.filter((d) => d.side === 'sl').reduce((n, d) => n + qty(d), 0) /
        ctx.qty) *
      100,
  });
}

export function targetCarrierOf(args: {
  drafts: readonly PositionRuleDraft[];
  existing: Readonly<Record<string, ExistingLeg>>;
  breakeven: boolean;
  nativeUnavailable: boolean;
  backstopLive: boolean;
}): 'plan' | 'platform' {
  return perpProtectionTargetCarrier({
    legs: args.drafts.map((d) => ({
      kind: d.kind,
      origin: args.existing[d.id]?.origin ?? { type: 'new' as const },
    })),
    breakeven: args.breakeven,
    backstopLive: args.backstopLive,
    nativeUnavailable: args.nativeUnavailable,
  });
}

export interface PreviewItem {
  id: string;
  side: 'tp' | 'sl';
  kind: 'fixed' | 'trailing';
  price: string;
  from?: PerpProtectionCarrier;
  to?: PerpProtectionCarrier;
  effective?: string | undefined;
  sameOrder?: boolean;
  breakevenTo?: boolean;
}

export interface ProtectionPreview {
  target: 'plan' | 'platform';
  kept: PreviewItem[];
  amended: PreviewItem[];
  canceled: PreviewItem[];
  placed: PreviewItem[];
  migrated: PreviewItem[];
  backstop?: NonNullable<ReturnType<typeof backstopFate>>;
  breakevenLine?: {
    line: string;
    held: string;
    action: 'refused' | 'floorCrossed' | 'held';
  };
}

export function previewChangeCount(
  preview: Pick<
    ProtectionPreview,
    'amended' | 'canceled' | 'placed' | 'migrated' | 'backstop'
  >,
  toggled: boolean,
): number {
  const legs =
    preview.amended.length +
    preview.canceled.length +
    preview.placed.length +
    preview.migrated.length;
  const backstop =
    preview.backstop && preview.backstop.action !== 'kept' ? 1 : 0;
  return legs > 0 || toggled ? legs + backstop : 0;
}

export function previewChanges(args: {
  drafts: readonly PositionRuleDraft[];
  existing: Readonly<Record<string, ExistingLeg>>;
  removed: readonly string[];
  breakeven: boolean;
  nativeUnavailable: boolean;
  backstops: readonly Pick<ConditionalOrderView, 'trigger' | 'groupId'>[];
  tpFilled: boolean;
  ctx: PositionCtx;
  grid: QtyGrid;
  refPrice?: number | undefined;
  priceTick?: number | undefined;
}): ProtectionPreview {
  const target = targetCarrierOf({
    ...args,
    backstopLive: args.backstops.length > 0,
  });
  const qtyPct = (d: PositionRuleDraft) =>
    args.ctx.qty > 0
      ? ((Number(draftQty(d, args.ctx, args.grid)) || 0) / args.ctx.qty) * 100
      : 0;
  const carried = breakevenCarried(
    args.breakeven,
    args.drafts,
    args.ctx,
    args.grid,
    args.tpFilled,
  );
  const backstop = backstopFate({
    backstops: args.backstops,
    armedAt: armedLineOf(args.backstops),
    breakeven: carried,
    tpFilled: args.tpFilled,
    hasTakeProfit: args.drafts.some((d) => d.side === 'tp' && qtyPct(d) > 0),
    stopPcts: args.drafts.filter((d) => d.side === 'sl').map(qtyPct),
    writesLegs: args.drafts.length > 0,
    stopRemoved: args.removed.some((id) => {
      const ex = args.existing[id];
      return (
        ex?.side === 'sl' &&
        ex.carrier === 'platform' &&
        ex.groupId !== undefined &&
        args.backstops.some((b) => b.groupId === ex.groupId)
      );
    }),
  });
  const line = breakevenLineAhead({
    breakeven: carried,
    tpFilled: args.tpFilled,
    hasStop: args.drafts.some((d) => d.side === 'sl'),
    floors: [
      ...Object.values(args.existing).flatMap((e) =>
        e.side === 'sl' && e.breakevenFloor ? [e.breakevenFloor.price] : [],
      ),
      ...(armedLineOf(args.backstops) ? [armedLineOf(args.backstops)] : []),
    ],
    ctx: args.ctx,
    refPrice: args.refPrice,
    priceTick: args.priceTick,
  });
  const out: ProtectionPreview = {
    target,
    kept: [],
    amended: [],
    canceled: [],
    placed: [],
    migrated: [],
    ...(backstop ? { backstop } : {}),
    ...(line ? { breakevenLine: line } : {}),
  };
  const itemOf = (
    d: PositionRuleDraft,
    carrier?: PerpProtectionCarrier,
  ): PreviewItem => ({
    id: d.id,
    side: d.side,
    kind: d.kind,
    price: d.kind === 'fixed' ? d.trigger : d.cb,
    ...(carrier ? { from: carrier } : {}),
  });
  for (const d of args.drafts) {
    const ex = args.existing[d.id];
    if (!ex) {
      out.placed.push({ ...itemOf(d), to: target });
      continue;
    }
    const breakevenFlip =
      ex.side === 'sl' && (ex.breakevenAfterTp === true) !== carried;
    if (ex.carrier !== 'platform' && target === 'platform') {
      out.migrated.push({
        ...itemOf(d, ex.carrier),
        to: 'platform',
        ...(breakevenFlip ? { breakevenTo: carried } : {}),
      });
      continue;
    }
    if (
      draftChanged(ex.seed, d, args.ctx, args.grid) ||
      (ex.carrier === 'platform' && breakevenFlip)
    ) {
      const held =
        d.kind === 'fixed'
          ? floorHeldAt(ex.breakevenFloor, d.trigger)
          : undefined;
      out.amended.push({
        ...itemOf(d, ex.carrier),
        ...(held ? { effective: held } : {}),
        ...(ex.carrier === 'platform' && breakevenFlip
          ? { breakevenTo: carried }
          : {}),
      });
    } else {
      out.kept.push(itemOf(d, ex.carrier));
    }
  }
  const orderOf = (id: string) => {
    const ex = args.existing[id];
    return ex?.carrier === 'exchange' ? ex.orderId : undefined;
  };
  const listed = new Set<string>();
  for (const id of args.removed) {
    const ex = args.existing[id];
    if (!ex || listed.has(id)) continue;
    const o = orderOf(id);
    const group = [id];
    if (o !== undefined) {
      group.push(...args.removed.filter((k) => k !== id && orderOf(k) === o));
    }
    for (const k of group) {
      const e = args.existing[k];
      if (!e || listed.has(k)) continue;
      listed.add(k);
      out.canceled.push({
        ...itemOf(e.seed, e.carrier),
        ...(group.length > 1 ? { sameOrder: true } : {}),
      });
    }
  }
  return out;
}

export function attachedPartnerOf(
  existing: Readonly<Record<string, ExistingLeg>>,
  id: string,
  exchange: string,
): string | undefined {
  if (exchange !== 'bitget') return undefined;
  const ex = existing[id];
  if (ex?.carrier !== 'exchange' || ex.orderId === undefined) {
    return undefined;
  }
  return Object.entries(existing).find(
    ([k, o]) =>
      k !== id && o.carrier === 'exchange' && o.orderId === ex.orderId,
  )?.[0];
}

export function breakevenLineAhead(args: {
  breakeven: boolean;
  tpFilled: boolean;
  hasStop: boolean;
  floors: readonly (string | undefined)[];
  ctx: PositionCtx;
  refPrice: number | undefined;
  priceTick: number | undefined;
}): ProtectionPreview['breakevenLine'] {
  if (!args.breakeven || !args.tpFilled || !args.hasStop) return undefined;
  if (!(args.refPrice !== undefined && args.refPrice > 0)) return undefined;
  if (!(args.ctx.entry > 0)) return undefined;
  const favorableUp = args.ctx.long;
  const held = args.floors.reduce<number>(
    (n, f) => withHeldFloor(n, Number(f ?? 0) || 0, favorableUp),
    0,
  );
  const line = perpBreakevenLine({
    anchor: args.ctx.entry,
    current: held,
    feePct: perpBreakevenFeePct({}),
    favorableUp,
    tick: args.priceTick,
  });
  const hold = perpBreakevenHold({
    current: held,
    next: Number(line),
    price: args.refPrice,
    favorableUp,
  });
  const effective = hold ? held : Number(line);
  const out = { line, held: String(held) };
  if (stopLineCrossed({ line: effective, price: args.refPrice, favorableUp })) {
    return { ...out, action: hold ? 'floorCrossed' : 'refused' };
  }
  return hold ? { ...out, action: 'held' } : undefined;
}
