import { schema } from '@hoko/db';
import {
  type ExchangeCredentials,
  getAdapter,
  OrderGoneError,
  type PrivateTradingClient,
} from '@hoko/exchange-adapters';
import {
  endPositionRounds,
  holdPositionRoundsFromSnapshot,
  perpPositionKey,
} from '@hoko/notifications';
import type {
  ExchangeId,
  Fill,
  InstrumentRef,
  Order,
  PerpFillsResult,
  PerpPanelPosition,
  PerpPositionsResult,
  Position,
  PositionTpsl,
  PositionTpslLeg,
  TriggeredTpslOrder,
  TriggerLineSpec,
  TriggerLineState,
} from '@hoko/schemas';
import {
  isBreakevenBackstop,
  legActivationPrice,
  legBreakevenFloor,
  legEffectiveTriggerPrice,
} from '@hoko/schemas';
import { warnLocal, warnUnlessReported } from '@hoko/telemetry';
import { LIVE_LEG_STATUSES } from '@hoko/tpsl-domain';
import {
  and,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
  type SQL,
  sql,
} from 'drizzle-orm';
import {
  autoSyncBlockedBy,
  noteSyncFailure,
  noteSyncSuccess,
} from './account-fault-hooks';
import {
  accountsMeta as accountsMetaOf,
  findActiveAccounts,
  isPerpSyncable as isSyncable,
  lastPerpSyncError as lastSyncError,
} from './activity-meta';
import {
  type ClaimOpts,
  claimExchangeOrders,
  claimFromHistory,
} from './claim-orders';
import { db } from './db';
import { syncExchangePositionHistory } from './exchange-position-history';
import { syncFundingPayments } from './funding-payments';
import { fillsFloor, planFillsWindow } from './history-window';
import { withLock } from './lock';
import { notifyOrderFill } from './notify-events';
import { runPool } from './option-activity';
import {
  OPEN_STATUSES,
  optionAdapterConfig,
  resolveOptionAccount,
  withTimeout,
} from './option-order';
import { reapClosedPositionPlatformLegs } from './perp-closed-position-legs';
import {
  isPerpTradeExchange,
  PERP_TRADE_EXCHANGES,
  type PerpTradeExchange,
  readFrozenTpslLegs,
} from './perp-order';
import {
  confirmPlanOrderAcked,
  reapOrphanedPlanLegs,
  reapPositionlessProtectionLegs,
  reapSpentOcoGroups,
  resolvePlanLedger,
  toPerpPlanOrder,
} from './perp-plan';
import { projectAccountLots } from './position-lots';
import { redis } from './redis';
import {
  classifyAccountSync,
  createSchedulerMetrics,
  logSlowSync,
  type PassRecorder,
} from './scheduler-metrics';
import { segmentClock } from './segment-clock';
import { patchedSince } from './snapshot-watermark';
import { syncErrorCodes } from './sync-error';
import { queueAfter } from './sync-queue';
import {
  admitPositionsFastLane,
  admitReadTriggeredSync,
  admitStaleReadSync,
  type ReadSyncThrottle,
  triggeredSyncSkipCounts,
} from './sync-trigger-gate';
import { repairTerminalOrdersFromFills } from './terminal-order-fill-repair';
import { recordTpslLegSightings } from './tpsl-leg-sightings';
import {
  type OpenPositionNotes,
  openPositionNotesSafe,
  positionNoteFieldsFor,
} from './trade-notes';
import { inAccountContext, privyDidOf } from './user-identity';

const {
  conditionalOrders,
  exchangeAccounts,
  fills,
  orders,
  perpPlanOrderRequests,
  perpPlanOrders,
  perpPositions,
  positionLots,
} = schema;

const MIN_SYNC_INTERVAL_MS = 10_000;

const STALE_AFTER_MS = 20_000;

const POSITIONS_STALE_AFTER_MS = 2_500;
const POSITIONS_MIN_SYNC_INTERVAL_MS = 2_000;
const POSITIONS_SOFT_WAIT_MS = 1_500;
const POSITIONS_SLOW_READ_MS = 3_000;

const SCHEDULED_SYNC_INTERVAL_MS = 60_000;

const SCHEDULED_SYNC_CONCURRENCY = 6;

const READ_TIMEOUT_MS = 8_000;

const OPEN_ORDER_MAX_AGE_MS = 7 * 86_400_000;

const RECONCILE_PENDING_GRACE_MS = 60_000;

const DEEP_READ_TIMEOUT_MS = 30_000;

const FILLS_OVERLAP_MS = 5 * 60_000;

const CHART_FILLS_WINDOW_MS = 24 * 60 * 60_000;

const CHART_FILLS_MAX_ROWS = 1000;

export interface PerpSyncOutcome {
  syncedAt?: number;
  simulated?: boolean;
  error?: string;
  errorDetail?: string;
}

type AccountRow = typeof exchangeAccounts.$inferSelect;

const inflight = new Map<string, Promise<PerpSyncOutcome>>();
const queuedSync = new Map<string, Promise<PerpSyncOutcome>>();

const lastAttemptAt = new Map<string, number>();

const readThrottle: ReadSyncThrottle = {
  inflight,
  lastAttemptAt,
  minIntervalMs: MIN_SYNC_INTERVAL_MS,
};

const positionsInflight = new Map<string, Promise<PerpSyncOutcome>>();
const queuedPositions = new Map<string, Promise<PerpSyncOutcome>>();
const positionsLastAttemptAt = new Map<string, number>();

interface PositionsWriteMark {
  readAt: number;
  syncedAt: number;
}
const positionsWriteMark = new Map<string, PositionsWriteMark>();
const protectionWriteMark = new Map<string, number>();
const positionsWriteChain = new Map<string, Promise<unknown>>();

function quantityByKey(
  rows: readonly {
    symbol: string;
    side: string;
    marginMode: string;
    quantity: string | null;
  }[],
): Map<string, string> {
  return new Map(
    rows.map((r) => [
      `${r.symbol}|${r.side}|${r.marginMode}`,
      r.quantity ?? '',
    ]),
  );
}

export async function commitPositionSnapshot(
  account: Pick<AccountRow, 'id' | 'userId' | 'exchange'>,
  positions: Position[],
  readAt: number,
  opts: Parameters<typeof writePositionSnapshot>[4],
): Promise<{
  syncedAt: number;
  written: boolean;
  changed: boolean;
  tpslDeferred: boolean;
}> {
  const prev = positionsWriteChain.get(account.id) ?? Promise.resolve();
  const run = prev
    .catch(() => {})
    .then(async () => {
      const mark = positionsWriteMark.get(account.id);
      if (mark && mark.readAt > readAt) {
        const tpslDeferred = await writeProtectionOnly(
          account,
          positions,
          readAt,
          opts,
        );
        return {
          syncedAt: mark.syncedAt,
          written: false,
          changed: false,
          tpslDeferred,
        };
      }
      if (patchedSince('positions', account.id, readAt)) {
        console.log(
          `[perp-sync] positions changed by a write after this round's read; skipping snapshot account=${account.id}`,
        );
        const syncedAt =
          mark?.syncedAt ??
          (
            await db.query.exchangeAccounts.findFirst({
              where: eq(exchangeAccounts.id, account.id),
              columns: { perpsPositionsSyncedAt: true },
            })
          )?.perpsPositionsSyncedAt?.getTime() ??
          Date.now();
        return {
          syncedAt,
          written: false,
          changed: false,
          tpslDeferred: false,
        };
      }
      const tpslDeferred =
        opts.tpsl !== 'keep' && patchedSince('tpsl', account.id, readAt);
      if (tpslDeferred) {
        console.log(
          `[perp-sync] tpsl mirror patched after this round's read; keeping mirror account=${account.id}`,
        );
      }
      const effective = tpslDeferred
        ? { ...opts, tpsl: 'keep' as const }
        : opts;
      const before = quantityByKey(
        await db
          .select({
            symbol: perpPositions.symbol,
            side: perpPositions.side,
            marginMode: perpPositions.marginMode,
            quantity: sql<string | null>`${perpPositions.data}->>'quantity'`,
          })
          .from(perpPositions)
          .where(eq(perpPositions.exchangeAccountId, account.id)),
      );
      const after = quantityByKey(
        positions.map((p) => ({
          symbol: p.ref.symbol,
          side: p.side,
          marginMode: p.marginMode ?? 'cross',
          quantity: p.quantity,
        })),
      );
      const changed =
        before.size !== after.size ||
        [...after].some(([k, q]) => before.get(k) !== q);
      const syncedAt = new Date();
      await db.transaction(async (tx) => {
        await writePositionSnapshot(tx, account, positions, syncedAt, {
          ...effective,
          readAt,
        });
        await tx
          .update(exchangeAccounts)
          .set({ perpsPositionsSyncedAt: syncedAt })
          .where(eq(exchangeAccounts.id, account.id));
      });
      positionsWriteMark.set(account.id, {
        readAt,
        syncedAt: syncedAt.getTime(),
      });
      if (effective.tpsl !== 'keep' || effective.triggered) {
        protectionWriteMark.set(account.id, readAt);
      }
      return {
        syncedAt: syncedAt.getTime(),
        written: true,
        changed,
        tpslDeferred,
      };
    });
  positionsWriteChain.set(account.id, run);
  run
    .catch(() => {})
    .finally(() => {
      if (positionsWriteChain.get(account.id) === run) {
        positionsWriteChain.delete(account.id);
      }
    });
  return run;
}

