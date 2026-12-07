import { schema } from '@hoko/db';
import type {
  ExchangeId,
  PerpTpslAmendment,
  PerpTpslAmendmentsResult,
} from '@hoko/schemas';
import { and, desc, eq, gte, isNull, lt, ne, or, type SQL } from 'drizzle-orm';
import { pickAccountRow } from './account-pick';
import { db } from './db';

const { perpTpslAmendments, exchangeAccounts, orders, perpPlanOrderRequests } =
  schema;

type Row = typeof perpTpslAmendments.$inferSelect;

const DEFAULT_LIMIT = 50;

function toView(r: Row): PerpTpslAmendment {
  return {
    id: r.id,
    exchange: r.exchange,
    simulated: r.simulated,
    symbol: r.symbol,
    ...(r.positionSide ? { positionSide: r.positionSide } : {}),
    target: r.target,
    exchangeOrderId: r.exchangeOrderId,
    ...(r.localOrderId ? { localOrderId: r.localOrderId } : {}),
    leg: r.leg,
    before: r.before ?? null,
    after: r.after ?? null,
    outcome: r.outcome,
    createdTs: r.createdAt.getTime(),
  };
}

export async function boundAccountId(
  userId: string,
  exchange: ExchangeId,
  accountId: string | undefined,
): Promise<{ accountId: string } | { error: string }> {
  const rows = await db.query.exchangeAccounts.findMany({
    columns: { id: true },
    where: and(
      eq(exchangeAccounts.userId, userId),
      eq(exchangeAccounts.exchange, exchange),
      ne(exchangeAccounts.status, 'unbound'),
      ...(accountId ? [eq(exchangeAccounts.id, accountId)] : []),
    ),
    limit: 2,
  });
  const row = pickAccountRow(rows, accountId);
  if (row === 'account_required') return { error: row };
  return row ? { accountId: row.id } : { error: 'no_exchange_account' };
}

function atOrBefore(ms: number): SQL {
  return lt(perpTpslAmendments.createdAt, new Date(ms + 1));
}

function scope(userId: string, accountId: string): SQL {
  return and(
    eq(perpTpslAmendments.exchangeAccountId, accountId),
    eq(perpTpslAmendments.userId, userId),
  ) as SQL;
}

export async function listPerpTpslAmendments(
  userId: string,
  q: {
    exchange: ExchangeId;
    accountId?: string | undefined;
    symbol?: string;
    leg?: PerpTpslAmendment['leg'];
    sinceTs?: number;
    untilTs?: number;
    limit?: number;
  },
): Promise<PerpTpslAmendmentsResult> {
  const bound = await boundAccountId(userId, q.exchange, q.accountId);
  if ('error' in bound) return { amendments: [], error: bound.error };
  const { accountId } = bound;
  const rows = await db
    .select()
    .from(perpTpslAmendments)
    .where(
      and(
        scope(userId, accountId),
        ...(q.symbol ? [eq(perpTpslAmendments.symbol, q.symbol)] : []),
        ...(q.leg ? [eq(perpTpslAmendments.leg, q.leg)] : []),
        ...(q.sinceTs !== undefined
          ? [gte(perpTpslAmendments.createdAt, new Date(q.sinceTs))]
          : []),
        ...(q.untilTs !== undefined ? [atOrBefore(q.untilTs)] : []),
      ),
    )
    .orderBy(desc(perpTpslAmendments.createdAt), desc(perpTpslAmendments.id))
    .limit(q.limit ?? DEFAULT_LIMIT);
  return { amendments: rows.map(toView) };
}

