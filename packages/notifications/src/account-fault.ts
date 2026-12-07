import { type Db, schema } from '@hoko/db';
import { LIVE_LEG_STATUSES } from '@hoko/tpsl-domain';
import { and, eq, gte, inArray, isNull, ne, sql } from 'drizzle-orm';
import { emitNotification } from './emit';
import { accountLine, bodyLines } from './format';
import { nt } from './i18n';

const { exchangeAccounts, conditionalOrders } = schema;

export type AccountFaultCode = 'invalid_key' | 'ip_rejected';

const BACKOFF_BASE_MS = 60_000;
const BACKOFF_MAX_MS = 60 * 60_000;

const EGRESS_STORM_WINDOW_MS = 10 * 60_000;
const EGRESS_STORM_THRESHOLD = 5;

export function faultBackoffMs(count: number): number {
  if (count <= 0) return 0;
  return Math.min(BACKOFF_BASE_MS * 2 ** (count - 1), BACKOFF_MAX_MS);
}

export function inFaultBackoff(
  row: {
    authFaultCode: string | null;
    authFaultLastAt: Date | null;
    authFaultCount: number;
  },
  nowMs: number,
): boolean {
  if (!row.authFaultCode || !row.authFaultLastAt) return false;
  return (
    nowMs < row.authFaultLastAt.getTime() + faultBackoffMs(row.authFaultCount)
  );
}

export async function recordAccountFault(
  db: Db,
  params: { accountId: string; code: AccountFaultCode; background: boolean },
): Promise<void> {
  try {
    const now = new Date();
    const newEpisode = sql`${exchangeAccounts.authFaultCode} is distinct from ${params.code}`;
    const [row] = await db
      .update(exchangeAccounts)
      .set({
        authFaultCode: params.code,
        authFaultSince: sql`case when ${newEpisode} then ${now.toISOString()}::timestamptz else ${exchangeAccounts.authFaultSince} end`,
        authFaultCount: sql`case when ${newEpisode} then 1 else ${exchangeAccounts.authFaultCount} + 1 end`,
        authFaultNotice: sql`case when ${newEpisode} then null else ${exchangeAccounts.authFaultNotice} end`,
        authFaultLastAt: now,
      })
      .where(
        and(
          eq(exchangeAccounts.id, params.accountId),
          ne(exchangeAccounts.status, 'unbound'),
        ),
      )
      .returning();
    if (!row || !params.background || row.authFaultNotice !== null) return;
    if (!row.authFaultSince) return;
    await settleNotice(db, row, row.authFaultSince);
  } catch (e) {
    console.warn(
      `[account-fault] record failed account=${params.accountId}: ${errText(e)}`,
    );
  }
}

export async function clearAccountFault(
  db: Db,
  accountId: string,
): Promise<void> {
  try {
    const [row] = await db
      .update(exchangeAccounts)
      .set({
        authFaultCode: null,
        authFaultSince: null,
        authFaultLastAt: null,
        authFaultCount: 0,
        authFaultNotice: null,
      })
      .where(
        and(
          eq(exchangeAccounts.id, accountId),
          sql`${exchangeAccounts.authFaultCode} is not null`,
        ),
      )
      .returning({ id: exchangeAccounts.id });
    if (row) console.info(`[account-fault] recovered account=${accountId}`);
  } catch (e) {
    console.warn(
      `[account-fault] clear failed account=${accountId}: ${errText(e)}`,
    );
  }
}

type AccountRow = typeof exchangeAccounts.$inferSelect;

async function settleNotice(
  db: Db,
  row: AccountRow,
  since: Date,
): Promise<void> {
  const storm =
    row.authFaultCode === 'ip_rejected' && (await egressStorm(db, since));
  const outcome = storm ? 'suppressed' : 'sent';
  const [claimed] = await db
    .update(exchangeAccounts)
    .set({ authFaultNotice: outcome })
    .where(
      and(
        eq(exchangeAccounts.id, row.id),
        isNull(exchangeAccounts.authFaultNotice),
        eq(exchangeAccounts.authFaultSince, since),
      ),
    )
    .returning({ id: exchangeAccounts.id });
  if (!claimed) return;

  if (storm) {
    console.error(
      `[account-fault] egress storm: >=${EGRESS_STORM_THRESHOLD} accounts turned ip_rejected within ${
        EGRESS_STORM_WINDOW_MS / 60_000
      }min — suspect our egress IP changed; user notice suppressed account=${row.id}`,
    );
    return;
  }

  const code = row.authFaultCode as AccountFaultCode;
  const urgent = await hasPlatformProtection(db, row.id);
  await emitNotification(db, {
    userId: row.userId,
    category: 'account',
    render: (lang) => {
      const account = accountLine(
        {
          exchange: row.exchange,
          apiKeyMasked: row.apiKeyMasked,
          simulated: row.simulated,
        },
        lang,
      );
      const protection = urgent
        ? nt(lang, 'fault-account-has-tp-sl-orders-managed')
        : null;
      return code === 'ip_rejected'
        ? {
            title: nt(lang, 'fault-exchange-rejected-hokos-requests-ip-not'),
            body: bodyLines(
              nt(lang, 'fault-api-key-has-ip-allowlist-doesnt'),
              protection,
              account,
            ),
          }
        : {
            title: nt(lang, 'fault-exchange-rejected-hokos-requests-api-key'),
            body: bodyLines(
              nt(lang, 'fault-key-may-have-deleted-expired-may'),
              protection,
              account,
            ),
          };
    },
    url: code === 'ip_rejected' ? '/' : '/exchange-api',
    dedupeKey: `account:${row.id}:${code}:${since.getTime()}`,
    urgent,
  }).catch((e) => {
    console.warn(
      `[account-fault] notify failed account=${row.id}: ${errText(e)}`,
    );
  });
}

async function egressStorm(db: Db, since: Date): Promise<boolean> {
  const windowStart = new Date(since.getTime() - EGRESS_STORM_WINDOW_MS);
  const [hit] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(exchangeAccounts)
    .where(
      and(
        eq(exchangeAccounts.authFaultCode, 'ip_rejected'),
        gte(exchangeAccounts.authFaultSince, windowStart),
        ne(exchangeAccounts.status, 'unbound'),
      ),
    );
  return (hit?.n ?? 0) >= EGRESS_STORM_THRESHOLD;
}

async function hasPlatformProtection(
  db: Db,
  accountId: string,
): Promise<boolean> {
  const row = await db.query.conditionalOrders.findFirst({
    columns: { id: true },
    where: and(
      eq(conditionalOrders.exchangeAccountId, accountId),
      inArray(conditionalOrders.status, [...LIVE_LEG_STATUSES]),
    ),
  });
  return row !== undefined;
}

function errText(e: unknown): string {
  if (!(e instanceof Error)) return String(e);
  const cause = e.cause instanceof Error ? e.cause.message : undefined;
  return cause ? `${cause} (${e.message.slice(0, 80)}…)` : e.message;
}
