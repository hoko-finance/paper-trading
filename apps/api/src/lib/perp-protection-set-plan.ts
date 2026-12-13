import type {
  ConditionalExecution,
  ConditionalSpec,
  PerpPlanTriggerSource,
  PerpProtectionCarrier,
  PerpProtectionLeg,
  PerpProtectionRemoval,
  PerpProtectionSetRequest,
} from '@hoko/schemas';
import {
  absDistanceWithinBound,
  alignTriggerAwayFromAnchor,
  alignTriggerToGrid,
  formatGridDecimal,
  limitOnFillSide,
  perpProtectionBreakevenBlocker,
  perpProtectionExistingKey,
  perpProtectionLadderBlocker,
  perpProtectionTargetCarrier,
} from '@hoko/schemas';
import {
  decStr,
  type ExistingOrigin,
  type LegOp as SharedLegOp,
  type ProtectionOps as SharedProtectionOps,
  type StepResult,
  sameNum,
} from './protection-set-plan';

export {
  type CasCurrent,
  casCheck,
  currentMatchesSeen,
  duplicateLegPrice,
  type ExistingOrigin,
  groupLayout,
  type PlatformWriteResult,
  platformRemovalsWithoutWrite,
  runProtectionPlan,
  type StepResult,
} from './protection-set-plan';

export interface CurrentLeg {
  key: string;
  carrier: PerpProtectionCarrier;
  side: 'tp' | 'sl';
  id: string;
  triggerPrice: string;
  quantity?: string;
  orderPrice?: string;
  source?: PerpPlanTriggerSource;
  execution: 'market' | 'limit';
  revision?: number;
  trailing?: boolean;
  callback?: { type: 'pct' | 'abs'; value: string };
  limitOffsetAbs?: string;
  limitOffsetPct?: string;
}

export const decideTargetCarrier = perpProtectionTargetCarrier;

export type LegOp = SharedLegOp<PerpProtectionLeg>;
export type ProtectionOps = SharedProtectionOps<PerpProtectionLeg>;

export function nativeTargetDiff(
  leg: PerpProtectionLeg,
  seen: Extract<ExistingOrigin, { carrier: 'exchange' | 'plan' }>['seen'],
): {
  trigger: boolean;
  quantity: boolean;
  execution: boolean;
  orderPrice: boolean;
  source: boolean;
} {
  const targetPrice = leg.exec.type === 'limit' ? leg.exec.price : undefined;
  const seenExec = seen.orderPrice !== undefined ? 'limit' : 'market';
  const targetExec = leg.exec.type === 'market' ? 'market' : 'limit';
  return {
    trigger: !sameNum(leg.trigger, seen.triggerPrice),
    quantity: seen.quantity !== undefined && !sameNum(leg.qty, seen.quantity),
    execution: targetExec !== seenExec,
    orderPrice:
      targetExec === 'limit' &&
      seenExec === 'limit' &&
      !sameNum(targetPrice, seen.orderPrice),
    source: seen.source !== undefined && leg.src !== seen.source,
  };
}

function anyDiff(d: ReturnType<typeof nativeTargetDiff>): boolean {
  return d.trigger || d.quantity || d.execution || d.orderPrice || d.source;
}

export function platformTargetChanged(
  leg: PerpProtectionLeg,
  cur: CurrentLeg,
): boolean {
  if (cur.quantity !== undefined && !sameNum(leg.qty, cur.quantity)) {
    return true;
  }
  if (cur.source !== undefined && leg.src !== cur.source) return true;
  if ((leg.kind === 'trailing') !== Boolean(cur.trailing)) return true;
  if (leg.kind === 'trailing') {
    if (
      leg.callback &&
      (leg.callback.type !== cur.callback?.type ||
        !sameNum(leg.callback.value, cur.callback?.value))
    ) {
      return true;
    }
    if (leg.trigger !== undefined && !sameNum(leg.trigger, cur.triggerPrice)) {
      return true;
    }
    if (leg.exec.type === 'market') return cur.execution !== 'market';
    if (leg.exec.type === 'limit_offset') {
      return (
        cur.execution !== 'limit' ||
        !sameNum(leg.exec.offsetAbs, cur.limitOffsetAbs)
      );
    }
    return true;
  }
  if (!sameNum(leg.trigger, cur.triggerPrice)) return true;
  if (leg.exec.type === 'market') return cur.execution !== 'market';
  if (leg.exec.type !== 'limit' || cur.execution !== 'limit') return true;
  const offset = Math.abs(Number(leg.trigger) - Number(leg.exec.price));
  const curOffset =
    cur.limitOffsetAbs !== undefined
      ? Number(cur.limitOffsetAbs)
      : cur.limitOffsetPct !== undefined
        ? Number.NaN
        : 0;
  return !sameNum(String(offset), String(curOffset));
}

