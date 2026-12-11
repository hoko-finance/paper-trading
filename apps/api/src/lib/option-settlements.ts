import { schema } from '@hoko/db';
import type { PrivateTradingClient } from '@hoko/exchange-adapters';
import type { ExchangeId } from '@hoko/schemas';
import { and, desc, eq, lt, or, type SQL } from 'drizzle-orm';
import { db } from './db';
import {
  decodeCursor,
  encodeCursor,
  pageSize,
  type TimeRange,
  timeRange,
} from './keyset';
import { withTimeout } from './option-order';

const { optionSettlements } = schema;

const SETTLEMENT_LOOKBACK_MS = 7 * 86_400_000;

export const SETTLEMENT_SYNC_MIN_INTERVAL_MS = 60 * 60_000;

const READ_TIMEOUT_MS = 8_000;

export function shouldSyncOptionSettlements(
  attemptedAt: number | undefined,
  now: number,
): boolean {
  return (
    attemptedAt === undefined ||
    now - attemptedAt >= SETTLEMENT_SYNC_MIN_INTERVAL_MS
  );
}

const lastAttemptAt = new Map<string, number>();

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

type AccountRow = typeof schema.exchangeAccounts.$inferSelect;

export async function syncOptionSettlements(
  account: AccountRow,
  client: PrivateTradingClient,
): Promise<void> {
  if (!client.getOptionSettlements) return;
  const now = Date.now();
  if (!shouldSyncOptionSettlements(lastAttemptAt.get(account.id), now)) return;
  lastAttemptAt.set(account.id, now);
  try {
    const records = await withTimeout(
      client.getOptionSettlements({ since: now - SETTLEMENT_LOOKBACK_MS }),
      READ_TIMEOUT_MS,
    );
    if (records.length === 0) return;
    const rows = records.flatMap((r) => {
      if (!r.exchangeRecordId || !r.pnl || !Number.isFinite(r.ts)) {
        console.warn(
          `[option-settlements] malformed record skipped account=${account.id} symbol=${r.symbol}`,
        );
        return [];
      }
      return [
        {
          userId: account.userId,
          exchangeAccountId: account.id,
          exchange: account.exchange,
          simulated: account.simulated,
          symbol: r.symbol,
          side: r.side ?? null,
          quantity: r.quantity ?? null,
          settlementPrice: r.settlementPrice ?? null,
          indexPrice: r.indexPrice ?? null,
          pnl: r.pnl,
          pnlCurrency: r.pnlCurrency,
          exchangeRecordId: r.exchangeRecordId,
          settledAt: new Date(r.ts),
          raw: r.raw ?? null,
        },
      ];
    });
    if (rows.length === 0) return;
    await db.insert(optionSettlements).values(rows).onConflictDoNothing();
  } catch (e) {
    console.warn(
      `[option-settlements] sync failed account=${account.id}: ${errMsg(e)}`,
    );
  }
}

export interface OptionSettlementView {
  exchange: ExchangeId;
  accountId: string;
  symbol: string;
  side?: 'long' | 'short';
  quantity?: string;
  settlementPrice?: string;
  pnl: string;
  pnlCurrency: string;
  simulated: boolean;
  settledTs: number;
}

export interface OptionSettlementListResult {
  settlements: OptionSettlementView[];
  nextCursor?: string;
}

function settledKeysetAfter(cursor: { ts: Date; id: string }): SQL {
  return or(
    lt(optionSettlements.settledAt, cursor.ts),
    and(
      eq(optionSettlements.settledAt, cursor.ts),
      lt(optionSettlements.id, cursor.id),
    ),
  ) as SQL;
}

export async function listLocalOptionSettlements(
  userId: string,
  opts: {
    limit?: number;
    cursor?: string;
    exchange?: ExchangeId;
  } & TimeRange = {},
): Promise<OptionSettlementListResult> {
  const limit = pageSize(opts.limit);
  const cursor = decodeCursor(opts.cursor);
  const rows = await db
    .select()
    .from(optionSettlements)
    .where(
      and(
        eq(optionSettlements.userId, userId),
        ...(opts.exchange
          ? [eq(optionSettlements.exchange, opts.exchange)]
          : []),
        ...timeRange(optionSettlements.settledAt, opts),
        ...(cursor?.ts
          ? [settledKeysetAfter({ ts: cursor.ts, id: cursor.id })]
          : []),
      ),
    )
    .orderBy(desc(optionSettlements.settledAt), desc(optionSettlements.id))
    .limit(limit + 1);

  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    settlements: page.map((r) => ({
      exchange: r.exchange as ExchangeId,
      accountId: r.exchangeAccountId,
      symbol: r.symbol,
      ...(r.side ? { side: r.side } : {}),
      ...(r.quantity ? { quantity: r.quantity } : {}),
      ...(r.settlementPrice ? { settlementPrice: r.settlementPrice } : {}),
      pnl: r.pnl,
      pnlCurrency: r.pnlCurrency,
      simulated: r.simulated,
      settledTs: r.settledAt.getTime(),
    })),
    ...(rows.length > limit && last
      ? { nextCursor: encodeCursor(last.settledAt, last.id) }
      : {}),
  };
}