async function writeProtectionOnly(
  account: Pick<AccountRow, 'id'>,
  positions: Position[],
  readAt: number,
  opts: Parameters<typeof writePositionSnapshot>[4],
): Promise<boolean> {
  const carriesTpsl = opts.tpsl !== 'keep';
  if (!carriesTpsl && !opts.triggered) return false;
  if (
    (protectionWriteMark.get(account.id) ?? Number.NEGATIVE_INFINITY) >
      readAt ||
    patchedSince('positions', account.id, readAt)
  ) {
    return false;
  }
  const tpslDeferred = carriesTpsl && patchedSince('tpsl', account.id, readAt);
  const writeTpsl = carriesTpsl && !tpslDeferred;
  if (!writeTpsl && !opts.triggered) return tpslDeferred;
  const tpslMap = opts.tpsl === 'keep' ? undefined : opts.tpsl;
  const byKey = new Map<string, Position>();
  for (const p of positions) {
    byKey.set(`${p.ref.symbol}|${p.side}|${p.marginMode ?? 'cross'}`, p);
  }
  await db.transaction(async (tx) => {
    for (const p of byKey.values()) {
      const key = positionKey(p.ref.symbol, p.side);
      await tx
        .update(perpPositions)
        .set({
          ...(writeTpsl ? { tpsl: tpslMap?.get(key) ?? null } : {}),
          ...(opts.triggered
            ? { triggeredTpsl: opts.triggered.get(key) ?? [] }
            : {}),
        })
        .where(
          and(
            eq(perpPositions.exchangeAccountId, account.id),
            eq(perpPositions.symbol, p.ref.symbol),
            eq(perpPositions.side, p.side),
            eq(perpPositions.marginMode, p.marginMode ?? 'cross'),
          ),
        );
    }
  });
  protectionWriteMark.set(account.id, readAt);
  return tpslDeferred;
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function perpRef(exchange: ExchangeId, symbol: string): InstrumentRef {
  return { exchange, marketType: 'perp', symbol };
}

async function claimSyncWindow(
  accountId: string,
  force: boolean,
): Promise<boolean> {
  const key = `perp-sync:window:${accountId}`;
  try {
    if (force) {
      await redis.set(key, '1', 'PX', MIN_SYNC_INTERVAL_MS);
      return true;
    }
    return (
      (await redis.set(key, '1', 'PX', MIN_SYNC_INTERVAL_MS, 'NX')) === 'OK'
    );
  } catch (e) {
    console.warn(`[perp-sync] window claim failed (fail-open): ${errMsg(e)}`);
    return true;
  }
}

async function claimPositionsWindow(
  accountId: string,
  force: boolean,
): Promise<boolean> {
  const key = `perp-sync:positions:${accountId}`;
  try {
    if (force) {
      await redis.set(key, '1', 'PX', POSITIONS_MIN_SYNC_INTERVAL_MS);
      return true;
    }
    return (
      (await redis.set(
        key,
        '1',
        'PX',
        POSITIONS_MIN_SYNC_INTERVAL_MS,
        'NX',
      )) === 'OK'
    );
  } catch (e) {
    console.warn(
      `[perp-sync] positions window claim failed (fail-open): ${errMsg(e)}`,
    );
    return true;
  }
}

function privateClient(
  exchange: PerpTradeExchange,
  credentials: ExchangeCredentials,
): PrivateTradingClient {
  return getAdapter(exchange).createPrivateClient(
    credentials,
    optionAdapterConfig(exchange),
  );
}

export async function syncPerpActivity(
  userId: string,
  exchange: ExchangeId,
  opts?: {
    force?: boolean;
    accountId?: string;
    background?: boolean;
  },
): Promise<PerpSyncOutcome> {
  if (!isPerpTradeExchange(exchange)) {
    return { error: 'exchange_not_supported' };
  }
  const resolved = await resolveOptionAccount(
    userId,
    exchange,
    opts?.accountId,
  );
  if ('ok' in resolved) return { error: resolved.error };
  const { row: account, credentials } = resolved;

  const blocked = autoSyncBlockedBy(account, opts?.force);
  if (blocked) return { simulated: account.simulated, error: blocked };

  const last = account.perpsSyncedAt?.getTime();
  const attempted = lastAttemptAt.get(account.id);
  if (
    !opts?.force &&
    attempted &&
    Date.now() - attempted < MIN_SYNC_INTERVAL_MS
  ) {
    return { syncedAt: last, simulated: account.simulated };
  }

  const running = inflight.get(account.id);
  if (running) {
    if (!opts?.force) return running;
    return queueAfter(queuedSync, account.id, running, () =>
      syncPerpActivity(userId, exchange, opts),
    );
  }

  if (!(await claimSyncWindow(account.id, opts?.force === true))) {
    return { syncedAt: last, simulated: account.simulated };
  }
  lastAttemptAt.set(account.id, Date.now());
  const task = inAccountContext(account, () =>
    doSync(account, credentials, opts?.background === true),
  ).finally(() => {
    if (inflight.get(account.id) === task) inflight.delete(account.id);
  });
  if (!inflight.has(account.id)) inflight.set(account.id, task);
  return task;
}

async function doSync(
  account: AccountRow,
  credentials: ExchangeCredentials,
  background: boolean,
): Promise<PerpSyncOutcome> {
  const exchange = account.exchange as PerpTradeExchange;
  const client = privateClient(exchange, credentials);
  const clock = segmentClock();
  try {
    const snapshotReadAt = Date.now();
    const [exchangeOpen, positions, planOrders, positionTpsl] =
      await Promise.all([
        withTimeout(client.getOpenOrders('perp'), READ_TIMEOUT_MS),
        withTimeout(client.getPositions('perp'), READ_TIMEOUT_MS),
        withTimeout(client.getOpenConditionalOrders('perp'), READ_TIMEOUT_MS)
          .then((r) => ({ ok: true as const, list: r }))
          .catch((e) => {
            console.warn(
              `[perp-sync] plan orders unavailable account=${account.id}: ${errMsg(e)}`,
            );
            return { ok: false as const, list: [] };
          }),
        client.getPositionTpsl
          ? withTimeout(client.getPositionTpsl('perp'), READ_TIMEOUT_MS)
              .then((r) => ({ ok: true as const, list: r }))
              .catch((e) => {
                console.warn(
                  `[perp-sync] position tpsl unavailable account=${account.id}: ${errMsg(e)}`,
                );
                return { ok: false as const, list: [] };
              })
          : Promise.resolve({ ok: false as const, list: [] }),
      ]);

    clock.lap('read');
    const tpslByPosition = positionTpsl.ok
      ? matchPositionTpsl(positions, positionTpsl.list)
      : undefined;
    await commitPositionSnapshot(account, positions, snapshotReadAt, {
      tpsl: tpslByPosition,
      triggered: triggeredTpslByPosition(
        exchangeOpen,
        await localExchangeOrderIds(account.id, exchangeOpen),
      ),
    });

    clock.lap('snapshot');
    await reconcileOrders(account, client, exchangeOpen, snapshotReadAt);
    clock.lap('reconcile');
    const spentPlanOrderIds = planOrders.ok
      ? await spentPlanOrderIdsFor(
          account.id,
          new Set(
            planOrders.list
              .map((o) => o.conditionalOrderId)
              .filter((v): v is string => Boolean(v)),
          ),
        )
      : undefined;

    const claimOpts: ClaimOpts = {
      ...(planOrders.ok
        ? {
            livePlanOrderIds: new Set(
              planOrders.list
                .map((o) => o.conditionalOrderId)
                .filter((v): v is string => Boolean(v)),
            ),
          }
        : {}),
      ...(spentPlanOrderIds ? { spentPlanOrderIds } : {}),
    };
    const claimed = await claimExchangeOrders(
      account,
      client,
      'perp',
      claimOpts,
    ).catch((e) => {
      console.warn(
        `[perp-sync] claim exchange-side orders failed account=${account.id}: ${errMsg(e)}`,
      );
      return undefined;
    });
    clock.lap('claim');
    await syncFills(account, client, claimOpts, claimed?.history);
    clock.lap('fills');

    await syncFundingPayments(account, client);
    clock.lap('funding');

    void syncExchangePositionHistory(account, client);

    const planRows = planOrders.ok
      ? await buildPlanRows(account, planOrders.list)
      : undefined;

    const syncedAt = new Date();
    const committed = await commitPositionSnapshot(
      account,
      positions,
      snapshotReadAt,
      {
        tpsl: tpslByPosition,
        triggered: triggeredTpslByPosition(
          exchangeOpen,
          await localExchangeOrderIds(account.id, exchangeOpen),
        ),
      },
    );
    const planDeferred =
      planRows !== undefined &&
      patchedSince('plan', account.id, snapshotReadAt);
    if (planDeferred) {
      console.log(
        `[perp-sync] plan snapshot patched after this round's read; keeping snapshot account=${account.id}`,
      );
    }
    await db.transaction(async (tx) => {
      if (tpslByPosition && !committed.tpslDeferred) {
        await recordTpslLegSightings(tx, account.id, tpslByPosition, syncedAt);
      }
      if (planRows && !planDeferred) {
        await tx
          .delete(perpPlanOrders)
          .where(eq(perpPlanOrders.exchangeAccountId, account.id));
        if (planRows.length) {
          await tx
            .insert(perpPlanOrders)
            .values(planRows.map((r) => ({ ...r, syncedAt })));
        }
      }
      await tx
        .update(exchangeAccounts)
        .set({ perpsSyncedAt: syncedAt })
        .where(eq(exchangeAccounts.id, account.id));
    });

    clock.lap('commit');
    if (planOrders.ok) {
      const livePlanOrderIds = new Set(
        planOrders.list
          .map((o) => o.conditionalOrderId)
          .filter((v): v is string => Boolean(v)),
      );
      const positionQty = positions.reduce((m, p) => {
        const key = `${p.ref.symbol}:${p.side}`;
        return m.set(key, (m.get(key) ?? 0) + (Number(p.quantity) || 0));
      }, new Map<string, number>());
      await reapSpentOcoGroups({
        account: {
          id: account.id,
          userId: account.userId,
          exchange: account.exchange,
        },
        credentials,
        livePlanOrderIds,
        positionQty,
      }).catch((e) => {
        console.warn(
          `[perp-sync] oco reap failed account=${account.id}: ${errMsg(e)}`,
        );
      });

      await reapOrphanedPlanLegs({
        account: {
          id: account.id,
          userId: account.userId,
          exchange: account.exchange,
        },
        credentials,
        livePlanOrderIds,
      }).catch((e) => {
        console.warn(
          `[perp-sync] orphan plan leg reap failed account=${account.id}: ${errMsg(e)}`,
        );
      });

      await reapPositionlessProtectionLegs({
        account: {
          id: account.id,
          userId: account.userId,
          exchange: account.exchange,
          simulated: account.simulated,
        },
        credentials,
        livePlanOrderIds,
        positionQty,
      }).catch((e) => {
        console.warn(
          `[perp-sync] positionless leg reap failed account=${account.id}: ${errMsg(e)}`,
        );
      });
    }

    await reapClosedPositionPlatformLegs({
      accountId: account.id,
      positionQty: positions.reduce((m, p) => {
        const key = `${p.ref.symbol}:${p.side}`;
        return m.set(key, (m.get(key) ?? 0) + (Number(p.quantity) || 0));
      }, new Map<string, number>()),
    }).catch((e) => {
      console.warn(
        `[perp-sync] closed-position leg reap failed account=${account.id}: ${errMsg(e)}`,
      );
    });

    clock.lap('reap');
    await projectAccountLots(
      { ...account, perpsSyncedAt: syncedAt },
      { snapshotReadAt },
    ).catch((e) => {
      console.warn(
        `[perp-sync] lot projection failed account=${account.id}: ${errMsg(e)}`,
      );
    });

    clock.lap('lots');
    lastSyncError.delete(account.id);
    noteSyncSuccess(account);
    return { syncedAt: syncedAt.getTime(), simulated: account.simulated };
  } catch (err) {
    warnUnlessReported(
      err,
      `[perp-sync] failed account=${account.id}: ${errMsg(err)}`,
    );
    noteSyncFailure(account.id, err, background);
    const codes = syncErrorCodes(err);
    lastSyncError.set(account.id, codes);
    return {
      simulated: account.simulated,
      error: codes.error,
      ...(codes.detail ? { errorDetail: codes.detail } : {}),
    };
  } finally {
    await client.close().catch(() => {});
    logSlowSync('[perp-sync]', account.id, background, clock);
  }
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export async function writePositionSnapshot(
  tx: Tx,
  account: Pick<AccountRow, 'id' | 'userId' | 'exchange'>,
  positions: Position[],
  syncedAt: Date,
  opts: {
    tpsl: 'keep' | Map<string, PositionTpslLeg[] | null> | undefined;
    triggered?: Map<string, TriggeredTpslOrder[]>;
    readAt?: number;
  },
): Promise<void> {
  const readAt = new Date(opts.readAt ?? syncedAt.getTime());
  const before = new Set(
    (
      await tx
        .select({
          symbol: perpPositions.symbol,
          side: perpPositions.side,
          marginMode: perpPositions.marginMode,
        })
        .from(perpPositions)
        .where(eq(perpPositions.exchangeAccountId, account.id))
    ).map((r) => perpPositionKey(account.id, r.symbol, r.side, r.marginMode)),
  );
  const byKey = new Map<string, Position>();
  for (const p of positions) {
    byKey.set(`${p.ref.symbol}|${p.side}|${p.marginMode ?? 'cross'}`, p);
  }
  const rows = [...byKey.values()];
  if (rows.length) {
    await tx
      .insert(perpPositions)
      .values(
        rows.map((p) => ({
          userId: account.userId,
          exchangeAccountId: account.id,
          exchange: account.exchange,
          symbol: p.ref.symbol,
          side: p.side,
          marginMode: p.marginMode ?? ('cross' as const),
          data: p,
          tpsl:
            opts.tpsl === 'keep'
              ? null
              : (opts.tpsl?.get(positionKey(p.ref.symbol, p.side)) ?? null),
          triggeredTpsl: opts.triggered
            ? (opts.triggered.get(positionKey(p.ref.symbol, p.side)) ?? [])
            : null,
          syncedAt,
        })),
      )
      .onConflictDoUpdate({
        target: [
          perpPositions.exchangeAccountId,
          perpPositions.symbol,
          perpPositions.side,
          perpPositions.marginMode,
        ],
        set: {
          data: sql`excluded.data`,
          syncedAt,
          ...(opts.tpsl === 'keep' ? {} : { tpsl: sql`excluded.tpsl` }),
          ...(opts.triggered
            ? { triggeredTpsl: sql`excluded.triggered_tpsl` }
            : {}),
        },
      });
  }
  const heldKeys = rows.map((p) =>
    perpPositionKey(account.id, p.ref.symbol, p.side, p.marginMode ?? 'cross'),
  );
  await holdPositionRoundsFromSnapshot(
    tx,
    heldKeys.map((slotKey) => ({
      positionKey: slotKey,
      preexisting: before.has(slotKey),
    })),
    readAt,
  );
  await endPositionRounds(tx, account.id, heldKeys, readAt);
  await tx.delete(perpPositions).where(
    and(
      eq(perpPositions.exchangeAccountId, account.id),
      rows.length
        ? sql`(${perpPositions.symbol}, ${perpPositions.side}, ${perpPositions.marginMode}) not in (${sql.join(
            rows.map(
              (p) =>
                sql`(${p.ref.symbol}, ${p.side}, ${p.marginMode ?? 'cross'})`,
            ),
            sql`, `,
          )})`
        : undefined,
    ),
  );
}

export async function syncPerpPositions(
  userId: string,
  exchange: ExchangeId,
  opts?: { accountId?: string; force?: boolean },
): Promise<PerpSyncOutcome> {
  if (!isPerpTradeExchange(exchange)) {
    return { error: 'exchange_not_supported' };
  }
  const resolved = await resolveOptionAccount(
    userId,
    exchange,
    opts?.accountId,
  );
  if ('ok' in resolved) return { error: resolved.error };
  const { row: account, credentials } = resolved;

  const blocked = autoSyncBlockedBy(account, opts?.force);
  if (blocked) return { simulated: account.simulated, error: blocked };

  const running = positionsInflight.get(account.id);
  if (running) {
    if (!opts?.force) return running;
    return queueAfter(queuedPositions, account.id, running, async () => {
      positionsLastAttemptAt.set(account.id, Date.now());
      await claimPositionsWindow(account.id, true);
      return startPositionsFastLane(account, credentials, exchange);
    });
  }

  const last = (
    account.perpsPositionsSyncedAt ?? account.perpsSyncedAt
  )?.getTime();
  const attempted = positionsLastAttemptAt.get(account.id);
  if (
    !opts?.force &&
    attempted &&
    Date.now() - attempted < POSITIONS_MIN_SYNC_INTERVAL_MS
  ) {
    return { syncedAt: last, simulated: account.simulated };
  }
  if (!(await claimPositionsWindow(account.id, opts?.force === true))) {
    return { syncedAt: last, simulated: account.simulated };
  }
  positionsLastAttemptAt.set(account.id, Date.now());
  return startPositionsFastLane(account, credentials, exchange);
}

function startPositionsFastLane(
  account: AccountRow,
  credentials: ExchangeCredentials,
  exchange: PerpTradeExchange,
): Promise<PerpSyncOutcome> {
  const task = runPositionsFastLane(
    account,
    privateClient(exchange, credentials),
    () => void followUpQuantityChange(account, exchange),
  ).finally(() => {
    if (positionsInflight.get(account.id) === task) {
      positionsInflight.delete(account.id);
    }
  });
  if (!positionsInflight.has(account.id)) {
    positionsInflight.set(account.id, task);
  }
  return task;
}

export async function runPositionsFastLane(
  account: AccountRow,
  client: Pick<PrivateTradingClient, 'getPositions' | 'close'>,
  onQuantityChanged?: () => void,
): Promise<PerpSyncOutcome> {
  try {
    const readAt = Date.now();
    const positions = await withTimeout(
      client.getPositions('perp'),
      READ_TIMEOUT_MS,
    );
    const { syncedAt, changed } = await commitPositionSnapshot(
      account,
      positions,
      readAt,
      { tpsl: 'keep' },
    );
    if (changed) onQuantityChanged?.();
    return { syncedAt, simulated: account.simulated };
  } catch (err) {
    console.warn(
      `[perp-sync] positions fast lane failed account=${account.id}: ${errMsg(err)}`,
    );
    noteSyncFailure(account.id, err, false);
    const codes = syncErrorCodes(err);
    return {
      simulated: account.simulated,
      error: codes.error,
      ...(codes.detail ? { errorDetail: codes.detail } : {}),
    };
  } finally {
    await client.close().catch(() => {});
  }
}

async function followUpQuantityChange(
  account: AccountRow,
  exchange: PerpTradeExchange,
): Promise<void> {
  try {
    const outcome = await syncPerpActivity(account.userId, exchange, {
      force: true,
      accountId: account.id,
    });
    if (outcome.error) return;
    const did = await privyDidOf(account.userId);
    if (!did) return;
    await redis.publish(
      `acct:${did}:orders`,
      JSON.stringify({
        accountId: account.id,
        exchange,
        reason: 'position_quantity_changed',
        syncedAt: outcome.syncedAt,
      }),
    );
  } catch (e) {
    console.warn(
      `[perp-sync] follow-up after position change failed account=${account.id}: ${errMsg(e)}`,
    );
  }
}

async function verifyPendingTpsl(
  account: AccountRow,
  client: PrivateTradingClient,
  local: (typeof orders.$inferSelect)[],
): Promise<void> {
  if (!client.getAttachedTpslState) return;
  const pending = local.filter((row) => {
    if (!row.exchangeOrderId) return false;
    const legs = readFrozenTpslLegs(row.raw);
    return !!legs?.some(
      (l) => l.carrier !== 'platform' && l.registered === undefined,
    );
  });
  for (const row of pending) {
    const legs = readFrozenTpslLegs(row.raw);
    if (!legs || !row.exchangeOrderId) continue;
    try {
      const state = await withTimeout(
        client.getAttachedTpslState(
          perpRef(row.exchange, row.symbol),
          row.exchangeOrderId,
        ),
        READ_TIMEOUT_MS,
      );
      const verified = legs.map((l) =>
        l.carrier === 'platform' ||
        l.registered !== undefined ||
        state[l.leg] === undefined
          ? l
          : { ...l, registered: state[l.leg] },
      );
      if (verified.every((l, i) => l.registered === legs[i]?.registered)) {
        continue;
      }
      await db
        .update(orders)
        .set({
          raw: sql`coalesce(${orders.raw}, '{}'::jsonb) || ${JSON.stringify({ tpsl: verified })}::jsonb`,
          updatedAt: new Date(),
        })
        .where(eq(orders.id, row.id));
      const missing = verified.filter((l) => l.registered === false);
      if (missing.length) {
        console.error(
          `[perp-sync] exchange did not register attached tpsl order=${row.id} legs=${missing
            .map((l) => l.leg)
            .join(',')}`,
        );
      }
    } catch (e) {
      console.warn(
        `[perp-sync] tpsl re-verify failed account=${account.id} order=${row.id}: ${errMsg(e)}`,
      );
    }
  }
}

async function reconcileOrders(
  account: AccountRow,
  client: PrivateTradingClient,
  exchangeOpen: Order[],
  readAt: number,
): Promise<void> {
  const local = await db.query.orders.findMany({
    where: and(
      eq(orders.exchangeAccountId, account.id),
      eq(orders.marketType, 'perp'),
      inArray(orders.status, [...OPEN_STATUSES]),
      gte(orders.createdAt, new Date(Date.now() - OPEN_ORDER_MAX_AGE_MS)),
    ),
  });
  if (local.length === 0) return;

  await verifyPendingTpsl(account, client, local);

  const byOrdId = new Map(exchangeOpen.map((o) => [o.orderId, o]));
  const byClOrdId = new Map(
    exchangeOpen
      .filter((o) => o.clientOrderId)
      .map((o) => [o.clientOrderId, o]),
  );

  const staleForFields = patchedSince('orders', account.id, readAt);
  if (staleForFields) {
    console.log(
      `[perp-sync] orders amended after this round's read; not writing fields from the open list account=${account.id}`,
    );
  }

  for (const row of local) {
    const match =
      (row.exchangeOrderId && byOrdId.get(row.exchangeOrderId)) ||
      byClOrdId.get(row.clientOrderId);
    if (match) {
      if (staleForFields) continue;
      const changed =
        row.exchangeOrderId !== match.orderId ||
        row.status !== match.status ||
        row.filledQuantity !== match.filledQuantity ||
        (row.avgFillPrice ?? undefined) !== match.avgFillPrice ||
        (row.price ?? undefined) !== match.price ||
        row.quantity !== match.quantity ||
        (!row.exchangeCreatedAt && !!match.createdTs);
      if (!changed) continue;
      await db
        .update(orders)
        .set({
          exchangeOrderId: match.orderId,
          status: match.status,
          filledQuantity: match.filledQuantity,
          avgFillPrice: match.avgFillPrice ?? null,
          price: match.price ?? row.price,
          quantity: match.quantity,
          ...(row.exchangeCreatedAt || !match.createdTs
            ? {}
            : { exchangeCreatedAt: new Date(match.createdTs) }),
          updatedAt: new Date(),
        })
        .where(eq(orders.id, row.id));
      await notifyOrderFill(row, {
        filledQuantity: match.filledQuantity,
        avgFillPrice: match.avgFillPrice,
        status: match.status,
        filledAt: match.updatedTs,
      });
      continue;
    }

    if (
      !row.exchangeOrderId &&
      Date.now() - row.createdAt.getTime() < RECONCILE_PENDING_GRACE_MS
    ) {
      continue;
    }

    try {
      const final = await withTimeout(
        client.getOrder(
          perpRef(row.exchange, row.symbol),
          row.exchangeOrderId
            ? { orderId: row.exchangeOrderId }
            : { clientOrderId: row.clientOrderId },
        ),
        READ_TIMEOUT_MS,
      );
      await db
        .update(orders)
        .set({
          exchangeOrderId: row.exchangeOrderId ?? final.orderId,
          status: final.status,
          filledQuantity: final.filledQuantity,
          avgFillPrice: final.avgFillPrice ?? null,
          ...(row.exchangeCreatedAt || !final.createdTs
            ? {}
            : { exchangeCreatedAt: new Date(final.createdTs) }),
          updatedAt: new Date(),
        })
        .where(eq(orders.id, row.id));
      await notifyOrderFill(row, {
        filledQuantity: final.filledQuantity,
        avgFillPrice: final.avgFillPrice,
        status: final.status,
        filledAt: final.updatedTs,
      });
    } catch (err) {
      if (err instanceof OrderGoneError) {
        await db
          .update(orders)
          .set({ status: 'canceled', updatedAt: new Date() })
          .where(
            and(
              eq(orders.id, row.id),
              inArray(orders.status, [...OPEN_STATUSES]),
              ...(row.exchangeOrderId ? [] : [isNull(orders.exchangeOrderId)]),
            ),
          );
        console.warn(
          `[perp-sync] order gone, closed as canceled order=${row.id} exOrdId=${row.exchangeOrderId ?? '-'}`,
        );
      } else {
        console.warn(
          `[perp-sync] getOrder failed order=${row.id}: ${errMsg(err)}`,
        );
      }
    }
  }
}

async function syncFills(
  account: AccountRow,
  client: PrivateTradingClient,
  claimOpts: ClaimOpts = {},
  history: readonly Order[] = [],
): Promise<void> {
  const now = Date.now();
  const plan = planFillsWindow({
    exchange: account.exchange,
    now,
    cursorAt: account.perpsFillsCursorAt?.getTime(),
    overlapMs: FILLS_OVERLAP_MS,
  });
  if (!plan) return;

  let list: Fill[];
  try {
    list = await withTimeout(
      client.getFills({ since: plan.since, type: 'perp', deep: plan.deep }),
      plan.deep ? DEEP_READ_TIMEOUT_MS : READ_TIMEOUT_MS,
    );
  } catch (e) {
    console.warn(
      `[perp-sync] fills unavailable account=${account.id}: ${errMsg(e)}`,
    );
    return;
  }

  if (list.length > 0) {
    let rows = await matchFillsToOrders(account, list);
    const seen = await claimOrdersSeenFirstInFills(
      account,
      client,
      rows,
      claimOpts,
      history,
    ).catch((e) => {
      console.warn(
        `[perp-sync] claim from fills failed account=${account.id}: ${errMsg(e)}`,
      );
      return { claimed: 0, modes: new Map<string, 'cross' | 'isolated'>() };
    });
    if (seen.claimed > 0) rows = await matchFillsToOrders(account, list);
    for (const r of rows) {
      const mode = r.exchangeOrderId
        ? seen.modes.get(r.exchangeOrderId)
        : undefined;
      if (r.source === 'external' && !r.marginMode && mode) r.marginMode = mode;
    }
    if (rows.length > 0) {
      await resolveExternalFillMarginModes(account, client, rows);
      await db.insert(fills).values(rows).onConflictDoNothing();
      await repairTerminalOrdersFromFills(
        rows.flatMap((r) => (r.orderId ? [r.orderId] : [])),
      );
    }
  }
  await db
    .update(exchangeAccounts)
    .set({ perpsFillsCursorAt: new Date(now) })
    .where(eq(exchangeAccounts.id, account.id));
}

const UNKNOWN_FILL_ORDER_LOOKUPS = 5;

export async function claimOrdersSeenFirstInFills(
  account: AccountRow,
  client: PrivateTradingClient,
  rows: readonly (typeof fills.$inferInsert)[],
  claimOpts: ClaimOpts = {},
  history: readonly Order[] = [],
): Promise<{ claimed: number; modes: Map<string, 'cross' | 'isolated'> }> {
  const modes = new Map<string, 'cross' | 'isolated'>();
  const external = rows.filter(
    (r) => r.source === 'external' && r.exchangeOrderId,
  );
  if (!external.length) return { claimed: 0, modes };
  const stored = new Set(
    (
      await db
        .select({ id: fills.exchangeFillId })
        .from(fills)
        .where(
          and(
            eq(fills.exchangeAccountId, account.id),
            inArray(
              fills.exchangeFillId,
              external.map((r) => r.exchangeFillId),
            ),
          ),
        )
    ).map((r) => r.id),
  );
  const seen = new Map(history.map((o) => [o.orderId, o]));
  const symbolOf = new Map<string, string>();
  for (const r of external) {
    if (stored.has(r.exchangeFillId)) continue;
    const id = r.exchangeOrderId as string;
    const mode = seen.get(id)?.marginMode;
    if (mode === 'cross' || mode === 'isolated') {
      modes.set(id, mode);
      continue;
    }
    if (!symbolOf.has(id)) symbolOf.set(id, r.symbol);
  }
  if (!symbolOf.size) return { claimed: 0, modes };

  const found: Order[] = [];
  let lookups = 0;
  for (const [orderId, symbol] of symbolOf) {
    if (lookups >= UNKNOWN_FILL_ORDER_LOOKUPS) {
      console.warn(
        `[perp-sync] claim-from-fills lookups capped account=${account.id} left=${symbolOf.size - lookups}`,
      );
      break;
    }
    lookups += 1;
    try {
      const order = await withTimeout(
        client.getOrder(
          { exchange: account.exchange, marketType: 'perp', symbol },
          { orderId },
        ),
        READ_TIMEOUT_MS,
      );
      found.push(order);
      if (order.marginMode === 'cross' || order.marginMode === 'isolated') {
        modes.set(orderId, order.marginMode);
      }
    } catch (e) {
      console.warn(
        `[perp-sync] claim-from-fills lookup failed account=${account.id} order=${orderId}: ${errMsg(e)}`,
      );
    }
  }
  if (!found.length) return { claimed: 0, modes };
  const outcome = await claimFromHistory(account, 'perp', found, {
    ...claimOpts,
    ...(!claimOpts.perpPositionMode &&
    account.perpPositionMode &&
    account.perpPositionModeSince
      ? {
          perpPositionMode: {
            mode: account.perpPositionMode,
            since: account.perpPositionModeSince,
          },
        }
      : {}),
  });
  if (outcome.claimed > 0) {
    console.warn(
      `[audit] perp-sync account=${account.id} claimed ${outcome.claimed} order(s) from fills that arrived before order history`,
    );
  }
  return { claimed: outcome.claimed, modes };
}

const EXTERNAL_FILL_MODE_LOOKUPS = 10;

async function resolveExternalFillMarginModes(
  account: AccountRow,
  client: PrivateTradingClient,
  rows: (typeof fills.$inferInsert)[],
): Promise<void> {
  if (account.exchange !== 'okx') return;
  const pending = rows.filter(
    (r) => r.source === 'external' && !r.marginMode && r.exchangeOrderId,
  );
  if (!pending.length) return;
  const symbols = [...new Set(pending.map((r) => r.symbol))];
  const modeRows = await db
    .select({
      symbol: perpPositions.symbol,
      marginMode: perpPositions.marginMode,
    })
    .from(perpPositions)
    .where(
      and(
        eq(perpPositions.exchangeAccountId, account.id),
        inArray(perpPositions.symbol, symbols),
      ),
    );
  const lotModeRows = await db
    .select({
      symbol: positionLots.symbol,
      marginMode: positionLots.marginMode,
    })
    .from(positionLots)
    .where(
      and(
        eq(positionLots.exchangeAccountId, account.id),
        inArray(positionLots.symbol, symbols),
        gt(sql`${positionLots.remainingQty}::numeric`, 0),
      ),
    );
  const modesBySymbol = new Map<string, Set<string>>();
  for (const m of [...modeRows, ...lotModeRows]) {
    const set = modesBySymbol.get(m.symbol) ?? new Set<string>();
    set.add(m.marginMode);
    modesBySymbol.set(m.symbol, set);
  }
  const dual = pending.filter(
    (r) => (modesBySymbol.get(r.symbol)?.size ?? 0) > 1,
  );
  if (!dual.length) return;
  const byOrder = new Map<string, typeof dual>();
  for (const r of dual) {
    const id = r.exchangeOrderId as string;
    byOrder.set(id, [...(byOrder.get(id) ?? []), r]);
  }
  let lookups = 0;
  for (const [exchangeOrderId, group] of byOrder) {
    if (lookups >= EXTERNAL_FILL_MODE_LOOKUPS) {
      console.warn(
        `[perp-sync] external fill margin-mode lookups capped account=${account.id} left=${byOrder.size - lookups}`,
      );
      break;
    }
    lookups += 1;
    const first = group[0];
    if (!first) continue;
    try {
      const order = await withTimeout(
        client.getOrder(
          {
            exchange: account.exchange,
            marketType: 'perp',
            symbol: first.symbol,
          },
          { orderId: exchangeOrderId },
        ),
        READ_TIMEOUT_MS,
      );
      if (order.marginMode) {
        for (const r of group) r.marginMode = order.marginMode;
      }
    } catch (e) {
      console.warn(
        `[perp-sync] external fill margin-mode lookup failed account=${account.id} order=${exchangeOrderId}: ${errMsg(e)}`,
      );
    }
  }
}

export async function catchUpPerpFills(
  account: AccountRow,
  client: PrivateTradingClient,
): Promise<void> {
  const fresh = await db.query.exchangeAccounts.findFirst({
    where: eq(exchangeAccounts.id, account.id),
  });
  await syncFills(fresh ?? account, client);
  await projectAccountLots(account, { reconcile: false });
}

export function externalFillReduceOnly(
  positionMode: 'one_way' | 'hedge' | null | undefined,
  effect: 'open' | 'close' | undefined,
): boolean | null {
  if (positionMode !== 'hedge' || effect === undefined) return null;
  return effect === 'close';
}

export async function matchFillsToOrders(
  account: AccountRow,
  list: Fill[],
): Promise<(typeof fills.$inferInsert)[]> {
  const exOrderIds = [...new Set(list.map((f) => f.orderId).filter(Boolean))];
  const clOrderIds = [
    ...new Set(
      list.map((f) => f.clientOrderId).filter((v): v is string => !!v),
    ),
  ];
  const conds: SQL[] = [];
  if (exOrderIds.length)
    conds.push(inArray(orders.exchangeOrderId, exOrderIds));
  if (clOrderIds.length) conds.push(inArray(orders.clientOrderId, clOrderIds));

  const localOrders = conds.length
    ? await db.query.orders.findMany({
        where: and(
          eq(orders.exchangeAccountId, account.id),
          eq(orders.marketType, 'perp'),
          conds.length === 1 ? conds[0] : or(...conds),
        ),
        columns: {
          id: true,
          exchangeOrderId: true,
          clientOrderId: true,
          simulated: true,
          reduceOnly: true,
          execKind: true,
          marginMode: true,
        },
      })
    : [];
  const byExId = new Map(
    localOrders.flatMap((o) =>
      o.exchangeOrderId ? [[o.exchangeOrderId, o]] : [],
    ),
  );
  const byClId = new Map(localOrders.map((o) => [o.clientOrderId, o]));

  return list.map((f) => {
    const local =
      byExId.get(f.orderId) ??
      (f.clientOrderId ? byClId.get(f.clientOrderId) : undefined);
    return {
      orderId: local?.id ?? null,
      source: local ? ('hoko' as const) : ('external' as const),
      reduceOnly: local
        ? local.reduceOnly
        : externalFillReduceOnly(account.perpPositionMode, f.effect),
      marginMode: local ? local.marginMode : null,
      userId: account.userId,
      exchangeAccountId: account.id,
      exchange: account.exchange,
      marketType: 'perp' as const,
      symbol: f.ref.symbol,
      side: f.side,
      simulated: local ? local.simulated : account.simulated,
      exchangeFillId: f.fillId,
      exchangeOrderId: f.orderId,
      price: f.price,
      quantity: f.quantity,
      fee: f.fee,
      feeCurrency: f.feeCurrency,
      liquidity: f.liquidity,
      execKind: f.kind ?? local?.execKind ?? null,
      positionEffect: f.effect ?? null,
      exchangeRealizedPnl: f.realizedPnl ?? null,
      exchangeRealizedPnlCcy: f.realizedPnlCurrency ?? null,
      indexPrice: f.indexPrice ?? null,
      ts: new Date(f.ts),
    };
  });
}

export async function spentPlanOrderIdsFor(
  exchangeAccountId: string,
  livePlanOrderIds: ReadonlySet<string>,
): Promise<Set<string>> {
  const prev = await db
    .select({ planOrderId: perpPlanOrders.planOrderId })
    .from(perpPlanOrders)
    .where(eq(perpPlanOrders.exchangeAccountId, exchangeAccountId));
  return new Set(
    prev
      .map((r) => r.planOrderId)
      .filter((id): id is string => Boolean(id) && !livePlanOrderIds.has(id)),
  );
}

async function buildPlanRows(
  account: AccountRow,
  list: Awaited<ReturnType<PrivateTradingClient['getOpenConditionalOrders']>>,
): Promise<(typeof perpPlanOrders.$inferInsert)[] | undefined> {
  if (list.length === 0) return [];
  let ledger: Awaited<ReturnType<typeof resolvePlanLedger>>;
  try {
    ledger = await resolvePlanLedger(account, list);
  } catch (e) {
    console.warn(
      `[perp-sync] plan ledger unavailable account=${account.id}: ${errMsg(e)}`,
    );
    return undefined;
  }
  const claimed = list.flatMap((o) => {
    const entry = ledger.claim(o);
    return entry ? [{ o, entry }] : [];
  });
  const acked = new Map<
    string,
    { clientOrderId: string; planOrderId: string }
  >();
  for (const { o, entry } of claimed) {
    if (!entry.ackUnknown || !o.conditionalOrderId) continue;
    if (!acked.has(entry.clientOrderId)) {
      acked.set(entry.clientOrderId, {
        clientOrderId: entry.clientOrderId,
        planOrderId: o.conditionalOrderId,
      });
    }
  }
  await confirmPlanOrderAcked([...acked.values()]);
  return claimed.map(({ o, entry }) => ({
    userId: account.userId,
    exchangeAccountId: account.id,
    exchange: account.exchange,
    symbol: o.ref.symbol,
    planOrderId: o.conditionalOrderId,
    clientOrderId: o.clientOrderId || entry.clientOrderId,
    simulated: account.simulated,
    data: toPerpPlanOrder(account.exchange, o, entry),
    exchangeCreatedAt: o.createdTs ? new Date(o.createdTs) : null,
  }));
}

function positionKey(symbol: string, side: 'long' | 'short'): string {
  return `${symbol}|${side}`;
}

export function matchPositionTpsl(
  positions: Position[],
  groups: PositionTpsl[],
): Map<string, PositionTpslLeg[] | null> {
  const counts = new Map<string, number>();
  for (const p of positions) {
    const k = positionKey(p.ref.symbol, p.side);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const bySymbol = new Map<string, Position[]>();
  for (const p of positions) {
    const list = bySymbol.get(p.ref.symbol);
    if (list) list.push(p);
    else bySymbol.set(p.ref.symbol, [p]);
  }

  const out = new Map<string, PositionTpslLeg[] | null>();
  for (const p of positions) {
    out.set(
      positionKey(p.ref.symbol, p.side),
      counts.get(positionKey(p.ref.symbol, p.side)) === 1 ? [] : null,
    );
  }

  for (const g of groups) {
    let key: string | undefined;
    if (g.positionSide) {
      key = positionKey(g.symbol, g.positionSide);
    } else {
      const candidates = bySymbol.get(g.symbol) ?? [];
      if (candidates.length === 1) {
        const only = candidates[0] as Position;
        key = positionKey(only.ref.symbol, only.side);
      } else {
        for (const c of candidates)
          out.set(positionKey(c.ref.symbol, c.side), null);
        continue;
      }
    }
    const existing = out.get(key);
    if (existing === undefined) continue;
    if (existing === null) continue;
    existing.push(...g.legs);
  }
  return out;
}

export function triggeredTpslByPosition(
  open: readonly Order[],
  localExIds: ReadonlySet<string>,
): Map<string, TriggeredTpslOrder[]> {
  const out = new Map<string, TriggeredTpslOrder[]>();
  for (const o of open) {
    if (o.kind !== 'trigger' || !o.triggerLeg || !o.reduceOnly) continue;
    if (o.status !== 'open' && o.status !== 'partiallyFilled') continue;
    if (localExIds.has(o.orderId)) continue;
    const key = positionKey(o.ref.symbol, o.side === 'sell' ? 'long' : 'short');
    const list = out.get(key) ?? [];
    list.push({
      leg: o.triggerLeg === 'tp' ? 'takeProfit' : 'stopLoss',
      orderId: o.orderId,
      ...(o.price ? { price: o.price } : {}),
      quantity: o.quantity,
      filledQuantity: o.filledQuantity,
      ...(o.createdTs ? { createdTs: o.createdTs } : {}),
    });
    out.set(key, list);
  }
  return out;
}

async function localExchangeOrderIds(
  accountId: string,
  open: readonly Order[],
): Promise<Set<string>> {
  const ids = open
    .filter((o) => o.kind === 'trigger' && o.triggerLeg && o.reduceOnly)
    .map((o) => o.orderId);
  if (!ids.length) return new Set();
  const rows = await db
    .select({ id: orders.exchangeOrderId })
    .from(orders)
    .where(
      and(
        eq(orders.exchangeAccountId, accountId),
        inArray(orders.exchangeOrderId, ids),
      ),
    );
  return new Set(rows.flatMap((r) => (r.id ? [r.id] : [])));
}

function accountsMeta(accounts: AccountRow[]) {
  return accountsMetaOf(accounts, 'perp');
}

function syncIfStale(userId: string, accounts: AccountRow[]): void {
  const targets = accounts.filter((a) => isSyncable(a.exchange));
  const warn = (e: unknown) =>
    console.warn(`[perp-sync] background sync failed: ${errMsg(e)}`);
  if (targets.length === 0) {
    if (accounts.length === 0) {
      admitReadTriggeredSync('perp', () =>
        syncPerpActivity(userId, 'okx'),
      )?.catch(warn);
    }
    return;
  }
  for (const account of targets) {
    const last = account.perpsSyncedAt?.getTime();
    if (last && Date.now() - last < STALE_AFTER_MS) continue;
    admitStaleReadSync('perp', account.id, readThrottle, () =>
      syncPerpActivity(userId, account.exchange, {
        accountId: account.id,
      }),
    )?.catch(warn);
  }
}

async function syncPositionsIfStale(
  userId: string,
  accounts: AccountRow[],
): Promise<Map<string, number>> {
  const fresh = new Map<string, number>();
  const targets = accounts.filter((a) => {
    if (!isSyncable(a.exchange)) return false;
    const last = (a.perpsPositionsSyncedAt ?? a.perpsSyncedAt)?.getTime();
    return !(last && Date.now() - last < POSITIONS_STALE_AFTER_MS);
  });
  await Promise.all(
    targets.map(async (a) => {
      const admitted = admitPositionsFastLane(() =>
        syncPerpPositions(userId, a.exchange, { accountId: a.id }),
      );
      if (!admitted) return;
      const r = await admitted.catch(
        (e): PerpSyncOutcome => ({ error: errMsg(e) }),
      );
      if (r.syncedAt !== undefined) fresh.set(a.id, r.syncedAt);
    }),
  );
  return fresh;
}

async function softWait(p: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const settled = await Promise.race([
    p.then(
      () => true,
      () => true,
    ),
    new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), ms);
    }),
  ]);
  if (timer) clearTimeout(timer);
  return settled;
}