async function latestPerLeg(
  userId: string,
  accountId: string,
  symbol: string,
  atTs: number,
  opts: {
    leg?: PerpTpslAmendment['leg'];
    positionSide?: 'long' | 'short';
    attachedParentId?: string;
    planOrderId?: string;
  } = {},
): Promise<PerpTpslAmendment[]> {
  const legs: PerpTpslAmendment['leg'][] = opts.leg
    ? [opts.leg]
    : ['takeProfit', 'stopLoss'];
  const out: PerpTpslAmendment[] = [];
  for (const leg of legs) {
    const [row] = await db
      .select()
      .from(perpTpslAmendments)
      .where(
        and(
          scope(userId, accountId),
          eq(perpTpslAmendments.symbol, symbol),
          eq(perpTpslAmendments.leg, leg),
          atOrBefore(atTs),
          or(
            and(
              eq(perpTpslAmendments.target, 'position_leg'),
              ...(opts.positionSide
                ? [
                    or(
                      isNull(perpTpslAmendments.positionSide),
                      eq(perpTpslAmendments.positionSide, opts.positionSide),
                    ),
                  ]
                : []),
            ),
            ...(opts.attachedParentId
              ? [
                  and(
                    eq(perpTpslAmendments.target, 'order_attached'),
                    eq(perpTpslAmendments.localOrderId, opts.attachedParentId),
                  ),
                ]
              : []),
            ...(opts.planOrderId
              ? [
                  and(
                    eq(perpTpslAmendments.target, 'plan_attached'),
                    eq(perpTpslAmendments.exchangeOrderId, opts.planOrderId),
                  ),
                ]
              : []),
          ),
        ),
      )
      .orderBy(desc(perpTpslAmendments.createdAt), desc(perpTpslAmendments.id))
      .limit(1);
    if (row) out.push(toView(row));
  }
  return out;
}

export async function latestPerpTpslAmendments(
  userId: string,
  q: {
    exchange: ExchangeId;
    accountId?: string | undefined;
    symbol: string;
    atTs: number;
    leg?: PerpTpslAmendment['leg'];
  },
): Promise<PerpTpslAmendmentsResult> {
  const bound = await boundAccountId(userId, q.exchange, q.accountId);
  if ('error' in bound) return { amendments: [], error: bound.error };
  const { accountId } = bound;
  return {
    amendments: await latestPerLeg(userId, accountId, q.symbol, q.atTs, {
      ...(q.leg ? { leg: q.leg } : {}),
    }),
    atTs: q.atTs,
  };
}

export async function perpTpslAmendmentsAtOrder(
  userId: string,
  localOrderId: string,
): Promise<PerpTpslAmendmentsResult | undefined> {
  const [row] = await db
    .select({
      exchangeAccountId: orders.exchangeAccountId,
      symbol: orders.symbol,
      marketType: orders.marketType,
      origin: orders.origin,
      side: orders.side,
      reduceOnly: orders.reduceOnly,
      exchangeCreatedAt: orders.exchangeCreatedAt,
      parentOrderId: orders.parentOrderId,
      planRequestId: orders.planRequestId,
    })
    .from(orders)
    .innerJoin(
      exchangeAccounts,
      eq(exchangeAccounts.id, orders.exchangeAccountId),
    )
    .where(
      and(
        eq(orders.id, localOrderId),
        eq(orders.userId, userId),
        eq(exchangeAccounts.userId, userId),
      ),
    )
    .limit(1);
  if (!row) return undefined;
  if (row.marketType !== 'perp' || row.origin !== 'exchange') {
    return { amendments: [], error: 'not_exchange_child_order' };
  }
  if (!row.exchangeCreatedAt) {
    return { amendments: [], error: 'trigger_time_unknown' };
  }
  const atTs = row.exchangeCreatedAt.getTime();
  const positionSide = row.reduceOnly
    ? row.side === 'sell'
      ? 'long'
      : 'short'
    : undefined;
  const planOrderId = row.planRequestId
    ? (
        await db.query.perpPlanOrderRequests.findFirst({
          where: eq(perpPlanOrderRequests.id, row.planRequestId),
          columns: { planOrderId: true },
        })
      )?.planOrderId
    : undefined;
  return {
    amendments: await latestPerLeg(
      userId,
      row.exchangeAccountId,
      row.symbol,
      atTs,
      {
        ...(positionSide ? { positionSide } : {}),
        ...(row.parentOrderId ? { attachedParentId: row.parentOrderId } : {}),
        ...(planOrderId ? { planOrderId } : {}),
      },
    ),
    atTs,
  };
}
