import { schema } from '@hoko/db';
import type {
  ExchangeId,
  PerpReplayLot,
  PerpReplayLotsResult,
} from '@hoko/schemas';
import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  lte,
  min,
  or,
} from 'drizzle-orm';
import { db } from './db';
import { isPerpTradeExchange } from './perp-order';
import { boundAccountId } from './perp-tpsl-amendments-query';

const { positionLots, positionLotCloses, fills, exchangeAccounts } = schema;

export const REPLAY_LOTS_MAX = 2000;

export async function listPerpReplayLots(
  userId: string,
  q: {
    exchange: ExchangeId;
    accountId?: string | undefined;
    symbol: string;
    sinceTs: number;
    untilTs?: number | undefined;
  },
): Promise<PerpReplayLotsResult> {
  if (!isPerpTradeExchange(q.exchange)) {
    return { lots: [], error: 'exchange_not_supported' };
  }
  const bound = await boundAccountId(userId, q.exchange, q.accountId);
  if ('error' in bound) return { lots: [], error: bound.error };
  const accountId = bound.accountId;
  const since = new Date(q.sinceTs);
  const until = new Date(q.untilTs ?? Date.now());

  const lots = await db
    .select({
      id: positionLots.id,
      side: positionLots.side,
      marginMode: positionLots.marginMode,
      source: positionLots.source,
      openQty: positionLots.openQty,
      entryPrice: positionLots.entryPrice,
      openedAt: positionLots.openedAt,
    })
    .from(positionLots)
    .where(
      and(
        eq(positionLots.exchangeAccountId, accountId),
        eq(positionLots.userId, userId),
        eq(positionLots.marketType, 'perp'),
        eq(positionLots.symbol, q.symbol),
        lte(positionLots.openedAt, until),
        or(isNull(positionLots.closedAt), gte(positionLots.closedAt, since)),
      ),
    )
    .orderBy(desc(positionLots.openedAt), desc(positionLots.id))
    .limit(REPLAY_LOTS_MAX + 1);
  const truncated = lots.length > REPLAY_LOTS_MAX;
  const kept = truncated ? lots.slice(0, REPLAY_LOTS_MAX) : lots;

  const closes = kept.length
    ? await db
        .select({
          lotId: positionLotCloses.lotId,
          qty: positionLotCloses.qty,
          closedAt: positionLotCloses.closedAt,
        })
        .from(positionLotCloses)
        .where(
          and(
            inArray(
              positionLotCloses.lotId,
              kept.map((l) => l.id),
            ),
            eq(positionLotCloses.userId, userId),
          ),
        )
        .orderBy(asc(positionLotCloses.closedAt))
    : [];
  const closesOf = new Map<string, PerpReplayLot['closes']>();
  for (const c of closes) {
    let list = closesOf.get(c.lotId);
    if (!list) {
      list = [];
      closesOf.set(c.lotId, list);
    }
    list.push({ qty: c.qty, closedTs: c.closedAt.getTime() });
  }

  const ledgerStartTs = await ledgerStart(accountId);
  return {
    lots: kept.reverse().map((l) => ({
      id: l.id,
      side: l.side,
      marginMode: l.marginMode,
      source: l.source,
      openQty: l.openQty,
      entryPrice: l.entryPrice,
      openedTs: l.openedAt.getTime(),
      closes: closesOf.get(l.id) ?? [],
    })),
    ...(ledgerStartTs !== undefined ? { ledgerStartTs } : {}),
    ...(truncated ? { truncated: true } : {}),
  };
}

async function ledgerStart(accountId: string): Promise<number | undefined> {
  const [[acc], [f], [l]] = await Promise.all([
    db
      .select({ cursor: exchangeAccounts.lotsCursorTs })
      .from(exchangeAccounts)
      .where(eq(exchangeAccounts.id, accountId)),
    db
      .select({ ts: min(fills.ts) })
      .from(fills)
      .where(eq(fills.exchangeAccountId, accountId)),
    db
      .select({ ts: min(positionLots.openedAt) })
      .from(positionLots)
      .where(eq(positionLots.exchangeAccountId, accountId)),
  ]);
  if (!acc?.cursor && !l?.ts) return undefined;
  const ts = [f?.ts, l?.ts]
    .filter((d) => d != null)
    .map((d) => new Date(d as Date | string).getTime())
    .filter(Number.isFinite);
  return ts.length ? Math.min(...ts) : undefined;
}