export function classifyLegs(
  legs: readonly PerpProtectionLeg[],
  target: 'plan' | 'platform',
  current: ReadonlyMap<string, CurrentLeg>,
): LegOp[] {
  return legs.map((leg): LegOp => {
    const o = leg.origin;
    if (o.type === 'new') return { op: 'place', leg };
    if (o.carrier === 'platform') {
      const cur = current.get(perpProtectionExistingKey(o, leg.side));
      return {
        op: 'regroup',
        leg,
        origin: o,
        changed: cur ? platformTargetChanged(leg, cur) : true,
      };
    }
    if (target === 'platform') return { op: 'migrate', leg, origin: o };
    return anyDiff(nativeTargetDiff(leg, o.seen))
      ? { op: 'amend', leg, origin: o }
      : { op: 'keep', leg, origin: o };
  });
}

export type ValidationError =
  | 'breakeven_without_tp'
  | 'breakeven_tp_closes_all'
  | 'qty_exceeds_position'
  | 'exchange_leg_qty_not_amendable'
  | 'attached_pair_split_unsupported'
  | 'limit_price_beyond_trigger'
  | 'breakeven_ladder_tp_not_fixed'
  | 'breakeven_ladder_too_few_rungs';

const LADDER_ERROR = {
  ladder_tp_not_fixed: 'breakeven_ladder_tp_not_fixed',
  ladder_too_few_rungs: 'breakeven_ladder_too_few_rungs',
} as const;

const BREAKEVEN_ERROR = {
  no_take_profit: 'breakeven_without_tp',
  tp_closes_all: 'breakeven_tp_closes_all',
} as const;

export function breakevenInEffect(
  req: Pick<PerpProtectionSetRequest, 'legs' | 'breakeven'>,
): boolean {
  return req.legs.length > 0 && req.breakeven;
}

export function validateRequest(args: {
  req: PerpProtectionSetRequest;
  positionQty: number;
  exchange: string;
  target: 'plan' | 'platform';
  tpFilled: boolean;
  positionSide: 'long' | 'short';
}): ValidationError | undefined {
  const { req } = args;
  if (
    req.legs.some(
      (l) =>
        l.kind === 'fixed' &&
        l.exec.type === 'limit' &&
        l.trigger !== undefined &&
        !limitOnFillSide(
          args.positionSide,
          Number(l.trigger),
          Number(l.exec.price),
        ),
    )
  ) {
    return 'limit_price_beyond_trigger';
  }
  if (breakevenInEffect(req)) {
    const blocker = perpProtectionBreakevenBlocker(
      req.legs,
      String(args.positionQty),
      { tpFilled: args.tpFilled },
    );
    if (blocker) return BREAKEVEN_ERROR[blocker];
    if (req.breakevenMode === 'ladder') {
      const ladder = perpProtectionLadderBlocker(
        req.legs,
        String(args.positionQty),
        { filledRungs: args.tpFilled ? 1 : 0 },
      );
      if (ladder) return LADDER_ERROR[ladder];
    }
  }
  const tol = Math.max(1e-12, args.positionQty * 1e-9);
  const sizeUntouched = (l: PerpProtectionSetRequest['legs'][number]) =>
    args.target === 'plan' &&
    l.origin.type === 'existing' &&
    l.origin.carrier !== 'platform' &&
    l.origin.seen.quantity !== undefined &&
    !nativeTargetDiff(l, l.origin.seen).quantity;
  if (
    req.legs.some(
      (l) => !sizeUntouched(l) && Number(l.qty) > args.positionQty + tol,
    )
  ) {
    return 'qty_exceeds_position';
  }
  if (args.target === 'plan') {
    for (const l of req.legs) {
      if (
        l.origin.type === 'existing' &&
        l.origin.carrier === 'exchange' &&
        nativeTargetDiff(l, l.origin.seen).quantity
      ) {
        return 'exchange_leg_qty_not_amendable';
      }
    }
  }
  if (args.exchange === 'bitget') {
    const leaving = new Map<string, number>();
    const staying = new Map<string, number>();
    const bump = (m: Map<string, number>, id: string) =>
      m.set(id, (m.get(id) ?? 0) + 1);
    for (const r of req.remove) {
      if (r.origin.carrier === 'exchange') bump(leaving, r.origin.orderId);
    }
    for (const l of req.legs) {
      if (l.origin.type !== 'existing' || l.origin.carrier !== 'exchange') {
        continue;
      }
      bump(args.target === 'platform' ? leaving : staying, l.origin.orderId);
    }
    for (const id of leaving.keys()) {
      if (staying.has(id)) return 'attached_pair_split_unsupported';
    }
  }
  return undefined;
}

export type LegQtyError = 'qty_below_min_size' | 'qty_off_grid';

