import { schema } from '@hoko/db';
import type { PrivateTradingClient } from '@hoko/exchange-adapters';
import { ExchangeUnavailableError } from '@hoko/exchange-adapters';
import type { ExchangeId } from '@hoko/schemas';
import { and, desc, eq } from 'drizzle-orm';
import { db } from './db';
import {
  decodeCursor,
  encodeCursor,
  keysetAfter,
  pageSize,
  type TimeRange,
  timeRange,
} from './keyset';
import { withTimeout } from './option-order';

const { fundingPayments } = schema;

const FUNDING_LOOKBACK_MS = 7 * 86_400_000;

export const FUNDING_SYNC_MIN_INTERVAL_MS = 60 * 60_000;

const READ_TIMEOUT_MS = 8_000;

export function shouldSyncFundingPayments(
  attemptedAt: number | undefined,
  now: number,
): boolean {
  return (
    attemptedAt === undefined ||
    now - attemptedAt >= FUNDING_SYNC_MIN_INTERVAL_MS
  );
}

const lastAttemptAt = new Map<string, number>();

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

type AccountRow = typeof schema.exchangeAccounts.$inferSelect;

export const FUNDING_BOOKING_LAG_MS = 5 * 60_000;

export function nextFundingCoverage(
  old: { from: number | null; to: number | null },
  since: number,
  readAt: number,
): { from: number; to: number } {
  const to = readAt - FUNDING_BOOKING_LAG_MS;
  const contiguous = old.to !== null && old.from !== null && old.to >= since;
  return { from: contiguous ? (old.from as number) : since, to };
}

export function isIncompleteRead(e: unknown): boolean {
  if (!(e instanceof ExchangeUnavailableError)) return false;
  const code = e.raw?.code ?? '';
  return code.endsWith('_truncated') || code === 'funding_unmappable';
}

export async function syncFundingPayments(
  account: AccountRow,
  client: PrivateTradingClient,
): Promise<void> {
  if (!client.getFundingHistory) return;
  const now = Date.now();
  if (!shouldSyncFundingPayments(lastAttemptAt.get(account.id), now)) return;
  lastAttemptAt.set(account.id, now);
  const since = now - FUNDING_LOOKBACK_MS;
  try {
    let incomplete: string | undefined;
    let records: Awaited<ReturnType<typeof client.getFundingHistory>>;
    try {
      records = await withTimeout(
        client.getFundingHistory({ since, type: 'perp', strict: true }),
        READ_TIMEOUT_MS,
      );
    } catch (e) {
      if (!isIncompleteRead(e)) throw e;
      incomplete = errMsg(e);
      records = await withTimeout(
        client.getFundingHistory({ since, type: 'perp' }),
        READ_TIMEOUT_MS,
      );
    }
    const { skipped } = await storeFundingRows(account, records);
    if (skipped > 0) {
      incomplete = `${skipped} malformed row(s) skipped`;
    }
    if (incomplete === undefined) {
      await extendFundingCoverage(account, since, now);
    } else {
      console.warn(
        `[funding] read not whole, coverage not extended account=${account.id}: ${incomplete}`,
      );
    }
  } catch (e) {
    console.warn(`[funding] sync failed account=${account.id}: ${errMsg(e)}`);
  }
}

async function extendFundingCoverage(
  account: AccountRow,
  since: number,
  readAt: number,
): Promise<void> {
  const a = schema.exchangeAccounts;
  await db.transaction(async (tx) => {
    const [row] = await tx
      .select({
        from: a.fundingCoveredFrom,
        to: a.fundingCoveredTo,
        cipher: a.credentialsCiphertext,
        simulated: a.simulated,
      })
      .from(a)
      .where(eq(a.id, account.id))
      .for('update');
    if (
      !row ||
      row.cipher !== account.credentialsCiphertext ||
      row.simulated !== account.simulated
    ) {
      return;
    }
    const next = nextFundingCoverage(
      { from: row.from?.getTime() ?? null, to: row.to?.getTime() ?? null },
      since,
      readAt,
    );
    await tx
      .update(a)
      .set({
        fundingCoveredFrom: new Date(next.from),
        fundingCoveredTo: new Date(next.to),
      })
      .where(eq(a.id, account.id));
  });
}

type FundingRecords = Awaited<
  ReturnType<NonNullable<PrivateTradingClient['getFundingHistory']>>
>;

export function fundingRows(
  account: Pick<AccountRow, 'id' | 'userId' | 'exchange' | 'simulated'>,
  records: FundingRecords,
): { rows: (typeof fundingPayments.$inferInsert)[]; skipped: number } {
  let skipped = 0;
  const rows = records.flatMap((r) => {
    if (
      !r.recordId ||
      !r.amount ||
      !Number.isFinite(Number(r.amount)) ||
      !Number.isFinite(r.ts)
    ) {
      console.warn(
        `[funding] malformed record skipped account=${account.id} symbol=${r.ref.symbol}`,
      );
      skipped += 1;
      return [];
    }
    return [
      {
        userId: account.userId,
        exchangeAccountId: account.id,
        exchange: account.exchange,
        simulated: account.simulated,
        symbol: r.ref.symbol,
        amount: r.amount,
        currency: r.currency,
        exchangeRecordId: r.recordId,
        settledAt: new Date(r.ts),
      },
    ];
  });
  return { rows, skipped };
}

async function storeFundingRows(
  account: AccountRow,
  records: FundingRecords,
): Promise<{ skipped: number }> {
  const { rows, skipped } = fundingRows(account, records);
  if (rows.length > 0) {
    await db.insert(fundingPayments).values(rows).onConflictDoNothing();
  }
  return { skipped };
}

export interface FundingPaymentView {
  id: string;
  accountId: string;
  exchange: ExchangeId;
  symbol: string;
  amount: string;
  currency: string;
  simulated: boolean;
  settledTs: number;
}

export async function listFundingPayments(
  userId: string,
  opts: {
    limit?: number;
    cursor?: string;
    exchange?: ExchangeId;
    symbol?: string;
  } & TimeRange = {},
): Promise<{ payments: FundingPaymentView[]; nextCursor?: string }> {
  const limit = pageSize(opts.limit);
  const cursor = decodeCursor(opts.cursor);
  const rows = await db
    .select()
    .from(fundingPayments)
    .where(
      and(
        eq(fundingPayments.userId, userId),
        ...(opts.exchange ? [eq(fundingPayments.exchange, opts.exchange)] : []),
        ...(opts.symbol ? [eq(fundingPayments.symbol, opts.symbol)] : []),
        ...timeRange(fundingPayments.settledAt, opts),
        ...(cursor
          ? [keysetAfter(fundingPayments.settledAt, fundingPayments.id, cursor)]
          : []),
      ),
    )
    .orderBy(desc(fundingPayments.settledAt), desc(fundingPayments.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    payments: page.map((r) => ({
      id: r.id,
      accountId: r.exchangeAccountId,
      exchange: r.exchange,
      symbol: r.symbol,
      amount: r.amount,
      currency: r.currency,
      simulated: r.simulated,
      settledTs: r.settledAt.getTime(),
    })),
    ...(rows.length > limit && last
      ? { nextCursor: encodeCursor(last.settledAt, last.id) }
      : {}),
  };
}
