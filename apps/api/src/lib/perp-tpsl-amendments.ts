import { schema } from '@hoko/db';
import type { AttachedTpSl } from '@hoko/exchange-adapters';
import {
  AuthError,
  InvalidOrderError,
  OrderGoneError,
  PermissionError,
  PreWriteTimeoutError,
  RateLimitError,
  UnsupportedError,
} from '@hoko/exchange-adapters';
import type { PerpTpslLeg, PositionTpslLeg } from '@hoko/schemas';
import { db } from './db';

const { perpTpslAmendments } = schema;
type PerpTpslAmendmentLegState = schema.PerpTpslAmendmentLegState;

export type PerpTpslAmendmentRow = typeof perpTpslAmendments.$inferInsert;

export function amendFailureOutcome(e: unknown): 'ack_unknown' | undefined {
  if (
    e instanceof PreWriteTimeoutError ||
    e instanceof InvalidOrderError ||
    e instanceof OrderGoneError ||
    e instanceof PermissionError ||
    e instanceof AuthError ||
    e instanceof RateLimitError ||
    e instanceof UnsupportedError
  ) {
    return undefined;
  }
  return 'ack_unknown';
}

export function positionLegState(
  leg: PositionTpslLeg,
): PerpTpslAmendmentLegState {
  return {
    triggerPrice: leg.triggerPrice,
    source: leg.source,
    execution: leg.execution,
    ...(leg.execution === 'limit' && leg.orderPrice
      ? { orderPrice: leg.orderPrice }
      : {}),
    ...(leg.quantity ? { quantity: leg.quantity } : {}),
  };
}

export function positionLegAfter(
  before: PositionTpslLeg,
  payload: {
    triggerPrice: string;
    triggerSource?: PositionTpslLeg['source'];
    execution?: PositionTpslLeg['execution'];
    price?: string;
    quantity?: string | undefined;
  },
): PerpTpslAmendmentLegState {
  const execution = payload.execution ?? before.execution;
  const orderPrice =
    execution === 'limit' ? (payload.price ?? before.orderPrice) : undefined;
  return {
    triggerPrice: payload.triggerPrice,
    source: payload.triggerSource ?? before.source,
    execution,
    ...(orderPrice ? { orderPrice } : {}),
    ...((payload.quantity ?? before.quantity)
      ? { quantity: payload.quantity ?? before.quantity }
      : {}),
  };
}

export function attachedLegState(leg: PerpTpslLeg): PerpTpslAmendmentLegState {
  return {
    triggerPrice: leg.triggerPrice,
    source: leg.source,
    execution: leg.orderPrice ? 'limit' : 'market',
    ...(leg.orderPrice ? { orderPrice: leg.orderPrice } : {}),
  };
}

export function planAttachedAmendAuditRows(args: {
  userId: string;
  exchangeAccountId: string;
  exchange: PerpTpslAmendmentRow['exchange'];
  simulated: boolean;
  symbol: string;
  positionSide: 'long' | 'short' | undefined;
  planOrderId: string;
  changes: {
    leg: PerpTpslLeg['leg'];
    before: AttachedTpSl | undefined;
    after: AttachedTpSl | undefined;
  }[];
  outcome: PerpTpslAmendmentRow['outcome'];
}): PerpTpslAmendmentRow[] {
  const state = (l: AttachedTpSl): PerpTpslAmendmentLegState => ({
    triggerPrice: String(l.triggerPrice),
    source: l.source,
    execution: l.execution,
    ...(l.execution === 'limit' && l.price !== undefined
      ? { orderPrice: String(l.price) }
      : {}),
  });
  return args.changes.map((c) => ({
    userId: args.userId,
    exchangeAccountId: args.exchangeAccountId,
    exchange: args.exchange,
    simulated: args.simulated,
    symbol: args.symbol,
    positionSide: args.positionSide ?? null,
    target: 'plan_attached' as const,
    exchangeOrderId: args.planOrderId,
    leg: c.leg,
    before: c.before ? state(c.before) : null,
    after: c.after ? state(c.after) : null,
    outcome: args.outcome,
  }));
}

export async function recordPerpTpslAmendments(
  rows: PerpTpslAmendmentRow[],
): Promise<void> {
  if (rows.length === 0) return;
  try {
    await db.insert(perpTpslAmendments).values(rows);
  } catch (e) {
    console.error(
      `[perp-tpsl-amend-audit] insert failed account=${rows[0]?.exchangeAccountId} ex=${rows[0]?.exchangeOrderId} legs=${rows
        .map((r) => `${r.leg}:${r.after?.triggerPrice ?? '-'}`)
        .join(',')}: ${e instanceof Error ? e.message : e}`,
    );
  }
}

export function positionAmendAuditRows(args: {
  userId: string;
  exchangeAccountId: string;
  exchange: PerpTpslAmendmentRow['exchange'];
  simulated: boolean;
  symbol: string;
  positionSide: 'long' | 'short' | undefined;
  orderId: string;
  changes: {
    before: PositionTpslLeg;
    payload: Parameters<typeof positionLegAfter>[1];
  }[];
  outcome: PerpTpslAmendmentRow['outcome'];
}): PerpTpslAmendmentRow[] {
  return args.changes.map(({ before, payload }) => ({
    userId: args.userId,
    exchangeAccountId: args.exchangeAccountId,
    exchange: args.exchange,
    simulated: args.simulated,
    symbol: args.symbol,
    positionSide: args.positionSide ?? null,
    target: 'position_leg' as const,
    exchangeOrderId: args.orderId,
    legClientOrderId: before.clientOrderId ?? null,
    leg: before.leg,
    before: positionLegState(before),
    after: positionLegAfter(before, payload),
    outcome: args.outcome,
  }));
}

export function attachedAmendAuditRows(args: {
  userId: string;
  order: {
    id: string;
    exchangeAccountId: string;
    exchange: PerpTpslAmendmentRow['exchange'];
    simulated: boolean;
    symbol: string;
  };
  exchangeOrderId: string;
  changes: {
    leg: PerpTpslLeg['leg'];
    before: PerpTpslLeg | undefined;
    after: PerpTpslLeg | undefined;
  }[];
  outcome: PerpTpslAmendmentRow['outcome'];
}): PerpTpslAmendmentRow[] {
  const beforeState = (l: PerpTpslLeg | undefined) =>
    l && l.registered !== false ? attachedLegState(l) : null;
  return args.changes.map((c) => ({
    userId: args.userId,
    exchangeAccountId: args.order.exchangeAccountId,
    exchange: args.order.exchange,
    simulated: args.order.simulated,
    symbol: args.order.symbol,
    positionSide: null,
    target: 'order_attached' as const,
    exchangeOrderId: args.exchangeOrderId,
    localOrderId: args.order.id,
    leg: c.leg,
    before: beforeState(c.before),
    after: c.after ? attachedLegState(c.after) : null,
    outcome: args.outcome,
  }));
}

export function amendAckUnknown(e: unknown): { ackUnknown?: true } {
  return amendFailureOutcome(e) ? { ackUnknown: true } : {};
}