function positionsSyncedAt(
  accounts: AccountRow[],
  fresh: Map<string, number>,
): number | undefined {
  const targets = accounts.filter((a) => isSyncable(a.exchange));
  if (targets.length === 0) return undefined;
  const ats = targets.map(
    (a) =>
      fresh.get(a.id) ??
      (a.perpsPositionsSyncedAt ?? a.perpsSyncedAt)?.getTime(),
  );
  if (ats.some((t) => t === undefined)) return undefined;
  return Math.min(...(ats as number[]));
}

export async function platformTpslByPosition(
  userId: string,
  accountIds: string[],
): Promise<Map<string, NonNullable<PerpPanelPosition['platformTpsl']>>> {
  return (await platformTpslLegsByPosition(userId, accountIds)).protecting;
}

type PlatformTpslItem = NonNullable<PerpPanelPosition['platformTpsl']>[number];
type PlatformTpslAwaitingItem = NonNullable<
  PerpPanelPosition['platformTpslAwaiting']
>[number];
type PlatformBackstopItem = NonNullable<
  PerpPanelPosition['platformBackstops']
>[number];

export function platformLegProtectsNow(leg: {
  status: string;
  sourceFilled: number | undefined;
  hasSource: boolean;
}): boolean {
  if (leg.status !== 'pending') return true;
  return leg.hasSource && (leg.sourceFilled ?? 0) > 0;
}