export function legQtyGridError(
  qty: number,
  meta: { lotSize: number; minTradeSize: number },
): LegQtyError | undefined {
  if (meta.minTradeSize > 0 && qty < meta.minTradeSize * (1 - 1e-9)) {
    return 'qty_below_min_size';
  }
  if (meta.lotSize > 0) {
    const steps = qty / meta.lotSize;
    if (Math.abs(steps - Math.round(steps)) > 1e-6) return 'qty_off_grid';
  }
  return undefined;
}

export function legQtyViolation(
  ops: readonly LegOp[],
  current: ReadonlyMap<string, CurrentLeg>,
  meta: { lotSize: number; minTradeSize: number },
): LegQtyError | undefined {
  for (const op of ops) {
    if (legQtySetByRequest(op, current)) {
      const err = legQtyGridError(Number(op.leg.qty), meta);
      if (err) return err;
      continue;
    }
    if (
      op.op === 'migrate' &&
      op.origin.carrier !== 'platform' &&
      op.origin.seen.quantity === undefined
    ) {
      const err = legQtyGridError(Number(op.leg.qty), {
        lotSize: meta.lotSize,
        minTradeSize: 0,
      });
      if (err) return err;
    }
  }
  return undefined;
}

function legQtySetByRequest(
  op: LegOp,
  current: ReadonlyMap<string, CurrentLeg>,
): boolean {
  switch (op.op) {
    case 'place':
      return true;
    case 'keep':
      return false;
    case 'amend':
    case 'migrate':
      return (
        op.origin.carrier !== 'platform' &&
        nativeTargetDiff(op.leg, op.origin.seen).quantity
      );
    case 'regroup': {
      const cur = current.get(
        perpProtectionExistingKey(op.origin, op.leg.side),
      );
      return cur?.quantity !== undefined && !sameNum(op.leg.qty, cur.quantity);
    }
  }
}

export interface PositionFrame {
  side: 'long' | 'short';
  avgPrice: number;
  qty: number;
  marginMode?: 'cross' | 'isolated' | undefined;
  tickSize: number;
}

export function limitOffsetFor(
  side: 'long' | 'short',
  trigger: number,
  price: number,
): number | undefined {
  const offset = side === 'long' ? trigger - price : price - trigger;
  return offset >= 0 ? offset : undefined;
}

export type SpecBuildError =
  | 'limit_price_beyond_trigger'
  | 'hard_stop_beyond_zero'
  | 'callback_beyond_zero'
  | 'limit_offset_beyond_zero';

export function newLegSpec(args: {
  leg: PerpProtectionLeg;
  pos: PositionFrame;
  ratioPct: string;
  stageIndex?: number | undefined;
  breakeven: boolean;
  ladder?: boolean | undefined;
}): { ok: true; spec: ConditionalSpec } | { ok: false; error: SpecBuildError } {
  const { leg, pos } = args;
  const favorUp = pos.side === 'long';
  const kind = leg.side;
  const up = kind === 'tp' ? favorUp : !favorUp;
  const tick = pos.tickSize;
  const anchor = pos.avgPrice;
  const common = {
    ratioPct: args.ratioPct,
    ...(args.stageIndex !== undefined ? { stageIndex: args.stageIndex } : {}),
    anchorPremium: decStr(anchor),
    positionSide: pos.side,
    ...(pos.marginMode ? { marginMode: pos.marginMode } : {}),
    baseQty: decStr(pos.qty),
  };
  const breakevenFlag: { breakevenAfterTp?: true; breakevenMode?: 'ladder' } =
    kind === 'sl' && args.breakeven
      ? {
          breakevenAfterTp: true,
          ...(args.ladder ? { breakevenMode: 'ladder' as const } : {}),
        }
      : {};

  if (leg.kind === 'trailing') {
    const cb = leg.callback;
    if (!cb) return { ok: false, error: 'callback_beyond_zero' };
    const fromEntry = kind === 'sl' && leg.trigger === undefined;
    const activation = fromEntry ? anchor : Number(leg.trigger);
    if (
      cb.type === 'abs' &&
      !absDistanceWithinBound({
        distance: Number(cb.value),
        reference: activation,
        lineBelow: favorUp,
      })
    ) {
      return { ok: false, error: 'callback_beyond_zero' };
    }
    let hardStop: number | undefined;
    if (fromEntry) {
      const distance =
        cb.type === 'abs'
          ? Number(cb.value)
          : anchor * (Number(cb.value) / 100);
      hardStop = alignTriggerAwayFromAnchor(
        anchor + (favorUp ? -1 : 1) * distance,
        anchor,
        !favorUp,
        tick,
      );
      if (hardStop === undefined) {
        return { ok: false, error: 'hard_stop_beyond_zero' };
      }
    }
    if (
      leg.exec.type === 'limit_offset' &&
      !absDistanceWithinBound({
        distance: Number(leg.exec.offsetAbs),
        reference: activation,
        lineBelow: favorUp,
      })
    ) {
      return { ok: false, error: 'limit_offset_beyond_zero' };
    }
    const activationStr = fromEntry
      ? decStr(activation)
      : formatGridDecimal(alignTriggerToGrid(activation, favorUp, tick), tick);
    return {
      ok: true,
      spec: {
        kind,
        trigger: {
          source: leg.src,
          direction: favorUp ? 'risesTo' : 'fallsTo',
          refPrice: decStr(anchor),
        },
        execution:
          leg.exec.type === 'limit_offset'
            ? { type: 'limit', limitOffsetAbs: leg.exec.offsetAbs }
            : { type: 'market' },
        trailing: {
          activationPrice: activationStr,
          ...(cb.type === 'abs'
            ? { callbackAbs: cb.value }
            : { callbackPct: cb.value }),
          ...(hardStop !== undefined
            ? { hardStopPrice: formatGridDecimal(hardStop, tick) }
            : {}),
        },
        ...common,
        ...breakevenFlag,
      },
    };
  }

  const trigger = alignTriggerToGrid(Number(leg.trigger), up, tick);
  let execution: ConditionalExecution = { type: 'market' };
  if (leg.exec.type === 'limit') {
    const price = Number(leg.exec.price);
    if (!limitOnFillSide(pos.side, Number(leg.trigger), price)) {
      return { ok: false, error: 'limit_price_beyond_trigger' };
    }
    const offset = limitOffsetFor(pos.side, trigger, price) ?? 0;
    execution =
      offset > 0
        ? { type: 'limit', limitOffsetAbs: formatGridDecimal(offset, tick) }
        : { type: 'limit' };
  }
  return {
    ok: true,
    spec: {
      kind,
      trigger: {
        source: leg.src,
        direction: up ? 'risesTo' : 'fallsTo',
        price: formatGridDecimal(trigger, tick),
        refPrice: decStr(anchor),
        absolute: true,
      },
      execution,
      ...common,
      ...breakevenFlag,
    },
  };
}

