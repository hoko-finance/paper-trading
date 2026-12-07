import { schema } from '@hoko/db';
import { isLiveLegStatus } from '@hoko/tpsl-domain';
import { eq } from 'drizzle-orm';
import { db } from '../lib/db';
import type { ConditionalRow } from './executor';

const { orders } = schema;

export const OPEN_STATUSES = ['pending', 'open', 'partiallyFilled'] as const;

export function floorToStep(value: number, step: number): number {
  if (!(step > 0)) return value;
  return Math.floor((value / step) * (1 + 1e-9)) * step;
}

export interface StageClosed {
  stageIndex: number;
  ratioPct: number;
  closed: number;
  pending?: number;
  live?: boolean;
}

export function lastStageTarget(args: {
  baseFilled: number;
  stageIndex: number;
  ratioPct: number;
  stages: StageClosed[];
}): number | undefined {
  if (args.stages.length < 2) return undefined;
  const maxIdx = Math.max(...args.stages.map((s) => s.stageIndex));
  if (args.stageIndex !== maxIdx) return undefined;
  if (args.stages.some((s) => s.stageIndex !== args.stageIndex && s.live))
    return undefined;
  const ratioSum = args.stages.reduce((n, s) => n + s.ratioPct, 0);
  const spoken = args.stages.reduce(
    (n, s) => n + s.closed + (s.pending ?? 0),
    0,
  );
  return (args.baseFilled * Math.min(ratioSum, 100)) / 100 - spoken;
}

export function capToGroupRemaining(args: {
  target: number;
  baseFilled: number;
  groupSpoken: number;
}): number {
  return Math.min(args.target, args.baseFilled - args.groupSpoken);
}

export function groupSpokenQty(args: {
  legs: readonly { id: string; kind: string }[];
  closed: ReadonlyMap<string, number>;
  pending: ReadonlyMap<string, number>;
  kind: string;
}): number {
  let sum = 0;
  for (const s of args.legs) {
    sum += args.closed.get(s.id) ?? 0;
    if (s.kind === args.kind) sum += args.pending.get(s.id) ?? 0;
  }
  return sum;
}

export function alignCloseQty(args: {
  target: number;
  closable: number;
  step: number;
  minBase: number;
}): number | 'nothing_closable' {
  const closableAligned = floorToStep(args.closable, args.step);
  if (!(closableAligned > 1e-12) || closableAligned + 1e-12 < args.minBase) {
    return 'nothing_closable';
  }
  const floored = floorToStep(args.target, args.step);
  if (floored + 1e-12 < args.minBase) {
    return Math.min(args.minBase, closableAligned);
  }
  return Math.min(floored, closableAligned);
}

export function foreignSellReservedQty(args: {
  open: {
    symbol: string;
    side: string;
    orderId: string;
    clientOrderId?: string;
    quantity: number;
    filledQuantity: number;
  }[];
  symbol: string;
  localExchangeOrderIds: ReadonlySet<string>;
  localClientOrderIds: ReadonlySet<string>;
}): number {
  let sum = 0;
  for (const o of args.open) {
    if (o.symbol !== args.symbol || o.side !== 'sell') continue;
    if (args.localExchangeOrderIds.has(o.orderId)) continue;
    if (o.clientOrderId && args.localClientOrderIds.has(o.clientOrderId)) {
      continue;
    }
    sum += Math.max(0, o.quantity - o.filledQuantity);
  }
  return sum;
}

export type CloseBase =
  | { ok: true; base: number }
  | {
      ok: false;
      reason: 'no_source_order' | 'source_not_filled' | 'source_in_flight';
    };