export async function platformTpslLegsByPosition(
  userId: string,
  accountIds: string[],
): Promise<{
  protecting: Map<string, PlatformTpslItem[]>;
  awaiting: Map<string, PlatformTpslAwaitingItem[]>;
  backstops: Map<string, PlatformBackstopItem[]>;
}> {
  const protecting = new Map<string, PlatformTpslItem[]>();
  const awaiting = new Map<string, PlatformTpslAwaitingItem[]>();
  const backstops = new Map<string, PlatformBackstopItem[]>();
  if (accountIds.length === 0) return { protecting, awaiting, backstops };
  const legRows = await db.query.conditionalOrders.findMany({
    where: and(
      eq(conditionalOrders.userId, userId),
      inArray(conditionalOrders.exchangeAccountId, accountIds),
      eq(conditionalOrders.marketType, 'perp'),
      inArray(conditionalOrders.kind, ['tp', 'sl']),
      inArray(conditionalOrders.status, LIVE_LEG_STATUSES),
    ),
    columns: {
      id: true,
      exchangeAccountId: true,
      symbol: true,
      kind: true,
      status: true,
      sourceOrderId: true,
      planRequestId: true,
      spec: true,
      state: true,
    },
  });
  const pending = legRows.filter((l) => l.status === 'pending');
  const sourceIds = [
    ...new Set(
      pending.flatMap((l) => (l.sourceOrderId ? [l.sourceOrderId] : [])),
    ),
  ];
  const planIds = [
    ...new Set(
      pending.flatMap((l) =>
        !l.sourceOrderId && l.planRequestId ? [l.planRequestId] : [],
      ),
    ),
  ];
  const [sources, plans] = await Promise.all([
    sourceIds.length
      ? db.query.orders.findMany({
          where: inArray(orders.id, sourceIds),
          columns: {
            id: true,
            side: true,
            type: true,
            price: true,
            quantity: true,
            filledQuantity: true,
          },
        })
      : [],
    planIds.length
      ? db.query.perpPlanOrderRequests.findMany({
          where: inArray(perpPlanOrderRequests.id, planIds),
          columns: { id: true, request: true },
        })
      : [],
  ]);
  const sourceOf = new Map(sources.map((o) => [o.id, o]));
  const planOf = new Map(plans.map((p) => [p.id, p]));

  const protectingBy = new Map<string, ModeEntry<PlatformTpslItem>[]>();
  const awaitingBy = new Map<string, ModeEntry<PlatformTpslAwaitingItem>[]>();
  const backstopsBy = new Map<string, ModeEntry<PlatformBackstopItem>[]>();
  for (const legRow of legRows) {
    const spec = legRow.spec as
      | (TriggerLineSpec & {
          positionSide?: 'long' | 'short';
          marginMode?: 'cross' | 'isolated';
        })
      | null;
    if (!spec) continue;
    const state = legRow.state as TriggerLineState | null;
    if (isBreakevenBackstop(spec)) {
      const src = legRow.sourceOrderId
        ? sourceOf.get(legRow.sourceOrderId)
        : undefined;
      if (
        platformLegProtectsNow({
          status: legRow.status,
          hasSource: !!legRow.sourceOrderId,
          sourceFilled: src ? Number(src.filledQuantity) : undefined,
        })
      ) {
        const effective = legEffectiveTriggerPrice(spec, state);
        const key = platformTpslKey(
          legRow.exchangeAccountId,
          legRow.symbol,
          spec.positionSide ?? 'long',
        );
        const list = backstopsBy.get(key) ?? [];
        list.push({
          item: {
            conditionalId: legRow.id,
            ...(effective ? { effectiveTriggerPrice: effective } : {}),
          },
          ...(spec.marginMode ? { marginMode: spec.marginMode } : {}),
        });
        backstopsBy.set(key, list);
      }
      continue;
    }
    const triggerPrice = spec.trailing
      ? legActivationPrice(spec)
      : spec.trigger?.price;
    if (!triggerPrice) continue;
    const effective = spec.trailing
      ? legBreakevenFloor(state)
      : legEffectiveTriggerPrice(spec, state);
    const effectiveOut =
      effective && (spec.trailing || effective !== triggerPrice)
        ? { effectiveTriggerPrice: effective }
        : {};
    const key = platformTpslKey(
      legRow.exchangeAccountId,
      legRow.symbol,
      spec.positionSide ?? 'long',
    );
    const floor =
      legRow.kind === 'sl' && !spec.trailing
        ? legBreakevenFloor(state)
        : undefined;
    const item: PlatformTpslItem = {
      leg: legRow.kind === 'tp' ? 'takeProfit' : 'stopLoss',
      triggerPrice,
      ...(spec.trailing ? { trailing: true } : {}),
      ...effectiveOut,
      ...(floor !== undefined && Number(floor) > 0
        ? { breakevenFloorPrice: floor }
        : {}),
      conditionalId: legRow.id,
    };
    const mode = spec.marginMode ? { marginMode: spec.marginMode } : {};
    const src = legRow.sourceOrderId
      ? sourceOf.get(legRow.sourceOrderId)
      : undefined;
    if (
      platformLegProtectsNow({
        status: legRow.status,
        hasSource: !!legRow.sourceOrderId,
        sourceFilled: src ? Number(src.filledQuantity) : undefined,
      })
    ) {
      const list = protectingBy.get(key) ?? [];
      list.push({ item, ...mode });
      protectingBy.set(key, list);
      continue;
    }
    const list = awaitingBy.get(key) ?? [];
    list.push({
      item: {
        ...item,
        awaiting: awaitingSourceOf(
          src,
          legRow.planRequestId ? planOf.get(legRow.planRequestId) : undefined,
        ),
      },
      ...mode,
    });
    awaitingBy.set(key, list);
  }
  fanOutByMarginMode(protectingBy, protecting);
  fanOutByMarginMode(awaitingBy, awaiting);
  fanOutByMarginMode(backstopsBy, backstops);
  return { protecting, awaiting, backstops };
}

