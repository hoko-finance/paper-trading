import { schema } from '@hoko/db';
import type {
  PositionHistoryRecord,
  PrivateTradingClient,
} from '@hoko/exchange-adapters';
import { eq, sql } from 'drizzle-orm';
import { db } from './db';

const { exchangePositionHistory } = schema;

const RECENT_LOOKBACK_MS = 7 * 86_400_000;
const FULL_LOOKBACK_MS = 90 * 86_400_000;
const SUCCESS_OVERLAP_MS = 60 * 60_000;

export const POSITION_HISTORY_SYNC_MIN_INTERVAL_MS = 15 * 60_000;

const FULL_READ_TIMEOUT_MS = 90_000;
const RECENT_READ_TIMEOUT_MS = 20_000;

const BATCH = 500;

const lastAttemptAt = new Map<string, number>();
const lastSuccessAt = new Map<string, number>();
const syncGeneration = new Map<string, number>();

export function positionHistorySyncGeneration(accountId: string): number {
  return syncGeneration.get(accountId) ?? 0;
}

export function resetPositionHistorySync(accountId: string): void {
  lastAttemptAt.delete(accountId);
  lastSuccessAt.delete(accountId);
  syncGeneration.set(accountId, positionHistorySyncGeneration(accountId) + 1);
}

export function positionHistorySyncSince(
  attemptedAt: number | undefined,
  succeededAt: number | undefined,
  now: number,
): number | undefined {
  if (
    attemptedAt !== undefined &&
    now - attemptedAt < POSITION_HISTORY_SYNC_MIN_INTERVAL_MS
  ) {
    return undefined;
  }
  if (succeededAt === undefined) return now - FULL_LOOKBACK_MS;
  return Math.min(now - RECENT_LOOKBACK_MS, succeededAt - SUCCESS_OVERLAP_MS);
}

type AccountRow = typeof schema.exchangeAccounts.$inferSelect;

export function positionHistoryRow(
  account: Pick<AccountRow, 'id' | 'userId' | 'exchange' | 'simulated'>,
  r: PositionHistoryRecord,
): typeof exchangePositionHistory.$inferInsert | null {
  const num = (v: string | undefined) =>
    v !== undefined && v !== '' && Number.isFinite(Number(v));
  if (
    !r.recordKey ||
    !Number.isFinite(r.openedAt) ||
    !Number.isFinite(r.updatedAt) ||
    !num(r.pnl) ||
    !num(r.fee) ||
    !num(r.funding)
  ) {
    return null;
  }
  return {
    userId: account.userId,
    exchangeAccountId: account.id,
    exchange: account.exchange,
    simulated: account.simulated,
    symbol: r.ref.symbol,
    recordKey: r.recordKey,
    side: r.side,
    marginMode: r.marginMode,
    closed: r.closed,
    openedAt: new Date(r.openedAt),
    exchangeUpdatedAt: new Date(r.updatedAt),
    openQuantity: num(r.openQuantity) ? r.openQuantity : null,
    closedQuantity: num(r.closedQuantity) ? r.closedQuantity : null,
    openAvgPrice: num(r.openAvgPrice) ? r.openAvgPrice : null,
    closeAvgPrice: num(r.closeAvgPrice) ? r.closeAvgPrice : null,
    pnl: r.pnl,
    fee: r.fee,
    funding: r.funding,
    liquidationPenalty: num(r.liquidationPenalty) ? r.liquidationPenalty : null,
    netPnl: num(r.netPnl) ? r.netPnl : null,
    currency: r.currency,
  };
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export async function upsertPositionHistory(
  rows: (typeof exchangePositionHistory.$inferInsert)[],
  conn: Tx | typeof db = db,
): Promise<void> {
  const t = exchangePositionHistory;
  const excluded = (col: string) => sql.raw(`excluded.${col}`);
  for (let i = 0; i < rows.length; i += BATCH) {
    await conn
      .insert(t)
      .values(rows.slice(i, i + BATCH))
      .onConflictDoUpdate({
        target: [t.exchangeAccountId, t.recordKey],
        set: {
          closed: excluded('closed'),
          exchangeUpdatedAt: excluded('exchange_updated_at'),
          openQuantity: excluded('open_quantity'),
          closedQuantity: excluded('closed_quantity'),
          openAvgPrice: excluded('open_avg_price'),
          closeAvgPrice: excluded('close_avg_price'),
          pnl: excluded('pnl'),
          fee: excluded('fee'),
          funding: excluded('funding'),
          liquidationPenalty: excluded('liquidation_penalty'),
          netPnl: excluded('net_pnl'),
          currency: excluded('currency'),
          updatedAt: sql`now()`,
        },
        setWhere: sql`excluded.exchange_updated_at >= ${t.exchangeUpdatedAt}`,
      });
  }
}

export async function storePositionHistoryIfUnchanged(
  account: Pick<AccountRow, 'id' | 'simulated' | 'credentialsCiphertext'>,
  rows: (typeof exchangePositionHistory.$inferInsert)[],
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [now] = await tx
      .select({
        simulated: schema.exchangeAccounts.simulated,
        credentialsCiphertext: schema.exchangeAccounts.credentialsCiphertext,
      })
      .from(schema.exchangeAccounts)
      .where(eq(schema.exchangeAccounts.id, account.id))
      .for('share');
    if (
      !now ||
      now.simulated !== account.simulated ||
      now.credentialsCiphertext !== account.credentialsCiphertext
    ) {
      return false;
    }
    if (rows.length > 0) await upsertPositionHistory(rows, tx);
    return true;
  });
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export async function withAbortTimeout<T>(
  run: (signal: AbortSignal) => Promise<T>,
  ms: number,
): Promise<T> {
  const ctl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`timeout after ${ms}ms`));
      ctl.abort();
    }, ms);
  });
  try {
    return await Promise.race([run(ctl.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export async function syncExchangePositionHistory(
  account: AccountRow,
  client: PrivateTradingClient,
): Promise<void> {
  if (!client.getPositionHistory) return;
  const now = Date.now();
  const succeededAt = lastSuccessAt.get(account.id);
  const since = positionHistorySyncSince(
    lastAttemptAt.get(account.id),
    succeededAt,
    now,
  );
  if (since === undefined) return;
  lastAttemptAt.set(account.id, now);
  const generation = positionHistorySyncGeneration(account.id);
  try {
    const read = client.getPositionHistory.bind(client);
    const records = await withAbortTimeout(
      (signal) => read({ since, signal }),
      succeededAt === undefined ? FULL_READ_TIMEOUT_MS : RECENT_READ_TIMEOUT_MS,
    );
    const rows = records.flatMap((r) => {
      const row = positionHistoryRow(account, r);
      if (!row) {
        console.warn(
          `[position-history] malformed record skipped account=${account.id} symbol=${r.ref.symbol}`,
        );
        return [];
      }
      return [row];
    });
    if (!(await storePositionHistoryIfUnchanged(account, rows))) {
      console.warn(
        `[position-history] account rebound during pull, batch dropped account=${account.id}`,
      );
      return;
    }
    if (positionHistorySyncGeneration(account.id) !== generation) {
      console.warn(
        `[position-history] account reset during pull, success not recorded account=${account.id}`,
      );
      return;
    }
    lastSuccessAt.set(account.id, now);
  } catch (e) {
    console.warn(
      `[position-history] sync failed account=${account.id}: ${errMsg(e)}`,
    );
  }
}