export async function loadCloseBase(
  row: ConditionalRow,
  opts: {
    requireTerminalSource: boolean;
    shrink: (row: ConditionalRow, base: number) => Promise<number>;
  },
): Promise<CloseBase> {
  const spec = row.spec;
  const frozenBase =
    (spec.kind === 'tp' || spec.kind === 'sl') && spec.baseQty !== undefined
      ? Number(spec.baseQty)
      : undefined;
  let base: number;
  if (frozenBase !== undefined) {
    if (!(frozenBase > 0)) {
      return { ok: false, reason: 'source_not_filled' };
    }
    base = frozenBase;
  } else {
    if (!row.sourceOrderId) {
      return { ok: false, reason: 'no_source_order' };
    }
    const src = await db.query.orders.findFirst({
      where: eq(orders.id, row.sourceOrderId),
      columns: { status: true, filledQuantity: true },
    });
    if (
      opts.requireTerminalSource &&
      src &&
      (OPEN_STATUSES as readonly string[]).includes(src.status)
    ) {
      return { ok: false, reason: 'source_in_flight' };
    }
    const srcFilled = src ? Number(src.filledQuantity) : 0;
    if (!(srcFilled > 0)) {
      return { ok: false, reason: 'source_not_filled' };
    }
    base = srcFilled;
  }
  return { ok: true, base: await opts.shrink(row, base) };
}

export type CloseTargetShape =
  | { shape: 'whole_leg'; groupId: string }
  | { shape: 'staged'; groupId: string; stageIndex: number }
  | { shape: 'single' };

export function closeTargetShape(
  row: Pick<ConditionalRow, 'groupId' | 'spec'>,
  ratioPct: number,
): CloseTargetShape {
  const wholeLeg = ratioPct >= 100 && Boolean(row.groupId);
  if (wholeLeg) {
    return { shape: 'whole_leg', groupId: row.groupId as string };
  }
  const spec = row.spec;
  const stageIndex =
    spec.kind === 'tp' || spec.kind === 'sl' ? spec.stageIndex : undefined;
  if (row.groupId && stageIndex !== undefined) {
    return { shape: 'staged', groupId: row.groupId, stageIndex };
  }
  return { shape: 'single' };
}

export type CloseTargetReads =
  | { shape: 'whole_leg'; groupClosed: number }
  | {
      shape: 'staged';
      stageIndex: number;
      groupLegs: readonly {
        id: string;
        kind: string;
        status: string;
        spec: ConditionalRow['spec'];
      }[];
      closed: ReadonlyMap<string, number>;
      children: readonly {
        conditionalOrderId: string;
        clientOrderId: string;
        quantity: string;
        filledQuantity: string | null;
      }[];
      ownAttempts: readonly string[];
    }
  | { shape: 'single'; ownClosed: number };

export function computeCloseTarget(args: {
  row: Pick<ConditionalRow, 'id' | 'kind'>;
  ratioPct: number;
  baseFilled: number;
  reads: CloseTargetReads;
}): number {
  const { row, ratioPct, baseFilled, reads } = args;
  if (reads.shape === 'whole_leg') {
    return (baseFilled * ratioPct) / 100 - reads.groupClosed;
  }
  if (reads.shape === 'staged') {
    const { stageIndex, groupLegs, closed, ownAttempts } = reads;
    const pending = new Map<string, number>();
    for (const c of reads.children) {
      if (
        c.conditionalOrderId === row.id &&
        ownAttempts.includes(c.clientOrderId)
      ) {
        continue;
      }
      const rest = Number(c.quantity) - Number(c.filledQuantity ?? 0);
      if (rest > 0) {
        pending.set(
          c.conditionalOrderId,
          (pending.get(c.conditionalOrderId) ?? 0) + rest,
        );
      }
    }
    const stages: StageClosed[] = [];
    const groupSpoken = groupSpokenQty({
      legs: groupLegs,
      closed,
      pending,
      kind: row.kind,
    });
    for (const s of groupLegs) {
      if (s.kind !== row.kind) continue;
      const sp = s.spec;
      if (sp.kind !== 'tp' && sp.kind !== 'sl') continue;
      if (sp.stageIndex === undefined) continue;
      stages.push({
        stageIndex: sp.stageIndex,
        ratioPct: Number(sp.ratioPct),
        closed: closed.get(s.id) ?? 0,
        pending: pending.get(s.id) ?? 0,
        live: s.id !== row.id && isLiveLegStatus(s.status),
      });
    }
    const target =
      lastStageTarget({ baseFilled, stageIndex, ratioPct, stages }) ??
      (baseFilled * ratioPct) / 100 - (closed.get(row.id) ?? 0);
    return capToGroupRemaining({ target, baseFilled, groupSpoken });
  }
  return (baseFilled * ratioPct) / 100 - reads.ownClosed;
}
