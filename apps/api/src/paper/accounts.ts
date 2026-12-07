import { schema } from '@hoko/db';
import {
  PAPER_SOURCES,
  type PaperSource,
  paperCredentials,
} from '@hoko/paper-venue';
import type { ApiKeyCheckResult } from '@hoko/schemas';
import { and, eq } from 'drizzle-orm';
import { boundAccountValues } from '../cloud-hooks';
import { countBoundAccounts, lockUserBinding } from '../lib/account-bind-guard';
import { type BindValues, writeBoundAccount } from '../lib/account-row-write';
import { isOptionSyncable, isPerpSyncable } from '../lib/activity-meta';
import type { db as apiDb } from '../lib/db';
import { accountLimitHit } from '../lib/rebind-plan';

const { exchangeAccounts } = schema;

type Db = typeof apiDb;
type AccountRow = typeof exchangeAccounts.$inferSelect;

export const PAPER_ACCOUNT_REF = 'paper';
export const PAPER_ACCOUNT_LABEL = 'Hoko 模拟交易';

export const LEGACY_PAPER_ACCOUNT_LABEL = 'Hoko 模拟盘';

export const PAPER_ACCOUNT_CHECK: ApiKeyCheckResult = {
  valid: true,
  permissions: { read: true, trade: true, withdraw: false },
  ipWhitelisted: true,
  accountId: PAPER_ACCOUNT_REF,
};

function paperAccountValues(): BindValues {
  return {
    label: PAPER_ACCOUNT_LABEL,
    simulated: false,
    apiKeyMasked: 'paper*****',
    status: 'active',
    lastCheck: PAPER_ACCOUNT_CHECK,
    exchangeAccountRef: PAPER_ACCOUNT_REF,
    ...boundAccountValues(PAPER_ACCOUNT_CHECK),
    brokerAffiliation: null,
    ipWhitelisted: true,
    authFaultCode: null,
    authFaultSince: null,
    authFaultLastAt: null,
    authFaultCount: 0,
    authFaultNotice: null,
  };
}

export function freshPaperRowSyncStamps(
  source: PaperSource,
  now: Date,
): Pick<BindValues, 'perpsSyncedAt' | 'optionsSyncedAt'> {
  return {
    ...(isPerpSyncable(source) ? { perpsSyncedAt: now } : {}),
    ...(isOptionSyncable(source) ? { optionsSyncedAt: now } : {}),
  };
}

export type EnsurePaperAccountsResult =
  | { ok: true; accounts: AccountRow[]; created: number }
  | { ok: false; limit: { scope: 'exchange' | 'user'; max: number } };

export async function ensurePaperAccounts(
  db: Db,
  userId: string,
  limits: { perExchange: number; perUser: number },
): Promise<EnsurePaperAccountsResult> {
  return db.transaction(async (tx) => {
    await lockUserBinding(tx, userId);
    const plan: {
      source: PaperSource;
      keep?: AccountRow;
      target?: AccountRow;
      adds: boolean;
    }[] = [];
    for (const source of PAPER_SOURCES) {
      const rows = await tx.query.exchangeAccounts.findMany({
        where: and(
          eq(exchangeAccounts.userId, userId),
          eq(exchangeAccounts.exchange, source),
          eq(exchangeAccounts.simulated, false),
          eq(exchangeAccounts.exchangeAccountRef, PAPER_ACCOUNT_REF),
        ),
      });
      const active = rows.find((r) => r.status === 'active');
      if (active) {
        plan.push({ source, keep: active, adds: false });
        continue;
      }
      const invalid = rows.find((r) => r.status === 'invalid');
      if (invalid) {
        plan.push({ source, target: invalid, adds: false });
        continue;
      }
      plan.push({
        source,
        target: rows.find((r) => r.status === 'unbound'),
        adds: true,
      });
    }

    let pendingAdds = 0;
    for (const p of plan) {
      if (!p.adds) continue;
      const counts = await countBoundAccounts(tx, {
        userId,
        exchange: p.source,
      });
      const hit = accountLimitHit(
        {
          sameExchange: counts.sameExchange,
          total: counts.total + pendingAdds,
        },
        limits,
        true,
      );
      if (hit) return { ok: false as const, limit: hit };
      pendingAdds += 1;
    }

    const accounts: AccountRow[] = [];
    let created = 0;
    for (const p of plan) {
      if (p.keep) {
        if (p.keep.label === LEGACY_PAPER_ACCOUNT_LABEL) {
          const [renamed] = await tx
            .update(exchangeAccounts)
            .set({ label: PAPER_ACCOUNT_LABEL })
            .where(
              and(
                eq(exchangeAccounts.id, p.keep.id),
                eq(exchangeAccounts.label, LEGACY_PAPER_ACCOUNT_LABEL),
              ),
            )
            .returning();
          accounts.push(renamed ?? p.keep);
          continue;
        }
        accounts.push(p.keep);
        continue;
      }
      const [row] = await writeBoundAccount(tx, {
        target: p.target,
        userId,
        exchange: p.source,
        credentials: {
          ...paperCredentials(p.source, userId),
          simulated: false,
        },
        values: {
          ...paperAccountValues(),
          ...(p.target ? {} : freshPaperRowSyncStamps(p.source, new Date())),
        },
      });
      if (!row) throw new Error('paper accounts: write returned no row');
      accounts.push(row);
      if (p.adds) created += 1;
    }
    return { ok: true as const, accounts, created };
  });
}

export async function activePaperAccounts(
  db: Db,
  userId: string,
): Promise<AccountRow[]> {
  return db.query.exchangeAccounts.findMany({
    where: and(
      eq(exchangeAccounts.userId, userId),
      eq(exchangeAccounts.simulated, false),
      eq(exchangeAccounts.exchangeAccountRef, PAPER_ACCOUNT_REF),
      eq(exchangeAccounts.status, 'active'),
    ),
  });
}
