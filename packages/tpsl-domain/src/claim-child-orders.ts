import type { Db } from '@hoko/db';
import { schema } from '@hoko/db';
import type { ExchangeId, Order } from '@hoko/schemas';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';

const { conditionalOrders, orders, perpPlanOrderRequests } = schema;

export interface ClaimAccountRef {
  id: string;
  userId: string;
  exchange: ExchangeId;
  simulated: boolean;
}

export interface ClaimParentRef {
  id: string;
  simulated: boolean;
  templateId: string | null;
  templateVersion: number | null;
  marginMode: 'cross' | 'isolated' | null;
}

export interface ClaimCandidate {
  order: Order;
  parent?: ClaimParentRef | null;
  planRequestId?: string | null;
  claimedFrom?: 'orderHistory' | 'planTriggerProbe';
}

export interface ClaimChildOutcome {
  claimed: number;
  claimedRows: { id: string; exchangeOrderId: string | null }[];
  ledgerAdvanced: number;
  legsBound: number;
}

const EMPTY: ClaimChildOutcome = {
  claimed: 0,
  claimedRows: [],
  ledgerAdvanced: 0,
  legsBound: 0,
};

export function exchangeChildClientOrderId(
  accountId: string,
  exchangeOrderId: string,
): string {
  return `x:${accountId.slice(0, 8)}:${exchangeOrderId}`;
}

export function claimedChildOrderRow(
  account: ClaimAccountRef,
  candidate: ClaimCandidate,
): typeof orders.$inferInsert {
  const { order: o, parent, planRequestId } = candidate;
  return {
    userId: account.userId,
    exchangeAccountId: account.id,
    exchange: account.exchange,
    simulated: parent?.simulated ?? account.simulated,
    marketType: o.ref.marketType,
    symbol: o.ref.symbol,
    exchangeOrderId: o.orderId,
    clientOrderId: exchangeChildClientOrderId(account.id, o.orderId),
    side: o.side,
    type: o.type,
    price: o.price ?? null,
    quantity: o.quantity,
    filledQuantity: o.filledQuantity,
    avgFillPrice: o.avgFillPrice ?? null,
    status: o.status,
    reduceOnly: o.reduceOnly,
    origin: 'exchange' as const,
    execKind: o.kind ?? null,
    parentOrderId: parent?.id ?? null,
    planRequestId: planRequestId ?? null,
    templateId: parent?.templateId ?? null,
    templateVersion: parent?.templateVersion ?? null,
    marginMode: parent?.marginMode ?? o.marginMode ?? null,
    exchangeCreatedAt: o.createdTs ? new Date(o.createdTs) : null,
    raw: {
      claimedFrom: candidate.claimedFrom ?? 'orderHistory',
      algoClOrdId: o.algoClientOrderId,
    },
  };
}

export async function claimChildOrders(
  db: Db,
  account: ClaimAccountRef,
  candidates: ClaimCandidate[],
): Promise<ClaimChildOutcome> {
  if (candidates.length === 0) return EMPTY;

  const rows = candidates.map((c) => claimedChildOrderRow(account, c));
  const inserted = await db
    .insert(orders)
    .values(rows)
    .onConflictDoNothing()
    .returning({ id: orders.id, exchangeOrderId: orders.exchangeOrderId });

  const planIds = [
    ...new Set(
      candidates
        .map((c) => c.planRequestId)
        .filter((v): v is string => typeof v === 'string'),
    ),
  ];
  if (planIds.length === 0) {
    return {
      claimed: inserted.length,
      claimedRows: inserted,
      ledgerAdvanced: 0,
      legsBound: 0,
    };
  }

  const advanced = await db
    .update(perpPlanOrderRequests)
    .set({ status: 'triggered' })
    .where(
      and(
        inArray(perpPlanOrderRequests.id, planIds),
        inArray(perpPlanOrderRequests.status, ['placed', 'ack_unknown']),
      ),
    )
    .returning({ id: perpPlanOrderRequests.id });

  const legsBound = await bindPlanLegsToChildOrder(db, planIds);
  return {
    claimed: inserted.length,
    claimedRows: inserted,
    ledgerAdvanced: advanced.length,
    legsBound,
  };
}

export async function claimChildOrder(
  db: Db,
  account: ClaimAccountRef,
  candidate: ClaimCandidate,
): Promise<ClaimChildOutcome> {
  return claimChildOrders(db, account, [candidate]);
}

async function bindPlanLegsToChildOrder(
  db: Db,
  planRequestIds: string[],
): Promise<number> {
  if (planRequestIds.length === 0) return 0;
  const bound = await db
    .update(conditionalOrders)
    .set({
      sourceOrderId: sql`${orders.id}`,
      revision: sql`${conditionalOrders.revision} + 1`,
      updatedAt: new Date(),
    })
    .from(orders)
    .where(
      and(
        inArray(conditionalOrders.planRequestId, planRequestIds),
        isNull(conditionalOrders.sourceOrderId),
        eq(orders.planRequestId, conditionalOrders.planRequestId),
      ),
    )
    .returning({ id: conditionalOrders.id });
  return bound.length;
}
