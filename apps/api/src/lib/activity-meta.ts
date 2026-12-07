import { schema } from '@hoko/db';
import type { ExchangeId } from '@hoko/schemas';
import { and, eq } from 'drizzle-orm';
import { db } from './db';
import { isPerpTradeExchange } from './perp-order';
import type { SyncErrorCodes } from './sync-error';

const { exchangeAccounts } = schema;

export type ActivityAccount = typeof exchangeAccounts.$inferSelect;

export const lastPerpSyncError = new Map<string, SyncErrorCodes>();
export const lastOptionSyncError = new Map<string, SyncErrorCodes>();

export function isPerpSyncable(exchange: ExchangeId): boolean {
  return isPerpTradeExchange(exchange);
}

export const OPTION_SYNC_EXCHANGES: readonly ExchangeId[] = ['okx', 'deribit'];

export function isOptionSyncable(exchange: ExchangeId): boolean {
  return OPTION_SYNC_EXCHANGES.includes(exchange);
}

export async function findActiveAccounts(
  userId: string,
): Promise<ActivityAccount[]> {
  return db.query.exchangeAccounts.findMany({
    where: and(
      eq(exchangeAccounts.userId, userId),
      eq(exchangeAccounts.status, 'active'),
    ),
  });
}

export interface ActivityMeta {
  simulated?: boolean;
  syncedAt?: number;
  syncError?: string;
  syncErrorDetail?: string;
  error?: string;
}

export function accountsMeta(
  accounts: ActivityAccount[],
  scope: 'perp' | 'option' | 'both',
): ActivityMeta {
  if (accounts.length === 0) return { error: 'no_exchange_account' };

  const parts: { syncedAts: (number | undefined)[]; errors: SyncErrorCodes[] } =
    { syncedAts: [], errors: [] };
  const collect = (
    syncable: (a: ActivityAccount) => boolean,
    at: (a: ActivityAccount) => Date | null,
    errors: Map<string, SyncErrorCodes>,
  ) => {
    const targets = accounts.filter(syncable);
    if (targets.length === 0) return;
    parts.syncedAts.push(...targets.map((a) => at(a)?.getTime()));
    for (const a of targets) {
      const e = errors.get(a.id);
      if (e) parts.errors.push(e);
    }
  };
  if (scope !== 'option') {
    collect(
      (a) => isPerpSyncable(a.exchange),
      (a) => a.perpsSyncedAt,
      lastPerpSyncError,
    );
  }
  if (scope !== 'perp') {
    collect(
      (a) => isOptionSyncable(a.exchange),
      (a) => a.optionsSyncedAt,
      lastOptionSyncError,
    );
  }

  const allSynced =
    parts.syncedAts.length > 0 && parts.syncedAts.every((t) => t !== undefined);
  const syncError = parts.errors[0];
  return {
    simulated: accounts.every((a) => a.simulated),
    ...(allSynced
      ? { syncedAt: Math.min(...(parts.syncedAts as number[])) }
      : {}),
    ...(syncError ? { syncError: syncError.error } : {}),
    ...(syncError?.detail ? { syncErrorDetail: syncError.detail } : {}),
  };
}