type ModeEntry<T> = { item: T; marginMode?: 'cross' | 'isolated' };

function fanOutByMarginMode<T>(
  by: Map<string, ModeEntry<T>[]>,
  out: Map<string, T[]>,
): void {
  for (const [key, entries] of by) {
    out.set(
      key,
      entries.map((e) => e.item),
    );
    for (const m of ['cross', 'isolated'] as const) {
      out.set(
        `${key}:${m}`,
        entries
          .filter((e) => e.marginMode === undefined || e.marginMode === m)
          .map((e) => e.item),
      );
    }
  }
}

function awaitingSourceOf(
  src:
    | {
        side: 'buy' | 'sell';
        type: 'market' | 'limit';
        price: string | null;
        quantity: string;
      }
    | undefined,
  plan: { request: unknown } | undefined,
): PlatformTpslAwaitingItem['awaiting'] {
  if (src) {
    return {
      kind: 'order',
      side: src.side,
      ...(src.type === 'limit' && src.price ? { price: src.price } : {}),
      quantity: src.quantity,
    };
  }
  const req = (plan?.request ?? {}) as {
    side?: 'buy' | 'sell';
    triggerPrice?: string;
    triggerDirection?: 'risesTo' | 'fallsTo';
    quantity?: string;
  };
  return {
    kind: 'plan',
    ...(req.side ? { side: req.side } : {}),
    ...(req.triggerPrice ? { triggerPrice: req.triggerPrice } : {}),
    ...(req.triggerDirection ? { triggerDirection: req.triggerDirection } : {}),
    ...(req.quantity ? { quantity: req.quantity } : {}),
  };
}

