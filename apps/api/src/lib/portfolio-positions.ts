import { schema } from '@hoko/db';
import type {
  AccountPositions,
  ExchangeId,
  PortfolioPositionRow,
  Position,
  PositionTpslLeg,
} from '@hoko/schemas';
import { and, eq, inArray } from 'drizzle-orm';
import { findActiveAccounts } from './activity-meta';
import { db } from './db';
import { syncAllOptionActivity } from './option-activity';
import {
  planLegsFor,
  planTpslByPosition,
  platformTpslByPosition,
  syncAllPerpActivity,
} from './perp-activity';

const { exchangeAccounts, optionPositions, perpPositions } = schema;

export interface LocalPositionRow {
  accountId: string;
  exchange: ExchangeId;
  simulated: boolean;
  syncedAt?: number;
  position: Position;
  perpTpsl?: PositionTpslLeg[];
  platformTpsl?: PortfolioPositionRow['platformTpsl'];
}

export interface LocalPositionsResult {
  rows: LocalPositionRow[];
  accounts: {
    accountId: string;
    exchange: ExchangeId;
    simulated: boolean;
    syncedAt?: number;
    positions: number;
  }[];
  error?: 'no_exchange_account';
}

type AccountRow = typeof exchangeAccounts.$inferSelect;

function accountSyncedAt(a: AccountRow): number | undefined {
  const ts = [a.perpsSyncedAt?.getTime(), a.optionsSyncedAt?.getTime()].filter(
    (t): t is number => t !== undefined,
  );
  return ts.length ? Math.min(...ts) : undefined;
}

export async function listLocalPositions(
  userId: string,
): Promise<LocalPositionsResult> {
  const accounts = await findActiveAccounts(userId);
  if (accounts.length === 0) {
    return { rows: [], accounts: [], error: 'no_exchange_account' };
  }
  const ids = accounts.map((a) => a.id);
  const [perps, options] = await Promise.all([
    db.query.perpPositions.findMany({
      where: and(
        eq(perpPositions.userId, userId),
        inArray(perpPositions.exchangeAccountId, ids),
      ),
      orderBy: (t, { asc }) => [
        asc(t.symbol),
        asc(t.side),
        asc(t.marginMode),
        asc(t.exchangeAccountId),
      ],
    }),
    db.query.optionPositions.findMany({
      where: inArray(optionPositions.exchangeAccountId, ids),
      orderBy: (t, { asc }) => [asc(t.symbol), asc(t.exchangeAccountId)],
    }),
  ]);

  const byId = new Map(accounts.map((a) => [a.id, a]));
  const rows: LocalPositionRow[] = [];
  const merged = [
    ...perps.map((r) => ({ row: r, perpTpsl: r.tpsl ?? undefined })),
    ...options.map((r) => ({ row: r, perpTpsl: undefined })),
  ];
  const platformOf = perps.length
    ? await platformTpslByPosition(userId, ids)
    : undefined;
  const planOf = perps.length
    ? await planTpslByPosition(userId, ids)
    : undefined;
  for (const { row: r, perpTpsl } of merged) {
    const account = byId.get(r.exchangeAccountId);
    if (!account) continue;
    const syncedAt = accountSyncedAt(account);
    const pos = r.data as Position;
    const posKey = `${r.exchangeAccountId}:${pos.ref.symbol}:${pos.side}`;
    const platformTpsl =
      pos.ref.marketType === 'perp' ? platformOf?.get(posKey) : undefined;
    const planTpsl =
      pos.ref.marketType === 'perp'
        ? planLegsFor(planOf?.get(posKey), pos)
        : [];
    rows.push({
      accountId: account.id,
      exchange: account.exchange,
      simulated: account.simulated,
      ...(syncedAt !== undefined ? { syncedAt } : {}),
      position: pos,
      ...(perpTpsl !== undefined ? { perpTpsl } : {}),
      ...(platformTpsl?.length ? { platformTpsl } : {}),
      ...(planTpsl.length ? { planTpsl } : {}),
    });
  }

  return {
    rows,
    accounts: accounts.map((a) => {
      const syncedAt = accountSyncedAt(a);
      return {
        accountId: a.id,
        exchange: a.exchange,
        simulated: a.simulated,
        ...(syncedAt !== undefined ? { syncedAt } : {}),
        positions: rows.filter((r) => r.accountId === a.id).length,
      };
    }),
  };
}

export function toAccountPositions(
  result: LocalPositionsResult,
): AccountPositions[] {
  return result.accounts.map((a) => ({
    accountId: a.accountId,
    exchange: a.exchange,
    simulated: a.simulated,
    positions: result.rows
      .filter((r) => r.accountId === a.accountId)
      .map((r) => r.position),
    ...(a.syncedAt !== undefined ? { syncedAt: a.syncedAt } : {}),
    ...(a.syncedAt === undefined ? { error: 'unavailable' as const } : {}),
  }));
}

export function syncAllIfStale(
  userId: string,
  scope: 'perp' | 'option' | 'both' = 'both',
  staleAfterMs = 20_000,
): void {
  const warn = (e: unknown) =>
    console.warn(
      `[positions] background sync failed: ${e instanceof Error ? e.message : String(e)}`,
    );
  void (async () => {
    const accounts = await findActiveAccounts(userId);
    const now = Date.now();
    const perpStale = accounts.some(
      (a) =>
        a.perpsSyncedAt === null ||
        now - (a.perpsSyncedAt?.getTime() ?? 0) >= staleAfterMs,
    );
    const optionStale = accounts.some(
      (a) =>
        a.optionsSyncedAt === null ||
        now - (a.optionsSyncedAt?.getTime() ?? 0) >= staleAfterMs,
    );
    if (perpStale && scope !== 'option') {
      await syncAllPerpActivity(userId).catch(warn);
    }
    if (optionStale && scope !== 'perp') {
      await syncAllOptionActivity(userId).catch(warn);
    }
  })().catch(warn);
}
