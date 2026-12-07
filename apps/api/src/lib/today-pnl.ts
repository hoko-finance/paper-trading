import { schema } from '@hoko/db';
import type { AccountTransfer } from '@hoko/exchange-adapters';
import type { Balance, TodayPnlView } from '@hoko/schemas';
import { and, eq, sql } from 'drizzle-orm';
import { db } from './db';
import { utcDay } from './utc-day';

export type TransfersOutcome =
  | { status: 'ok'; netUsd: number }
  | { status: 'unknown'; reason: 'unsupported' | 'failed' | 'unpriced' };

const PAR_USD = new Set(['USDT', 'USDC']);

export function transfersNetUsd(
  transfers: readonly AccountTransfer[],
  balances: readonly Balance[],
): TransfersOutcome {
  const rates = new Map<string, number | null>();
  for (const b of balances) {
    const total = Number(b.total);
    const usd = b.usdValue === undefined ? Number.NaN : Number(b.usdValue);
    const ccy = b.currency.toUpperCase();
    if (Number.isFinite(total) && total !== 0 && Number.isFinite(usd)) {
      rates.set(ccy, usd / total);
    } else if (b.usdValue === undefined && Number(b.total) !== 0) {
      rates.set(ccy, null);
    }
  }
  let net = 0;
  for (const t of transfers) {
    if (t.usdValue !== undefined) {
      const usd = Number(t.usdValue);
      if (!Number.isFinite(usd)) return { status: 'unknown', reason: 'failed' };
      net += usd;
      continue;
    }
    const amount = Number(t.amount);
    if (!Number.isFinite(amount))
      return { status: 'unknown', reason: 'failed' };
    const ccy = t.currency.toUpperCase();
    const rate = rates.has(ccy)
      ? rates.get(ccy)
      : PAR_USD.has(ccy)
        ? 1
        : undefined;
    if (rate === null) continue;
    if (rate === undefined) return { status: 'unknown', reason: 'unpriced' };
    net += amount * rate;
  }
  return { status: 'ok', netUsd: net };
}

export interface TodayBaseline {
  equityUsd: number;
  capturedAt: number;
  accounts?: { accountId: string; equityUsd: number; currencies: string[] }[];
}

export async function loadTodayBaseline(
  userId: string,
): Promise<TodayBaseline | undefined> {
  const s = schema.equitySnapshots;
  const [row] = await db
    .select({
      equityUsd: s.equityUsd,
      capturedAt: s.capturedAt,
      accounts: s.accounts,
    })
    .from(s)
    .where(
      and(
        eq(s.userId, userId),
        eq(s.day, utcDay()),
        sql`${s.incompleteAccounts}::numeric = 0`,
      ),
    )
    .limit(1);
  const equityUsd = Number(row?.equityUsd);
  if (!row || !Number.isFinite(equityUsd)) return undefined;
  return {
    equityUsd,
    capturedAt: row.capturedAt.getTime(),
    ...(row.accounts
      ? {
          accounts: row.accounts.map((a) => ({
            accountId: a.accountId,
            equityUsd: Number(a.equityUsd),
            currencies: a.currencies,
          })),
        }
      : {}),
  };
}

export interface LiveAccount {
  accountId: string;
  simulated: boolean;
  equityUsd?: number;
  transfers?: TransfersOutcome;
}

export function computeTodayPnl(
  baseline: TodayBaseline | undefined,
  live: readonly LiveAccount[],
): TodayPnlView {
  if (!baseline) return { status: 'no_baseline' };
  const real = live.filter((a) => !a.simulated);

  let pnl = 0;
  let net = 0;
  let included = 0;
  let unknownAccounts = 0;
  let failed = 0;
  let added = 0;
  let removed = 0;

  const addTransfers = (t: TransfersOutcome | undefined) => {
    if (t?.status === 'ok') net += t.netUsd;
    else unknownAccounts += 1;
  };

  if (baseline.accounts) {
    const now = new Map(real.map((a) => [a.accountId, a]));
    for (const b of baseline.accounts) {
      const a = now.get(b.accountId);
      now.delete(b.accountId);
      if (!a) {
        removed += 1;
        continue;
      }
      if (a.equityUsd === undefined || !Number.isFinite(b.equityUsd)) {
        failed += 1;
        continue;
      }
      pnl += a.equityUsd - b.equityUsd;
      addTransfers(a.transfers);
      included += 1;
    }
    added = now.size;
    if (included === 0) return { status: 'no_live' };
  } else {
    if (real.length === 0) return { status: 'no_live' };
    if (real.some((a) => a.equityUsd === undefined))
      return { status: 'no_live' };
    for (const a of real) {
      pnl += a.equityUsd as number;
      addTransfers(a.transfers);
    }
    pnl -= baseline.equityUsd;
  }

  return {
    status: 'ok',
    pnlUsd: (unknownAccounts === 0 ? pnl - net : pnl).toFixed(2),
    sinceTs: baseline.capturedAt,
    transfers:
      unknownAccounts === 0
        ? { known: true, netUsd: net.toFixed(2) }
        : { known: false },
    excluded: { added, removed, failed },
  };
}

const TRANSFERS_TTL_MS = 15_000;
const transfersCache = new Map<
  string,
  { at: number; value: AccountTransfer[] }
>();

export async function cachedTransfers(
  accountId: string,
  since: number,
  fetch: () => Promise<AccountTransfer[]>,
  now: () => number = Date.now,
): Promise<AccountTransfer[]> {
  const key = `${accountId}:${since}`;
  const hit = transfersCache.get(key);
  if (hit && now() - hit.at < TRANSFERS_TTL_MS) return hit.value;
  const value = await fetch();
  for (const [k, v] of transfersCache) {
    if (now() - v.at >= TRANSFERS_TTL_MS) transfersCache.delete(k);
  }
  transfersCache.set(key, { at: now(), value });
  return value;
}