export function platformTpslKey(
  accountId: string,
  symbol: string,
  positionSide: 'long' | 'short',
  marginMode?: 'cross' | 'isolated',
): string {
  const base = `${accountId}:${symbol}:${positionSide}`;
  return marginMode ? `${base}:${marginMode}` : base;
}

export function planLegsFor(
  legs:
    | {
        planOrderId: string;
        triggerPrice: string;
        positionSide: 'long' | 'short';
      }[]
    | undefined,
  position: Position,
): NonNullable<PerpPanelPosition['planTpsl']> {
  if (!legs?.length) return [];
  const mark = Number(position.markPrice);
  const entry = Number(position.entryPrice);
  const ref =
    Number.isFinite(mark) && mark > 0
      ? mark
      : Number.isFinite(entry) && entry > 0
        ? entry
        : undefined;
  return legs.map((l) => ({
    leg:
      ref !== undefined
        ? Number(l.triggerPrice) > ref === (l.positionSide === 'long')
          ? ('takeProfit' as const)
          : ('stopLoss' as const)
        : ('stopLoss' as const),
    triggerPrice: l.triggerPrice,
    planOrderId: l.planOrderId,
  }));
}

export async function planTpslByPosition(
  userId: string,
  accountIds: string[],
): Promise<
  Map<
    string,
    {
      planOrderId: string;
      triggerPrice: string;
      positionSide: 'long' | 'short';
    }[]
  >
