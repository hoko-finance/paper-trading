import { schema } from '@hoko/db';
import { optionExpiryTsFromSymbol } from '@hoko/tpsl-domain';
import { eq, isNull } from 'drizzle-orm';
import { db } from './db';
import { withLock } from './lock';
import { notifyOptionExpiry } from './notify-events';

const { exchangeAccounts, optionPositions } = schema;

const SCAN_INTERVAL_MS = 5 * 60_000;

const SCHEDULER_LOCK_KEY = 'lock:option-expiry:scheduler';
const SCHEDULER_LOCK_TTL_MS = SCAN_INTERVAL_MS * 2;

const BUCKETS = [
  { hours: 24 as const, from: 23 * 3_600_000, to: 24 * 3_600_000 },
  { hours: 4 as const, from: 3.5 * 3_600_000, to: 4 * 3_600_000 },
];

let timer: ReturnType<typeof setInterval> | null = null;
let passRunning = false;

async function runPass(): Promise<void> {
  const now = Date.now();
  const rows = await db
    .select({
      id: optionPositions.id,
      userId: optionPositions.userId,
      exchangeAccountId: optionPositions.exchangeAccountId,
      exchange: optionPositions.exchange,
      symbol: optionPositions.symbol,
      data: optionPositions.data,
      apiKeyMasked: exchangeAccounts.apiKeyMasked,
      simulated: exchangeAccounts.simulated,
    })
    .from(optionPositions)
    .innerJoin(
      exchangeAccounts,
      eq(optionPositions.exchangeAccountId, exchangeAccounts.id),
    )
    .where(isNull(exchangeAccounts.unboundAt));

  for (const row of rows) {
    if (Number(row.data.quantity ?? '0') === 0) continue;

    const expiryTs = optionExpiryTsFromSymbol(row.symbol);
    if (expiryTs === undefined) continue;

    const remaining = expiryTs - now;
    const bucket = BUCKETS.find((b) => remaining > b.from && remaining <= b.to);
    if (!bucket) continue;

    await notifyOptionExpiry({
      userId: row.userId,
      exchangeAccountId: row.exchangeAccountId,
      symbol: row.symbol,
      bucketHours: bucket.hours,
      account: {
        exchange: row.exchange,
        apiKeyMasked: row.apiKeyMasked,
        simulated: row.simulated,
      },
    });
  }
}

export function startExpiryReminderScheduler(): void {
  timer = setInterval(() => {
    if (passRunning) return;
    passRunning = true;
    void withLock(SCHEDULER_LOCK_KEY, SCHEDULER_LOCK_TTL_MS, runPass)
      .catch((e) => {
        console.warn(
          `[option-expiry] pass failed: ${e instanceof Error ? e.message : e}`,
        );
      })
      .finally(() => {
        passRunning = false;
      });
  }, SCAN_INTERVAL_MS);
  timer.unref?.();
  console.log(
    `[option-expiry] reminder scheduler started interval=${SCAN_INTERVAL_MS}ms`,
  );
}

export function stopExpiryReminderScheduler(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