export function regroupSpec(args: {
  spec: ConditionalSpec;
  pos: PositionFrame;
  ratioPct: string;
  stageIndex?: number | undefined;
  breakeven: boolean;
  ladder?: boolean | undefined;
}): ConditionalSpec {
  const s = args.spec;
  if (s.kind !== 'tp' && s.kind !== 'sl') return s;
  const {
    baseLotId: _lot,
    baseManualClosed: _manual,
    stageIndex: _stage,
    ...rest
  } = s;
  const next = {
    ...rest,
    ratioPct: args.ratioPct,
    ...(args.stageIndex !== undefined ? { stageIndex: args.stageIndex } : {}),
    anchorPremium: decStr(args.pos.avgPrice),
    positionSide: args.pos.side,
    ...(args.pos.marginMode ? { marginMode: args.pos.marginMode } : {}),
    baseQty: decStr(args.pos.qty),
  };
  if (next.kind === 'sl') {
    const { breakevenMode: _mode, ...stop } = next;
    return {
      ...stop,
      breakevenAfterTp: args.breakeven,
      ...(args.breakeven && args.ladder
        ? { breakevenMode: 'ladder' as const }
        : {}),
    };
  }
  return next;
}

export function nativeAmendStep(
  r: { ok: true } | { ok: false; error: string; ackUnknown?: boolean },
): StepResult {
  if (r.ok) return { ok: true };
  return {
    ok: false,
    error: r.error,
    ...(r.ackUnknown ? { ackUnknown: true } : {}),
  };
}

export function nativeExclusions(
  ops: readonly LegOp[],
  removals: readonly PerpProtectionRemoval[],
  exchangeLegsByOrder: ReadonlyMap<string, readonly ('tp' | 'sl')[]>,
): Set<string> {
  const leaving = new Map<string, Set<'tp' | 'sl'>>();
  const out = new Set<string>();
  const add = (o: ExistingOrigin, side: 'tp' | 'sl') => {
    if (o.carrier === 'plan') out.add(o.planOrderId);
    if (o.carrier === 'exchange') {
      const s = leaving.get(o.orderId) ?? new Set();
      s.add(side);
      leaving.set(o.orderId, s);
    }
  };
  for (const op of ops) if (op.op === 'migrate') add(op.origin, op.leg.side);
  for (const r of removals) add(r.origin, r.side);
  for (const [orderId, sides] of leaving) {
    const all = exchangeLegsByOrder.get(orderId) ?? [];
    if (all.every((s) => sides.has(s))) out.add(orderId);
  }
  return out;
}