> {
  const out = new Map<
    string,
    {
      planOrderId: string;
      triggerPrice: string;
      positionSide: 'long' | 'short';
    }[]
  >();
  if (accountIds.length === 0) return out;
  const rows = await db.query.perpPlanOrders.findMany({
    where: and(
      eq(perpPlanOrders.userId, userId),
      inArray(perpPlanOrders.exchangeAccountId, accountIds),
    ),
    columns: { exchangeAccountId: true, symbol: true, data: true },
  });
  for (const r of rows) {
    const d = r.data;
    if (d.reduceOnly !== true || !d.side) continue;
    const positionSide =
      d.side === 'sell' ? ('long' as const) : ('short' as const);
    const key = `${r.exchangeAccountId}:${r.symbol}:${positionSide}`;
    const list = out.get(key) ?? [];
    list.push({
      planOrderId: d.planOrderId,
      triggerPrice: d.triggerPrice,
      positionSide,
    });
    out.set(key, list);
  }
  return out;
}

async function attributeTpslLegs(
  userId: string,
  rows: { tpsl: PositionTpslLeg[] | null }[],
): Promise<Map<string, string>> {
  const ids = [
    ...new Set(
      rows.flatMap((r) =>
        (r.tpsl ?? [])
          .map((l) => l.clientOrderId)
          .filter((v): v is string => Boolean(v)),
      ),
    ),
  ];
  if (ids.length === 0) return new Map();
  const found = await db.query.orders.findMany({
    where: and(eq(orders.userId, userId), inArray(orders.clientOrderId, ids)),
    columns: { id: true, clientOrderId: true },
  });
  return new Map(found.map((o) => [o.clientOrderId, o.id]));
}

export async function listLocalPerpPositions(
  userId: string,
): Promise<PerpPositionsResult> {
  const clock = segmentClock();
  const result = await readLocalPerpPositions(userId, clock);
  const total = clock.total();
  if (total > POSITIONS_SLOW_READ_MS) {
    console.warn(
      `[perp-positions] slow read ${total}ms rows=${result.positions.length} ${clock.summary()}`,
    );
  }
  return result;
}

async function readLocalPerpPositions(
  userId: string,
  clock: ReturnType<typeof segmentClock>,
): Promise<PerpPositionsResult> {
  const accounts = await findActiveAccounts(userId);
  clock.lap('accounts');
  const meta = accountsMeta(accounts);
  if (meta.error) return { positions: [], ...meta };
  syncIfStale(userId, accounts);
  const fresh = new Map<string, number>();
  const settled = await softWait(
    syncPositionsIfStale(userId, accounts).then((m) => {
      for (const [k, v] of m) fresh.set(k, v);
    }),
    POSITIONS_SOFT_WAIT_MS,
  );
  clock.lap('softWait', settled ? 'settled' : 'timeout');
  const rows = await db.query.perpPositions.findMany({
    where: and(
      eq(perpPositions.userId, userId),
      inArray(
        perpPositions.exchangeAccountId,
        accounts.map((a) => a.id),
      ),
    ),
    orderBy: (t, { asc }) => [
      asc(t.symbol),
      asc(t.side),
      asc(t.marginMode),
      asc(t.exchangeAccountId),
    ],
  });
  clock.lap('snapshot');
  const bySimulated = new Map(accounts.map((a) => [a.id, a.simulated]));
  const sourceOf = await attributeTpslLegs(userId, rows);
  clock.lap('attribute');
  const [platformLegs, planOf, noteOf] = rows.length
    ? await Promise.all([
        clock.time(
          'platformLegs',
          platformTpslLegsByPosition(
            userId,
            accounts.map((a) => a.id),
          ),
        ),
        clock.time(
          'planLegs',
          planTpslByPosition(
            userId,
            accounts.map((a) => a.id),
          ),
        ),
        clock.time(
          'notes',
          openPositionNotesSafe(
            userId,
            'perp',
            accounts.map((a) => a.id),
          ),
        ),
      ])
    : [
        {
          protecting: new Map<
            string,
            NonNullable<PerpPanelPosition['platformTpsl']>
          >(),
          awaiting: new Map<
            string,
            NonNullable<PerpPanelPosition['platformTpslAwaiting']>
          >(),
          backstops: new Map<
            string,
            NonNullable<PerpPanelPosition['platformBackstops']>
          >(),
        },
        new Map<
          string,
          {
            planOrderId: string;
            triggerPrice: string;
            positionSide: 'long' | 'short';
          }[]
        >(),
        new Map<string, OpenPositionNotes>(),
      ];
  clock.lap('legs');
  return {
    positions: rows.map((r) => {
      const p = r.data as Position;
      const key = `${r.exchangeAccountId}:${r.symbol}:${p.side}`;
      const legKey = platformTpslKey(
        r.exchangeAccountId,
        r.symbol,
        p.side,
        p.marginMode,
      );
      const platformTpsl = platformLegs.protecting.get(legKey);
      const platformTpslAwaiting = platformLegs.awaiting.get(legKey);
      const platformBackstops = platformLegs.backstops.get(legKey);
      const planTpsl = planLegsFor(planOf.get(key), p);
      return {
        ...p,
        accountId: r.exchangeAccountId,
        simulated: bySimulated.get(r.exchangeAccountId) ?? false,
        ...(r.tpsl
          ? {
              tpsl: r.tpsl.map((l) => {
                const src = l.clientOrderId
                  ? sourceOf.get(l.clientOrderId)
                  : undefined;
                return src ? { ...l, sourceOrderId: src } : l;
              }),
            }
          : {}),
        ...(r.triggeredTpsl?.length ? { triggeredTpsl: r.triggeredTpsl } : {}),
        ...(platformTpsl?.length ? { platformTpsl } : {}),
        ...(platformTpslAwaiting?.length ? { platformTpslAwaiting } : {}),
        ...(platformBackstops?.length ? { platformBackstops } : {}),
        ...(planTpsl.length ? { planTpsl } : {}),
        ...positionNoteFieldsFor(
          noteOf,
          r.exchangeAccountId,
          r.symbol,
          p.side,
          p.marginMode,
        ),
      };
    }),
    ...meta,
    ...(() => {
      const at = positionsSyncedAt(accounts, fresh);
      return at !== undefined ? { syncedAt: at } : {};
    })(),
  };
}

