import { schema } from '@hoko/db';
import { and, eq, ne } from 'drizzle-orm';
import { fetchAccountEquity } from '../routes/exchange-accounts';
import { db } from './db';
import { withLock } from './lock';
import { runPool } from './option-activity';
import { utcDay } from './utc-day';

const { equitySnapshots, exchangeAccounts } = schema;
type EquitySnapshotAccount = schema.EquitySnapshotAccount;

const SCAN_INTERVAL_MS = 60 * 60_000;

const CAPTURE_CONCURRENCY = 6;

const SCHEDULER_LOCK_KEY = 'lock:equity-snapshot:scheduler';
const SCHEDULER_LOCK_TTL_MS = SCAN_INTERVAL_MS * 2;

let timer: ReturnType<typeof setInterval> | null = null;

export async function captureUserEquity(userId: string): Promise<{
  equityUsd: number;
  accounts: EquitySnapshotAccount[];
  incompleteAccounts: number;
} | null> {
  const rows = await db.query.exchangeAccounts.findMany({
    where: and(
      eq(exchangeAccounts.userId, userId),
      ne(exchangeAccounts.status, 'unbound'),
      eq(exchangeAccounts.simulated, false),
    ),
  });
  if (rows.length === 0) return null;

  let equityUsd = 0;
  let incompleteAccounts = 0;
  const accounts: EquitySnapshotAccount[] = [];
  await runPool(rows, CAPTURE_CONCURRENCY, async (row) => {
    const r = await fetchAccountEquity(row).catch(() => undefined);
    if (!r || r.equityUsd === undefined) {
      incompleteAccounts += 1;
      return;
    }
    const n = Number(r.equityUsd);
    if (!Number.isFinite(n)) {
      incompleteAccounts += 1;
      return;
    }
    equityUsd += n;
    accounts.push({
      accountId: row.id,
      equityUsd: n.toFixed(2),
      currencies: (r.balances ?? []).map((b) => b.currency),
    });
  });
  return { equityUsd, accounts, incompleteAccounts };
}

export async function writeDailySnapshot(
  userId: string,
  day: string,
): Promise<boolean> {
  const captured = await captureUserEquity(userId);
  if (!captured) return false;
  if (captured.incompleteAccounts > 0) return false;
  const inserted = await db
    .insert(equitySnapshots)
    .values({
      userId,
      day,
      equityUsd: captured.equityUsd.toFixed(2),
      accounts: captured.accounts,
      netDepositUsd: null,
      incompleteAccounts: String(captured.incompleteAccounts),
    })
    .onConflictDoNothing()
    .returning({ id: equitySnapshots.id });
  return inserted.length > 0;
}

async function runPass(): Promise<void> {
  const day = utcDay();
  const users = await db
    .selectDistinct({ userId: exchangeAccounts.userId })
    .from(exchangeAccounts)
    .where(
      and(
        ne(exchangeAccounts.status, 'unbound'),
        eq(exchangeAccounts.simulated, false),
      ),
    );

  let written = 0;
  await runPool(users, CAPTURE_CONCURRENCY, async (u) => {
    const existing = await db.query.equitySnapshots.findFirst({
      where: and(
        eq(equitySnapshots.userId, u.userId),
        eq(equitySnapshots.day, day),
      ),
    });
    if (existing) return;
    const ok = await writeDailySnapshot(u.userId, day).catch((e) => {
      console.warn(
        `[equity-snapshot] capture failed user=${u.userId}: ${e instanceof Error ? e.message : e}`,
      );
      return false;
    });
    if (ok) written += 1;
  });
  if (written > 0) {
    console.log(`[equity-snapshot] wrote ${written} snapshot(s) for ${day}`);
  }
}

export function startEquitySnapshotScheduler(): void {
  timer = setInterval(() => {
    void withLock(SCHEDULER_LOCK_KEY, SCHEDULER_LOCK_TTL_MS, runPass).catch(
      (e) => {
        console.warn(
          `[equity-snapshot] pass failed: ${e instanceof Error ? e.message : e}`,
        );
      },
    );
  }, SCAN_INTERVAL_MS);
  console.log(
    `[equity-snapshot] scheduler started interval=${SCAN_INTERVAL_MS}ms`,
  );
}

export function stopEquitySnapshotScheduler(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
