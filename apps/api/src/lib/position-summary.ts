import { schema } from '@hoko/db';
import { portfolioRisk } from '@hoko/position-risk';
import type {
  ExchangeId,
  PortfolioPositionRow,
  PortfolioRiskView,
  PositionLedgerView,
  PositionsSummaryResult,
} from '@hoko/schemas';
import { and, eq, gt, inArray, sql } from 'drizzle-orm';
import { db } from './db';
import { amountString, decimalString, QTY_DP } from './decimal';
import { listLocalPositions, syncAllIfStale } from './portfolio-positions';

const { positionLots } = schema;

const usd = (n: number) => amountString(n, 2);

const qty = (n: number) => decimalString(n, QTY_DP);

async function loadLedgers(
  accountIds: string[],
): Promise<Map<string, PositionLedgerView>> {
  const out = new Map<string, PositionLedgerView>();
  if (accountIds.length === 0) return out;
  const rows = await db
    .select()
    .from(positionLots)
    .where(
      and(
        inArray(positionLots.exchangeAccountId, accountIds),
        gt(sql`${positionLots.remainingQty}::numeric`, 0),
      ),
    )
    .orderBy(positionLots.openedAt, positionLots.id);

  for (const r of rows) {
    const key = `${r.exchangeAccountId}:${r.symbol}:${r.side}`;
    const slot = out.get(key) ?? { knownQty: '0', foreignQty: '0', lots: [] };
    const remaining = Number(r.remainingQty) || 0;
    if (r.source === 'genesis') {
      slot.foreignQty = qty(Number(slot.foreignQty) + remaining);
    } else {
      slot.knownQty = qty(Number(slot.knownQty) + remaining);
    }
    slot.lots.push({
      id: r.id,
      source: r.source,
      remainingQty: r.remainingQty,
      ...(r.entryPrice !== null ? { entryPrice: r.entryPrice } : {}),
      openedAt: r.openedAt.getTime(),
      ...(r.orderId !== null ? { localOrderId: r.orderId } : {}),
      ...(r.templateId !== null ? { templateId: r.templateId } : {}),
    });
    out.set(key, slot);
  }
  return out;
}

function toRiskView(
  risk: ReturnType<typeof portfolioRisk>['rows'][number],
): PortfolioPositionRow['risk'] {
  return {
    ...(risk.notionalUsd !== undefined
      ? { notionalUsd: usd(risk.notionalUsd) }
      : {}),
    ...(risk.marginUsedUsd !== undefined
      ? { marginUsedUsd: usd(risk.marginUsedUsd) }
      : {}),
    ...(risk.effectiveLeverage !== undefined
      ? { effectiveLeverage: risk.effectiveLeverage }
      : {}),
    ...(risk.liquidationDistancePct !== undefined
      ? { liquidationDistancePct: risk.liquidationDistancePct }
      : {}),
    ...(risk.liquidationBucketPct !== undefined
      ? { liquidationBucketPct: risk.liquidationBucketPct }
      : {}),
    ...(risk.liquidationBufferUsedPct !== undefined
      ? { liquidationBufferUsedPct: risk.liquidationBufferUsedPct }
      : {}),
    ...(risk.unrealizedPnlUsd !== undefined
      ? { unrealizedPnlUsd: usd(risk.unrealizedPnlUsd) }
      : {}),
    usdMeasurable: risk.usdMeasurable,
  };
}

function toTotalsView(t: ReturnType<typeof portfolioRisk>): PortfolioRiskView {
  return {
    unrealizedPnlUsd: usd(t.unrealizedPnlUsd),
    countedPositions: t.countedPositions,
    uncountedPositions: t.uncountedPositions,
    simulatedPositions: t.simulatedPositions,
    notionalUsd: usd(t.notionalUsd),
    notionalUncounted: t.notionalUncounted,
    marginUsedUsd: usd(t.marginUsedUsd),
    ...(t.grossLeverage !== undefined
      ? { grossLeverage: t.grossLeverage }
      : {}),
    concentration: t.concentration.map((c) => ({
      asset: c.asset,
      notionalUsd: usd(c.notionalUsd),
      sharePct: c.sharePct,
      positions: c.positions,
    })),
    ...(t.topAssetSharePct !== undefined
      ? { topAssetSharePct: t.topAssetSharePct }
      : {}),
  };
}

export interface PositionsSummaryOpts {
  equityUsd?: number;
  exchange?: ExchangeId;
}

export async function getPositionsSummary(
  userId: string,
  opts: PositionsSummaryOpts,
): Promise<PositionsSummaryResult> {
  const all = await listLocalPositions(userId);
  syncAllIfStale(userId);
  const local = opts.exchange
    ? {
        ...all,
        rows: all.rows.filter((r) => r.exchange === opts.exchange),
        accounts: all.accounts.filter((a) => a.exchange === opts.exchange),
      }
    : all;

  if (local.error) {
    return {
      positions: [],
      totals: toTotalsView(portfolioRisk([])),
      accounts: [],
      error: local.error,
    };
  }

  const totals = portfolioRisk(
    local.rows.map((r) => ({ position: r.position, simulated: r.simulated })),
    ...(opts.equityUsd !== undefined ? [{ equityUsd: opts.equityUsd }] : []),
  );
  const ledgers = await loadLedgers(local.accounts.map((a) => a.accountId));

  const ledgerKeyCounts = new Map<string, number>();
  for (const r of local.rows) {
    const k = `${r.accountId}:${r.position.ref.symbol}:${r.position.side}`;
    ledgerKeyCounts.set(k, (ledgerKeyCounts.get(k) ?? 0) + 1);
  }

  const positions: PortfolioPositionRow[] = local.rows.map((r, i) => {
    const ledgerKey = `${r.accountId}:${r.position.ref.symbol}:${r.position.side}`;
    const ledger =
      (ledgerKeyCounts.get(ledgerKey) ?? 0) > 1
        ? undefined
        : ledgers.get(ledgerKey);
    return {
      key: `${ledgerKey}${r.position.marginMode ? `:${r.position.marginMode}` : ''}`,
      accountId: r.accountId,
      exchange: r.exchange,
      simulated: r.simulated,
      ...(r.syncedAt !== undefined ? { syncedAt: r.syncedAt } : {}),
      position: r.position,
      risk: toRiskView(
        totals.rows[i] as ReturnType<typeof portfolioRisk>['rows'][number],
      ),
      ...(ledger ? { ledger } : {}),
      ...(r.perpTpsl !== undefined ? { perpTpsl: r.perpTpsl } : {}),
      ...(r.platformTpsl?.length ? { platformTpsl: r.platformTpsl } : {}),
    };
  });

  return {
    positions,
    totals: toTotalsView(totals),
    ...(opts.equityUsd !== undefined ? { equityUsd: usd(opts.equityUsd) } : {}),
    accounts: local.accounts,
  };
}

export async function latestEquityUsd(
  userId: string,
): Promise<number | undefined> {
  const [row] = await db
    .select({ equityUsd: schema.equitySnapshots.equityUsd })
    .from(schema.equitySnapshots)
    .where(
      and(
        eq(schema.equitySnapshots.userId, userId),
        sql`${schema.equitySnapshots.incompleteAccounts}::numeric = 0`,
      ),
    )
    .orderBy(sql`${schema.equitySnapshots.day} desc`)
    .limit(1);
  const n = Number(row?.equityUsd ?? '');
  return Number.isFinite(n) && n > 0 ? n : undefined;
}