export async function listPerpChartFills(
  userId: string,
  exchange: ExchangeId,
  opts: {
    accountId?: string | undefined;
    symbol?: string | undefined;
    sinceTs?: number | undefined;
  } = {},
): Promise<PerpFillsResult> {
  if (!isPerpTradeExchange(exchange)) {
    return { fills: [], error: 'exchange_not_supported' };
  }
  const accounts = await findActiveAccounts(userId);
  const meta = accountsMeta(accounts);
  if (meta.error) return { fills: [], error: meta.error };
  syncIfStale(userId, accounts);

  const now = Date.now();
  const since = Math.max(
    fillsFloor(exchange, now),
    opts.sinceTs && opts.sinceTs > 0
      ? opts.sinceTs
      : now - CHART_FILLS_WINDOW_MS,
  );
  const rows = await db
    .select()
    .from(fills)
    .where(
      and(
        eq(fills.userId, userId),
        eq(fills.marketType, 'perp'),
        eq(fills.exchange, exchange),
        eq(fills.source, 'hoko'),
        gte(fills.ts, new Date(since)),
        ...(opts.symbol ? [eq(fills.symbol, opts.symbol)] : []),
        ...(opts.accountId
          ? [eq(fills.exchangeAccountId, opts.accountId)]
          : []),
      ),
    )
    .orderBy(desc(fills.ts))
    .limit(CHART_FILLS_MAX_ROWS + 1);
  const truncated = rows.length > CHART_FILLS_MAX_ROWS;
  if (truncated) rows.length = CHART_FILLS_MAX_ROWS;
  const everFilled =
    rows.length > 0 ||
    (
      await db
        .select({ one: sql<number>`1` })
        .from(fills)
        .where(
          and(
            eq(fills.userId, userId),
            eq(fills.marketType, 'perp'),
            eq(fills.exchange, exchange),
            eq(fills.source, 'hoko'),
            ...(opts.symbol ? [eq(fills.symbol, opts.symbol)] : []),
            ...(opts.accountId
              ? [eq(fills.exchangeAccountId, opts.accountId)]
              : []),
          ),
        )
        .limit(1)
    ).length > 0;

  return {
    fills: rows.map((r) => ({
      ref: perpRef(r.exchange, r.symbol),
      fillId: r.exchangeFillId,
      orderId: r.exchangeOrderId ?? '',
      side: r.side,
      price: r.price,
      quantity: r.quantity,
      fee: r.fee,
      feeCurrency: r.feeCurrency,
      liquidity: r.liquidity,
      ts: r.ts.getTime(),
      ...(r.positionEffect
        ? { effect: r.positionEffect as Fill['effect'] }
        : {}),
    })),
    ...(truncated ? { truncated: true } : {}),
    everFilled,
    ...(meta.simulated !== undefined ? { simulated: meta.simulated } : {}),
  };
}

export async function syncAllPerpActivity(
  userId: string,
): Promise<PerpSyncOutcome> {
  const accounts = await findActiveAccounts(userId);
  const targets = accounts.filter((a) => isSyncable(a.exchange));
  if (targets.length === 0) {
    if (accounts.length === 0) {
      return syncPerpActivity(userId, 'okx', { force: true });
    }
    return {
      simulated: accounts.every((a) => a.simulated),
      error: 'exchange_not_supported',
    };
  }
  const results = await Promise.all(
    targets.map((a) =>
      syncPerpActivity(userId, a.exchange, {
        force: true,
        accountId: a.id,
      }),
    ),
  );
  const failed = results.find((r) => r.error);
  const syncedAts = results.map((r) => r.syncedAt);
  const allSynced = syncedAts.every((t) => t !== undefined);
  return {
    simulated: accounts.every((a) => a.simulated),
    ...(allSynced ? { syncedAt: Math.min(...(syncedAts as number[])) } : {}),
    ...(failed?.error ? { error: failed.error } : {}),
    ...(failed?.errorDetail ? { errorDetail: failed.errorDetail } : {}),
  };
}

async function closeStaleOpenOrders(): Promise<void> {
  const cutoff = new Date(Date.now() - OPEN_ORDER_MAX_AGE_MS);
  const closed = await db
    .update(orders)
    .set({
      status: 'canceled',
      rejectReason: 'stale_beyond_lookup_window',
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(orders.marketType, 'perp'),
        inArray(orders.status, [...OPEN_STATUSES]),
        lt(orders.createdAt, cutoff),
      ),
    )
    .returning({ id: orders.id });
  if (closed.length) {
    console.warn(
      `[perp-sync] closed ${closed.length} stale open order(s) beyond ${OPEN_ORDER_MAX_AGE_MS}ms lookup window (local close-out, not an exchange fact)`,
    );
  }
}

let scheduledPassRunning = false;
let schedulerTimer: ReturnType<typeof setInterval> | undefined;
let scheduledPass: Promise<unknown> | undefined;

const SCHEDULER_LOCK_KEY = 'lock:perp-sync:scheduler';
const SCHEDULER_LOCK_TTL_MS = SCHEDULED_SYNC_INTERVAL_MS * 2;

const schedulerMetrics = createSchedulerMetrics({
  scheduler: 'perp',
  tag: '[perp-sync]',
  exchanges: PERP_TRADE_EXCHANGES,
  intervalMs: SCHEDULED_SYNC_INTERVAL_MS,
  concurrency: SCHEDULED_SYNC_CONCURRENCY,
  triggeredSkips: () => {
    const c = triggeredSyncSkipCounts();
    return {
      triggered_sync_skips: c.perp,
      triggered_positions_skips: c.perpPositions,
    };
  },
});

async function runScheduledPass(pass: PassRecorder): Promise<void> {
  await closeStaleOpenOrders();
  const targets = await scheduledSyncTargets();
  pass.targetsDone();

  await runPool(targets, SCHEDULED_SYNC_CONCURRENCY, async (t) => {
    const startedAt = performance.now();
    const calledAt = Date.now();
    const r = await syncPerpActivity(t.userId, t.exchange, {
      accountId: t.accountId,
      background: true,
    }).catch((e) => {
      console.warn(
        `[perp-sync] scheduled sync account=${t.accountId} threw: ${errMsg(e)}`,
      );
      return null;
    });
    pass.record({
      exchange: t.exchange,
      ms: performance.now() - startedAt,
      outcome: classifyAccountSync(r, calledAt),
    });
    if (r?.error) {
      warnLocal(
        `[perp-sync] scheduled sync account=${t.accountId} error=${r.error}`,
      );
    }
  });
}

export interface ScheduledSyncTarget {
  userId: string;
  accountId: string;
  exchange: ExchangeId;
}

export async function scheduledSyncTargets(): Promise<ScheduledSyncTarget[]> {
  const [byOpenOrder, byPosition, byPlanOrder, byPlanLeg] = await Promise.all([
    db
      .selectDistinct({
        userId: orders.userId,
        accountId: orders.exchangeAccountId,
        exchange: orders.exchange,
      })
      .from(orders)
      .where(
        and(
          inArray(orders.exchange, [...PERP_TRADE_EXCHANGES]),
          eq(orders.marketType, 'perp'),
          inArray(orders.status, [...OPEN_STATUSES]),
          gte(orders.createdAt, new Date(Date.now() - OPEN_ORDER_MAX_AGE_MS)),
        ),
      ),
    db
      .selectDistinct({
        userId: perpPositions.userId,
        accountId: perpPositions.exchangeAccountId,
        exchange: perpPositions.exchange,
      })
      .from(perpPositions)
      .innerJoin(
        exchangeAccounts,
        eq(perpPositions.exchangeAccountId, exchangeAccounts.id),
      )
      .where(
        and(
          inArray(perpPositions.exchange, [...PERP_TRADE_EXCHANGES]),
          eq(exchangeAccounts.status, 'active'),
          isNull(exchangeAccounts.unboundAt),
        ),
      ),
    db
      .selectDistinct({
        userId: perpPlanOrders.userId,
        accountId: perpPlanOrders.exchangeAccountId,
        exchange: perpPlanOrders.exchange,
      })
      .from(perpPlanOrders)
      .innerJoin(
        exchangeAccounts,
        eq(perpPlanOrders.exchangeAccountId, exchangeAccounts.id),
      )
      .where(
        and(
          inArray(perpPlanOrders.exchange, [...PERP_TRADE_EXCHANGES]),
          eq(exchangeAccounts.status, 'active'),
          isNull(exchangeAccounts.unboundAt),
        ),
      ),
    db
      .selectDistinct({
        userId: conditionalOrders.userId,
        accountId: conditionalOrders.exchangeAccountId,
        exchange: conditionalOrders.exchange,
      })
      .from(conditionalOrders)
      .innerJoin(
        exchangeAccounts,
        eq(conditionalOrders.exchangeAccountId, exchangeAccounts.id),
      )
      .where(
        and(
          isNotNull(conditionalOrders.planRequestId),
          inArray(conditionalOrders.status, [...LIVE_LEG_STATUSES]),
          inArray(conditionalOrders.exchange, [...PERP_TRADE_EXCHANGES]),
          eq(exchangeAccounts.status, 'active'),
          isNull(exchangeAccounts.unboundAt),
        ),
      ),
  ]);

  return [
    ...new Map(
      [...byOpenOrder, ...byPosition, ...byPlanOrder, ...byPlanLeg].map((t) => [
        t.accountId,
        t,
      ]),
    ).values(),
  ];
}

export function startPerpActivityScheduler(): void {
  schedulerTimer = setInterval(() => {
    if (scheduledPassRunning) {
      schedulerMetrics.noteSkippedTick();
      console.warn(
        '[perp-sync] previous scheduled pass still running, skipping this tick',
      );
      return;
    }
    scheduledPassRunning = true;
    scheduledPass = withLock(SCHEDULER_LOCK_KEY, SCHEDULER_LOCK_TTL_MS, () =>
      schedulerMetrics.measurePass(runScheduledPass),
    )
      .catch((e) => {
        console.warn(`[perp-sync] scheduled pass failed: ${errMsg(e)}`);
      })
      .finally(() => {
        scheduledPassRunning = false;
        scheduledPass = undefined;
      });
  }, SCHEDULED_SYNC_INTERVAL_MS);
  console.log(
    `[perp-sync] scheduler started interval=${SCHEDULED_SYNC_INTERVAL_MS}ms concurrency=${SCHEDULED_SYNC_CONCURRENCY}`,
  );
}

export async function stopPerpActivityScheduler(
  deadlineMs = 10_000,
): Promise<void> {
  if (schedulerTimer) clearInterval(schedulerTimer);
  schedulerTimer = undefined;
  const deadline = Date.now() + deadlineMs;
  while (Date.now() < deadline) {
    const pending: Promise<unknown>[] = [...inflight.values()];
    if (scheduledPass) pending.push(scheduledPass);
    if (pending.length === 0) return;
    await Promise.race([
      Promise.allSettled(pending),
      new Promise((resolve) =>
        setTimeout(resolve, Math.max(0, deadline - Date.now())),
      ),
    ]);
  }
  if (inflight.size > 0 || scheduledPass) {
    console.warn(
      `[perp-sync] drain timed out, ${inflight.size} sync(s) still in flight`,
    );
  }
}
