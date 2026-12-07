import { schema } from '@hoko/db';
import {
  type ExchangeCredentials,
  getAdapter,
  OrderGoneError,
} from '@hoko/exchange-adapters';
import type {
  ConditionalSpec,
  ExchangeId,
  Fill,
  InstrumentRef,
  OptionPanelPosition,
  OptionPanelTpslSummary,
  OptionTriggerPriceSource,
  Order,
  PerpFixedRule,
  Position,
  RulesSideShape,
  StoredOptionStrategyRead,
  TpslRule,
} from '@hoko/schemas';
import {
  breakevenBackstopArmed,
  isBreakevenBackstop,
  isPremiumAxisSource,
  legActivationPrice,
  legBreakevenFloor,
  legEffectiveTriggerPrice,
  optionRuleListVerdict,
  type TriggerLineSpec,
  type TriggerLineState,
} from '@hoko/schemas';
import { warnLocal, warnUnlessReported } from '@hoko/telemetry';
import {
  type CoverageOrderInput,
  type CoveragePositionLegInput,
  childOrdersForLegs,
  childOrdersForSymbol,
  closedSoFarForLegs,
  computeCoverage,
  isProtectable,
  protectableOrderSql,
} from '@hoko/tpsl-domain';
import {
  and,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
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
  isOptionSyncable as isSyncable,
  lastOptionSyncError as lastSyncError,
  OPTION_SYNC_EXCHANGES,
} from './activity-meta';
import { claimExchangeOrders } from './claim-orders';
import { db } from './db';
import { decimalString as decStr } from './decimal';
import { planFillsWindow } from './history-window';
import { withLock } from './lock';
import { notifyOrderFill } from './notify-events';
import {
  isOptionTradeExchange,
  OPEN_STATUSES,
  type OptionTradeExchange,
  optionAdapterConfig,
  optionLotBaseQty,
  resolveOptionAccount,
} from './option-order';
import { syncOptionSettlements } from './option-settlements';
import { loadLedgerPosition, projectAccountLots } from './position-lots';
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
  admitReadTriggeredSync,
  admitStaleReadSync,
  type ReadSyncThrottle,
  triggeredSyncSkipCounts,
} from './sync-trigger-gate';
import { repairTerminalOrdersFromFills } from './terminal-order-fill-repair';
import {
  type OpenPositionNotes,
  openPositionNotesSafe,
  positionNoteFieldsFor,
} from './trade-notes';
import { inAccountContext } from './user-identity';

const {
  conditionalOrders,
  exchangeAccounts,
  fills,
  orders,
  optionPositions,
  positionLots,
  tpslTemplates,
} = schema;

const MIN_SYNC_INTERVAL_MS = 10_000;

const STALE_AFTER_MS = 20_000;

const SCHEDULED_SYNC_INTERVAL_MS = 60_000;

const SCHEDULED_SYNC_CONCURRENCY = 6;

const OPEN_ORDER_MAX_AGE_MS = 7 * 86_400_000;

const ACK_GRACE_MS = 60_000;

const FILLS_OVERLAP_MS = 5 * 60_000;

const DEEP_READ_TIMEOUT_MS = 30_000;

export function withinAckGrace(
  row: { exchangeOrderId: string | null; createdAt: Date },
  now: number,
): boolean {
  return !row.exchangeOrderId && now - row.createdAt.getTime() < ACK_GRACE_MS;
}

export interface OptionSyncOutcome {
  syncedAt?: number;
  simulated?: boolean;
  error?: string;
  errorDetail?: string;
}

type AccountRow = typeof exchangeAccounts.$inferSelect;

const inflight = new Map<string, Promise<OptionSyncOutcome>>();
const queuedSync = new Map<string, Promise<OptionSyncOutcome>>();

const lastAttemptAt = new Map<string, number>();

const readThrottle: ReadSyncThrottle = {
  inflight,
  lastAttemptAt,
  minIntervalMs: MIN_SYNC_INTERVAL_MS,
};

async function claimSyncWindow(
  accountId: string,
  force: boolean,
): Promise<boolean> {
  const key = `option-sync:window:${accountId}`;
  try {
    if (force) {
      await redis.set(key, '1', 'PX', MIN_SYNC_INTERVAL_MS);
      return true;
    }
    return (
      (await redis.set(key, '1', 'PX', MIN_SYNC_INTERVAL_MS, 'NX')) === 'OK'
    );
  } catch (e) {
    console.warn(`[option-sync] window claim failed (fail-open): ${errMsg(e)}`);
    return true;
  }
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function optionRef(symbol: string, exchange: ExchangeId): InstrumentRef {
  return { exchange, marketType: 'option', symbol };
}

export async function syncOptionActivity(
  userId: string,
  exchange: ExchangeId,
  opts?: {
    force?: boolean;
    accountId?: string;
    background?: boolean;
  },
): Promise<OptionSyncOutcome> {
  if (!isOptionTradeExchange(exchange)) {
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

  const last = account.optionsSyncedAt?.getTime();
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
      syncOptionActivity(userId, exchange, opts),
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
): Promise<OptionSyncOutcome> {
  const exchange = account.exchange as OptionTradeExchange;
  const client = getAdapter(exchange).createPrivateClient(
    credentials,
    optionAdapterConfig(exchange),
  );
  const clock = segmentClock();
  try {
    const snapshotReadAt = Date.now();
    const [exchangeOpen, positions] = await Promise.all([
      withTimeout(client.getOpenOrders('option'), 8_000),
      withTimeout(client.getPositions('option'), 8_000),
    ]);
    clock.lap('read');

    const syncedAt = new Date();
    const positionsDeferred = patchedSince(
      'positions',
      account.id,
      snapshotReadAt,
    );
    if (positionsDeferred) {
      console.log(
        `[option-sync] positions changed by a write after this round's read; keeping snapshot account=${account.id}`,
      );
    }
    await db.transaction(async (tx) => {
      if (!positionsDeferred) {
        await tx
          .delete(optionPositions)
          .where(eq(optionPositions.exchangeAccountId, account.id));
        if (positions.length) {
          await tx.insert(optionPositions).values(
            positions.map((p) => ({
              userId: account.userId,
              exchangeAccountId: account.id,
              exchange,
              symbol: p.ref.symbol,
              side: p.side,
              data: p,
              syncedAt,
            })),
          );
        }
      }
      await tx
        .update(exchangeAccounts)
        .set({ optionsSyncedAt: syncedAt })
        .where(eq(exchangeAccounts.id, account.id));
    });

    clock.lap('snapshot');
    await reconcileOrders(account, client, exchangeOpen, snapshotReadAt);
    clock.lap('reconcile');
    await repairFilledWithZeroQty(account, client).catch((e) => {
      console.warn(
        `[option-sync] filled-zero repair failed account=${account.id}: ${errMsg(e)}`,
      );
    });
    await runAckUnknownProtectionHook(account.id);
    clock.lap('repair');

    await claimExchangeOrders(account, client, 'option').catch((e) => {
      console.warn(
        `[option-sync] claim exchange-side orders failed account=${account.id}: ${errMsg(e)}`,
      );
    });

    clock.lap('claim');
    await syncFills(account, client);
    clock.lap('fills');

    await reconcileAttachedTpsl(account, client, positions).catch((e) => {
      console.warn(
        `[option-sync] attached tpsl reconcile failed account=${account.id}: ${errMsg(e)}`,
      );
    });

    clock.lap('tpsl');
    await syncOptionSettlements(account, client);
    clock.lap('settlements');

    await projectAccountLots(
      { ...account, optionsSyncedAt: syncedAt },
      { snapshotReadAt },
    ).catch((e) => {
      console.warn(
        `[option-sync] lot projection failed account=${account.id}: ${errMsg(e)}`,
      );
    });

    clock.lap('lots');
    lastSyncError.delete(account.id);
    noteSyncSuccess(account);
    return { syncedAt: syncedAt.getTime(), simulated: account.simulated };
  } catch (err) {
    warnUnlessReported(
      err,
      `[option-sync] failed account=${account.id}: ${errMsg(err)}`,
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
    logSlowSync('[option-sync]', account.id, background, clock);
  }
}

async function reconcileOrders(
  account: AccountRow,
  client: ReturnType<ReturnType<typeof getAdapter>['createPrivateClient']>,
  exchangeOpen: Order[],
  readAt: number,
): Promise<void> {
  const local = await db.query.orders.findMany({
    where: and(
      eq(orders.exchangeAccountId, account.id),
      eq(orders.marketType, 'option'),
      inArray(orders.status, [...OPEN_STATUSES]),
    ),
  });

  const byOrdId = new Map(exchangeOpen.map((o) => [o.orderId, o]));
  const byClOrdId = new Map(
    exchangeOpen
      .filter((o) => o.clientOrderId)
      .map((o) => [o.clientOrderId, o]),
  );

  const staleForFields = patchedSince('orders', account.id, readAt);
  if (staleForFields) {
    console.log(
      `[option-sync] orders amended after this round's read; not writing fields from the open list account=${account.id}`,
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

    if (withinAckGrace(row, Date.now())) continue;

    try {
      const final = await withTimeout(
        client.getOrder(
          optionRef(row.symbol, row.exchange),
          row.exchangeOrderId
            ? { orderId: row.exchangeOrderId }
            : { clientOrderId: row.clientOrderId },
        ),
        8_000,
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
          `[option-sync] order gone, closed as canceled order=${row.id} exOrdId=${row.exchangeOrderId ?? '-'}`,
        );
      } else {
        console.warn(
          `[option-sync] getOrder failed order=${row.id}: ${errMsg(err)}`,
        );
      }
    }
  }
}

type AckUnknownProtectionHook = (accountId: string) => Promise<void>;
let ackUnknownProtectionHook: AckUnknownProtectionHook | undefined;
export function setAckUnknownProtectionHook(fn: AckUnknownProtectionHook) {
  ackUnknownProtectionHook = fn;
}
async function runAckUnknownProtectionHook(accountId: string): Promise<void> {
  if (!ackUnknownProtectionHook) return;
  try {
    await ackUnknownProtectionHook(accountId);
  } catch (e) {
    console.error(
      `[ALERT][option-sync] ack_unknown protection hook threw account=${accountId}: ${errMsg(e)}`,
    );
  }
}

const OPTION_FILLS_EXCHANGES: readonly ExchangeId[] = ['okx', 'deribit'];

async function syncFills(
  account: AccountRow,
  client: ReturnType<ReturnType<typeof getAdapter>['createPrivateClient']>,
): Promise<void> {
  if (!OPTION_FILLS_EXCHANGES.includes(account.exchange)) return;

  const now = Date.now();
  const plan = planFillsWindow({
    exchange: account.exchange,
    now,
    cursorAt: account.optionsFillsCursorAt?.getTime(),
    overlapMs: FILLS_OVERLAP_MS,
  });
  if (!plan) return;

  let list: Fill[];
  try {
    list = await withTimeout(
      client.getFills({ since: plan.since, type: 'option', deep: plan.deep }),
      plan.deep ? DEEP_READ_TIMEOUT_MS : 8_000,
    );
  } catch (e) {
    console.warn(
      `[option-sync] fills unavailable account=${account.id}: ${errMsg(e)}`,
    );
    return;
  }

  if (list.length > 0) {
    const rows = await matchFillsToOrders(account, list);
    if (rows.length > 0) {
      await db.insert(fills).values(rows).onConflictDoNothing();
      await repairTerminalOrdersFromFills(
        rows.flatMap((r) => (r.orderId ? [r.orderId] : [])),
      );
    }
  }
  await db
    .update(exchangeAccounts)
    .set({ optionsFillsCursorAt: new Date(now) })
    .where(eq(exchangeAccounts.id, account.id));
}

export async function catchUpOptionFills(
  account: AccountRow,
  client: ReturnType<ReturnType<typeof getAdapter>['createPrivateClient']>,
): Promise<void> {
  const fresh = await db.query.exchangeAccounts.findFirst({
    where: eq(exchangeAccounts.id, account.id),
  });
  await syncFills(fresh ?? account, client);
  await projectAccountLots(account, { reconcile: false });
}

async function matchFillsToOrders(
  account: AccountRow,
  list: Fill[],
): Promise<(typeof fills.$inferInsert)[]> {
  const exOrderIds = [...new Set(list.map((f) => f.orderId).filter(Boolean))];
  const clOrderIds = [
    ...new Set(
      list.map((f) => f.clientOrderId).filter((v): v is string => !!v),
    ),
  ];
  const conds = [
    ...(exOrderIds.length ? [inArray(orders.exchangeOrderId, exOrderIds)] : []),
    ...(clOrderIds.length ? [inArray(orders.clientOrderId, clOrderIds)] : []),
  ];
  const localOrders = conds.length
    ? await db.query.orders.findMany({
        where: and(
          eq(orders.exchangeAccountId, account.id),
          eq(orders.marketType, 'option'),
          conds.length === 1 ? conds[0] : or(...conds),
        ),
        columns: {
          id: true,
          exchangeOrderId: true,
          clientOrderId: true,
          simulated: true,
          reduceOnly: true,
          execKind: true,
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
      reduceOnly: local ? local.reduceOnly : null,
      marginMode: 'cross' as const,
      userId: account.userId,
      exchangeAccountId: account.id,
      exchange: account.exchange,
      marketType: 'option' as const,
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

const FILLED_ZERO_REPAIR_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const FILLED_ZERO_REPAIR_LIMIT = 20;
const FILLED_ZERO_NOTIFY_MAX_AGE_MS = 60 * 60 * 1000;

async function repairFilledWithZeroQty(
  account: AccountRow,
  client: ReturnType<ReturnType<typeof getAdapter>['createPrivateClient']>,
): Promise<void> {
  const since = new Date(Date.now() - FILLED_ZERO_REPAIR_WINDOW_MS);
  const broken = await db.query.orders.findMany({
    where: and(
      eq(orders.exchangeAccountId, account.id),
      eq(orders.marketType, 'option'),
      eq(orders.status, 'filled'),
      eq(sql`${orders.filledQuantity}::numeric`, 0),
      gte(orders.updatedAt, since),
    ),
    orderBy: (t, { desc }) => desc(t.updatedAt),
    limit: FILLED_ZERO_REPAIR_LIMIT,
  });
  for (const row of broken) {
    try {
      const final = await withTimeout(
        client.getOrder(
          optionRef(row.symbol, row.exchange),
          row.exchangeOrderId
            ? { orderId: row.exchangeOrderId }
            : { clientOrderId: row.clientOrderId },
        ),
        8_000,
      );
      if (!(Number(final.filledQuantity) > 0)) continue;
      await db
        .update(orders)
        .set({
          status: final.status,
          filledQuantity: final.filledQuantity,
          avgFillPrice: final.avgFillPrice ?? row.avgFillPrice,
          updatedAt: new Date(),
        })
        .where(eq(orders.id, row.id));
      console.warn(
        `[option-sync] repaired filled-with-zero-qty order=${row.id} exOrdId=${row.exchangeOrderId ?? '-'} filled=${final.filledQuantity}`,
      );
      if (
        Date.now() - row.updatedAt.getTime() >
        FILLED_ZERO_NOTIFY_MAX_AGE_MS
      ) {
        continue;
      }
      await notifyOrderFill(row, {
        filledQuantity: final.filledQuantity,
        avgFillPrice: final.avgFillPrice,
        status: final.status,
        filledAt: final.updatedTs,
      });
    } catch (err) {
      if (err instanceof OrderGoneError) continue;
      console.warn(
        `[option-sync] repair getOrder failed order=${row.id}: ${errMsg(err)}`,
      );
    }
  }
}

export interface LocalOptionPositionsResult {
  positions: OptionPanelPosition[];
  simulated?: boolean;
  syncedAt?: number;
  syncError?: string;
  syncErrorDetail?: string;
  error?: string;
}

function accountsMeta(accounts: AccountRow[]) {
  return accountsMetaOf(accounts, 'option');
}

function syncIfStale(userId: string, accounts: AccountRow[]): void {
  const targets = accounts.filter((a) => isSyncable(a.exchange));
  const warn = (e: unknown) =>
    console.warn(`[option-sync] background sync failed: ${errMsg(e)}`);
  if (targets.length === 0) {
    if (accounts.length === 0) {
      admitReadTriggeredSync('option', () =>
        syncOptionActivity(userId, 'okx'),
      )?.catch(warn);
    }
    return;
  }
  for (const account of targets) {
    const last = account.optionsSyncedAt?.getTime();
    if (last && Date.now() - last < STALE_AFTER_MS) continue;
    admitStaleReadSync('option', account.id, readThrottle, () =>
      syncOptionActivity(userId, account.exchange, {
        accountId: account.id,
      }),
    )?.catch(warn);
  }
}

type OrderRow = typeof orders.$inferSelect;

function panelLegTriggerPrice(
  spec: Extract<ConditionalSpec, { kind: 'tp' | 'sl' }>,
  state: TriggerLineState | null,
): string | undefined {
  return spec.trailing
    ? (legBreakevenFloor(state) ?? legActivationPrice(spec))
    : legEffectiveTriggerPrice(spec, state);
}

const optionalTriggerPrice = (
  price: string | undefined,
): { triggerPrice?: string } => (price ? { triggerPrice: price } : {});

function ruleFromLiveSpec(
  kind: 'tp' | 'sl',
  spec: ConditionalSpec,
  effectiveTriggerPrice?: string,
): TpslRule | undefined {
  if (spec.kind !== 'tp' && spec.kind !== 'sl') return undefined;
  if (spec.stageIndex !== undefined || spec.trailing) return undefined;
  if (!spec.trigger) return undefined;
  const engineSource = spec.trigger.source ?? 'premium';
  const source: TpslRule['triggerPriceSource'] =
    engineSource === 'premium' || engineSource === 'premium_last'
      ? engineSource
      : engineSource === 'perp'
        ? spec.trigger.basis === 'mark'
          ? 'perp_mark'
          : 'perp'
        : engineSource === 'underlying' || engineSource === 'spot'
          ? engineSource
          : undefined;
  if (!source) return undefined;
  const premiumAxis = isPremiumAxisSource(source);
  const anchor = Number(
    premiumAxis ? spec.anchorPremium : spec.trigger.refPrice,
  );
  const trigger = Number(effectiveTriggerPrice ?? spec.trigger.price);
  if (!(trigger > 0)) return undefined;
  const executionOf = () => ({
    execution: spec.execution.type,
    ...(spec.execution.limitOffsetPct !== undefined
      ? { limitOffset: spec.execution.limitOffsetPct }
      : {}),
  });
  if (spec.trigger.absolute) {
    return {
      triggerType: 'market_trigger',
      triggerPriceSource: source,
      triggerPrice: String(trigger),
      ...executionOf(),
    };
  }
  if (!(anchor > 0)) return undefined;
  const pct = premiumAxis
    ? kind === 'tp'
      ? trigger / anchor - 1
      : 1 - trigger / anchor
    : Math.abs(trigger / anchor - 1);
  if (!(pct > 0)) return undefined;
  return {
    triggerType: 'market_trigger',
    triggerPriceSource: source,
    value: String(Math.round(pct * 10000) / 100),
    ...executionOf(),
  };
}

export function currentRulesOf(
  row: OrderRow,
  allLiveLegs: (typeof conditionalOrders.$inferSelect)[],
): OptionPanelTpslSummary['currentRules'] {
  const stored = row.tpsl?.currentRules ?? row.tpsl?.rules;
  const frozen = stored ? frozenPanelRules(stored) : undefined;
  const liveLegs = allLiveLegs.filter((l) => !isBreakevenBackstop(l.spec));
  const attachedKinds = new Set(
    (row.tpsl?.attached ?? []).map((a) =>
      a.leg === 'takeProfit' ? 'tp' : 'sl',
    ),
  );
  const backed = (kind: 'tp' | 'sl') =>
    attachedKinds.has(kind) || liveLegs.some((l) => l.kind === kind);
  const pick = (kind: 'tp' | 'sl'): TpslRule | undefined => {
    const leg = liveLegs.find(
      (l) =>
        l.kind === kind &&
        (l.spec.kind === 'tp' || l.spec.kind === 'sl') &&
        l.spec.stageIndex === undefined,
    );
    const live = leg
      ? ruleFromLiveSpec(
          kind,
          leg.spec,
          leg.spec.kind === 'tp' || leg.spec.kind === 'sl'
            ? legEffectiveTriggerPrice(leg.spec, leg.state)
            : undefined,
        )
      : undefined;
    if (live) return live;
    if (!backed(kind)) return undefined;
    return kind === 'tp' ? frozen?.takeProfit : frozen?.stopLoss;
  };
  const takeProfit = pick('tp');
  const stopLoss = pick('sl');
  if (!takeProfit && !stopLoss) return undefined;
  return {
    ...(takeProfit ? { takeProfit } : {}),
    ...(stopLoss ? { stopLoss } : {}),
    breakevenAfterTp: frozen?.breakevenAfterTp ?? false,
  };
}

function frozenPanelRules(stored: StoredOptionStrategyRead): {
  takeProfit?: TpslRule;
  stopLoss?: TpslRule;
  breakevenAfterTp: boolean;
} {
  const verdict = stored.optionRules
    ? optionRuleListVerdict(stored.optionRules)
    : undefined;
  if (!verdict?.ok) {
    if (verdict)
      console.error(
        `[ALERT][tpsl] stored option rule list refused (${verdict.side}: ${verdict.reason})`,
      );
    return { breakevenAfterTp: false };
  }
  const tp = panelRuleOfSide(verdict.tp, 'tp', verdict.sources.tp);
  const sl = panelRuleOfSide(verdict.sl, 'sl', verdict.sources.sl);
  return {
    ...(tp ? { takeProfit: tp } : {}),
    ...(sl ? { stopLoss: sl } : {}),
    breakevenAfterTp: verdict.breakeven,
  };
}

function panelRuleOfSide(
  shape: RulesSideShape,
  side: 'tp' | 'sl',
  source: OptionTriggerPriceSource,
): TpslRule | undefined {
  const trigger = (r: PerpFixedRule) =>
    r.basis === 'price' ? { triggerPrice: r.value } : { value: r.value };
  const fromEntry = side === 'sl';
  if (shape.mode === 'none') return undefined;
  if (shape.mode === 'trailing') {
    const t = shape.rule;
    return {
      triggerType: 'market_trigger',
      execution: 'trailing',
      ...(fromEntry || t.act === undefined ? {} : { value: t.act }),
      trailingOffset: t.cb,
      triggerPriceSource: source,
    };
  }
  if (shape.mode === 'single') {
    const f = shape.rule;
    return {
      triggerType: 'market_trigger',
      execution: f.exec,
      ...trigger(f),
      ...(f.exec === 'limit' && f.offsetPct !== undefined
        ? { limitOffset: f.offsetPct }
        : {}),
      triggerPriceSource: source,
    };
  }
  const t = shape.tail;
  return {
    triggerType: 'market_trigger',
    execution: 'staged',
    stages: shape.stages.map((r) => ({
      ...trigger(r),
      ratio: r.ratio,
      ...(r.exec === 'limit'
        ? {
            execution: 'limit' as const,
            ...(r.offsetPct !== undefined ? { limitOffset: r.offsetPct } : {}),
          }
        : {}),
    })),
    ...(t
      ? {
          trailingTail: {
            value: fromEntry ? '' : (t.act ?? ''),
            trailingOffset: t.cb,
            ratio: t.ratio,
          },
        }
      : {}),
    triggerPriceSource: source,
  };
}

export async function loadOrderTpslSummaries(
  rows: OrderRow[],
): Promise<Map<string, OptionPanelTpslSummary>> {
  const out = new Map<string, OptionPanelTpslSummary>();
  if (!rows.length) return out;
  const legs = await db.query.conditionalOrders.findMany({
    where: and(
      inArray(
        conditionalOrders.sourceOrderId,
        rows.map((r) => r.id),
      ),
      inArray(conditionalOrders.kind, ['tp', 'sl']),
    ),
  });
  const inFlight = new Set(
    (
      await childOrdersForLegs(
        db,
        legs.map((l) => l.id),
      )
    ).map((c) => c.conditionalOrderId),
  );
  const templateIds = [
    ...new Set(
      rows.map((r) => r.templateId).filter((id): id is string => !!id),
    ),
  ];
  const templates = templateIds.length
    ? await db.query.tpslTemplates.findMany({
        where: inArray(tpslTemplates.id, templateIds),
        columns: { id: true, name: true, adhoc: true },
      })
    : [];
  const nameOf = new Map(templates.map((t) => [t.id, t.name]));
  const adhocIds = new Set(templates.filter((t) => t.adhoc).map((t) => t.id));

  for (const row of rows) {
    const mine = legs.filter((l) => l.sourceOrderId === row.id);
    const attached = (row.tpsl?.attached?.length ?? 0) > 0;
    const canceled =
      row.tpsl?.amendments?.some((a) => a.kind === 'tpsl_canceled') ?? false;
    const visible = mine.filter(
      (l) =>
        l.status === 'pending' || l.status === 'active' || inFlight.has(l.id),
    );
    if (!visible.length && !attached && !row.tpsl) continue;
    const custom = row.tpsl?.currentTemplate === 'custom';
    const currentRules = currentRulesOf(row, visible);
    out.set(row.id, {
      ...(custom ? { custom: true } : {}),
      ...(row.templateId ? { templateId: row.templateId } : {}),
      ...(row.templateId && nameOf.get(row.templateId)
        ? { templateName: nameOf.get(row.templateId) as string }
        : {}),
      ...(row.templateId && adhocIds.has(row.templateId)
        ? { templateAdhoc: true as const }
        : {}),
      ...(row.templateVersion !== null
        ? { templateVersion: row.templateVersion }
        : {}),
      legs: visible.map((l) => ({
        conditionalOrderId: l.id,
        kind: l.kind as 'tp' | 'sl',
        status: l.status,
        ...(l.spec.kind === 'tp' || l.spec.kind === 'sl'
          ? {
              ...optionalTriggerPrice(panelLegTriggerPrice(l.spec, l.state)),
              ...(l.spec.stageIndex !== undefined
                ? { stageIndex: l.spec.stageIndex }
                : {}),
              ratioPct: l.spec.ratioPct,
              ...(l.spec.kind === 'sl' && l.spec.role
                ? { role: l.spec.role }
                : {}),
            }
          : {}),
        revision: l.revision,
        ...(inFlight.has(l.id) ? { inFlightChild: true } : {}),
      })),
      ...(attached ? { exchangeAttached: true } : {}),
      ...(canceled && !visible.length ? { canceled: true } : {}),
      ...(mine.some((l) => l.amendedAt) ? { amended: true } : {}),
      ...(currentRules ? { currentRules } : {}),
    });
  }
  return out;
}

export async function listLocalOptionPositions(
  userId: string,
): Promise<LocalOptionPositionsResult> {
  const accounts = await findActiveAccounts(userId);
  syncIfStale(userId, accounts);
  const meta = accountsMeta(accounts);
  if (meta.error) return { positions: [], ...meta };

  const rows = await db.query.optionPositions.findMany({
    where: inArray(
      optionPositions.exchangeAccountId,
      accounts.map((a) => a.id),
    ),
    orderBy: (t, { asc }) => [asc(t.symbol), asc(t.exchangeAccountId)],
  });
  const simByAccount = new Map(accounts.map((a) => [a.id, a.simulated]));
  const noteOf = rows.length
    ? await openPositionNotesSafe(
        userId,
        'option',
        accounts.map((a) => a.id),
      )
    : new Map<string, OpenPositionNotes>();
  const positions: OptionPanelPosition[] = [];
  for (const r of rows) {
    const simulated = simByAccount.get(r.exchangeAccountId) ?? false;
    const coverage = await loadPositionCoverage(
      r.exchangeAccountId,
      r.data,
      simulated,
    );
    positions.push({
      ...r.data,
      ...coverage,
      simulated,
      accountId: r.exchangeAccountId,
      ...positionNoteFieldsFor(
        noteOf,
        r.exchangeAccountId,
        r.symbol,
        r.data.side,
        'cross',
      ),
    });
  }
  return { positions, ...meta };
}

const ATTACHED_RECONCILE_MAX = 20;

async function reconcileAttachedTpsl(
  account: AccountRow,
  client: ReturnType<ReturnType<typeof getAdapter>['createPrivateClient']>,
  positions: Position[],
): Promise<void> {
  if (!client.getAttachedTpslState) return;
  const liveSymbols = new Set(
    positions.filter((p) => Number(p.quantity) > 0).map((p) => p.ref.symbol),
  );
  if (liveSymbols.size === 0) return;

  const rows = await db.query.orders.findMany({
    where: and(
      eq(orders.exchangeAccountId, account.id),
      eq(orders.marketType, 'option'),
      isNotNull(orders.exchangeOrderId),
      inArray(orders.symbol, [...liveSymbols]),
      sql`jsonb_array_length(coalesce(${orders.tpsl} -> 'attached', '[]'::jsonb)) > 0`,
    ),
    columns: {
      id: true,
      symbol: true,
      exchange: true,
      exchangeOrderId: true,
      tpsl: true,
    },
    orderBy: (t, { desc }) => desc(t.updatedAt),
    limit: ATTACHED_RECONCILE_MAX,
  });

  for (const row of rows) {
    if (!row.exchangeOrderId) continue;
    const snapshot = row.tpsl;
    const attached = snapshot?.attached ?? [];
    if (!snapshot || !attached.length) continue;
    let state: { takeProfit?: boolean; stopLoss?: boolean };
    try {
      state = await withTimeout(
        client.getAttachedTpslState(
          { exchange: row.exchange, marketType: 'option', symbol: row.symbol },
          row.exchangeOrderId,
        ),
        8_000,
      );
    } catch {
      continue;
    }
    const kept = attached.filter((l) => state[l.leg] !== false);
    if (kept.length === attached.length) continue;
    const gone = attached
      .filter((l) => state[l.leg] === false)
      .map((l) => l.leg);
    await db
      .update(orders)
      .set({
        tpsl: { ...snapshot, attached: kept },
        updatedAt: new Date(),
      })
      .where(eq(orders.id, row.id));
    console.log(
      `[audit] attached tpsl gone order=${row.id} symbol=${row.symbol} legs=${gone.join(',')} (交易所侧已不在，快照已摘除)`,
    );
  }
}

export function attachedRatioPctOf(
  rules: NonNullable<OrderRow['tpsl']>['rules'],
): { tp?: number; sl?: number } {
  const verdict = rules.optionRules
    ? optionRuleListVerdict(rules.optionRules)
    : undefined;
  if (!verdict?.ok) return {};
  return {
    ...(verdict.tp.mode !== 'none' ? { tp: 100 } : {}),
    ...(verdict.sl.mode !== 'none' ? { sl: 100 } : {}),
  };
}

type CoverageLegRow = typeof conditionalOrders.$inferSelect;

function coverageLegIsLive(
  l: CoverageLegRow,
  inFlight: ReadonlySet<string>,
): boolean {
  if (inFlight.has(l.id)) return true;
  if (l.status !== 'pending' && l.status !== 'active') return false;
  return !(
    isBreakevenBackstop(l.spec) &&
    !breakevenBackstopArmed(
      l.spec as TriggerLineSpec,
      l.state as TriggerLineState | null,
    )
  );
}

async function loadPositionLevelLegs(
  exchangeAccountId: string,
  pos: Position,
): Promise<CoverageLegRow[]> {
  const scope = and(
    eq(conditionalOrders.exchangeAccountId, exchangeAccountId),
    eq(conditionalOrders.marketType, 'option'),
    eq(conditionalOrders.symbol, pos.ref.symbol),
    inArray(conditionalOrders.kind, ['tp', 'sl']),
    isNull(conditionalOrders.sourceOrderId),
    isNull(conditionalOrders.planRequestId),
  );
  const [managed, children] = await Promise.all([
    db.query.conditionalOrders.findMany({
      where: and(
        scope,
        inArray(conditionalOrders.status, ['pending', 'active']),
      ),
    }),
    childOrdersForSymbol(db, { exchangeAccountId, symbol: pos.ref.symbol }),
  ]);
  const seen = new Set(managed.map((l) => l.id));
  const others = [...new Set(children.map((c) => c.conditionalOrderId))].filter(
    (id) => !seen.has(id),
  );
  const settled = others.length
    ? await db.query.conditionalOrders.findMany({
        where: and(scope, inArray(conditionalOrders.id, others)),
      })
    : [];
  return [...managed, ...settled].filter(
    (l) =>
      (l.spec.kind === 'tp' || l.spec.kind === 'sl') &&
      (l.spec.positionSide ?? 'long') === pos.side,
  );
}

export async function loadPositionLevelCoverageLegs(
  exchangeAccountId: string,
  pos: Position,
): Promise<CoveragePositionLegInput[]> {
  const rows = await loadPositionLevelLegs(exchangeAccountId, pos);
  if (!rows.length) return [];
  const ids = rows.map((l) => l.id);
  const [children, closed] = await Promise.all([
    childOrdersForLegs(db, ids),
    closedSoFarForLegs(db, ids),
  ]);
  const inFlight = new Set(children.map((c) => c.conditionalOrderId));
  return rows
    .filter((l) => coverageLegIsLive(l, inFlight))
    .flatMap((l) =>
      (l.spec.kind === 'tp' || l.spec.kind === 'sl') &&
      Number(l.spec.baseQty) > 0
        ? [
            {
              kind: l.kind as 'tp' | 'sl',
              ratioPct: Number(l.spec.ratioPct),
              closedSoFar: closed.get(l.id) ?? 0,
              baseQty: Number(l.spec.baseQty),
            },
          ]
        : [],
    );
}

async function loadPositionCoverage(
  exchangeAccountId: string,
  pos: Position,
  simulated: boolean,
): Promise<
  Pick<OptionPanelPosition, 'protection' | 'partialReasons' | 'coverage'>
> {
  const allLocalOrders = (
    await db.query.orders.findMany({
      where: and(
        eq(orders.exchangeAccountId, exchangeAccountId),
        eq(orders.marketType, 'option'),
        eq(orders.symbol, pos.ref.symbol),
        eq(orders.side, 'buy'),
        protectableOrderSql(),
      ),
      orderBy: (t, { asc }) => asc(t.createdAt),
    })
  ).filter((o) =>
    isProtectable({ status: o.status, filledBaseQty: o.filledQuantity }),
  );
  const ledger = (
    await loadLedgerPosition(exchangeAccountId, pos.ref.symbol)
  ).find((l) => l.side === pos.side);
  const liveOrderIds = ledger
    ? new Set(ledger.lots.flatMap((l) => (l.orderId ? [l.orderId] : [])))
    : undefined;
  const localOrders = liveOrderIds
    ? allLocalOrders.filter((o) => liveOrderIds.has(o.id))
    : allLocalOrders;

  const legs = localOrders.length
    ? await db.query.conditionalOrders.findMany({
        where: and(
          inArray(
            conditionalOrders.sourceOrderId,
            localOrders.map((o) => o.id),
          ),
          inArray(conditionalOrders.kind, ['tp', 'sl']),
        ),
      })
    : [];
  const legIds = legs.map((l) => l.id);
  const [children, closed, positionLegs] = await Promise.all([
    childOrdersForLegs(db, legIds),
    closedSoFarForLegs(db, legIds),
    loadPositionLevelCoverageLegs(exchangeAccountId, pos),
  ]);
  const inFlight = new Set(children.map((c) => c.conditionalOrderId));
  const coversNow = (l: CoverageLegRow) => coverageLegIsLive(l, inFlight);
  const inputs: CoverageOrderInput[] = localOrders.map((o) => {
    const mine = legs.filter((l) => l.sourceOrderId === o.id);
    const attached = (o.tpsl?.attached?.length ?? 0) > 0;
    return {
      localOrderId: o.id,
      filledBaseQty: Number(o.filledQuantity),
      exchangeAttached: attached,
      ...(attached && o.tpsl
        ? { attachedRatioPct: attachedRatioPctOf(o.tpsl.rules) }
        : {}),
      legs: mine.filter(coversNow).flatMap((l) =>
        l.spec.kind === 'tp' || l.spec.kind === 'sl'
          ? [
              {
                kind: l.kind as 'tp' | 'sl',
                ratioPct: Number(l.spec.ratioPct),
                closedSoFar: closed.get(l.id) ?? 0,
              },
            ]
          : [],
      ),
    };
  });
  const r = computeCoverage({
    orders: inputs,
    ...(positionLegs.length ? { positionLegs } : {}),
    totalBaseQty: Number(pos.quantity),
    ...(pos.contracts !== undefined
      ? {
          contracts: Number(pos.contracts),
          lotBaseQty: await optionLotBaseQty(
            pos.ref.exchange,
            pos.ref.symbol,
            simulated,
          ),
        }
      : {}),
    ...(ledger
      ? {
          ledger: {
            knownBaseQty: ledger.knownQty,
            genesisBaseQty: ledger.genesisQty,
          },
        }
      : {}),
  });
  const summaries = await loadOrderTpslSummaries(localOrders);
  const anchorOf = new Map<string, string>();
  for (const o of localOrders) {
    const useAvg = Number(o.filledQuantity) > 0 && Number(o.avgFillPrice) > 0;
    const anchor = useAvg ? (o.avgFillPrice as string) : (o.price ?? '');
    if (Number(anchor) > 0) anchorOf.set(o.id, anchor);
  }
  return {
    protection: r.protection,
    ...(r.partialReasons.length ? { partialReasons: r.partialReasons } : {}),
    coverage: {
      coveredBaseQty: decStr(r.coveredBaseQty),
      totalBaseQty: decStr(r.totalBaseQty),
      ...(r.coveredContracts !== undefined
        ? { coveredContracts: decStr(r.coveredContracts) }
        : {}),
      ...(r.totalContracts !== undefined
        ? { totalContracts: decStr(r.totalContracts) }
        : {}),
      tp: {
        baseQty: decStr(r.tp.baseQty),
        ...(r.tp.contracts !== undefined
          ? { contracts: decStr(r.tp.contracts) }
          : {}),
      },
      sl: {
        baseQty: decStr(r.sl.baseQty),
        ...(r.sl.contracts !== undefined
          ? { contracts: decStr(r.sl.contracts) }
          : {}),
      },
      ...(r.foreignPosition ? { foreignPosition: true } : {}),
      orders: inputs.map((o) => ({
        localOrderId: o.localOrderId,
        filledBaseQty: decStr(o.filledBaseQty),
        ...(anchorOf.get(o.localOrderId)
          ? { anchorPremium: anchorOf.get(o.localOrderId) }
          : {}),
        covered: !r.gapOrderIds.includes(o.localOrderId),
        ...(o.exchangeAttached ? { exchangeAttached: true } : {}),
        ...(summaries.get(o.localOrderId)
          ? { tpsl: summaries.get(o.localOrderId) }
          : {}),
      })),
    },
  };
}

export async function syncAllOptionActivity(
  userId: string,
): Promise<OptionSyncOutcome> {
  const accounts = await findActiveAccounts(userId);
  const targets = accounts.filter((a) => isSyncable(a.exchange));
  if (targets.length === 0) {
    return syncOptionActivity(userId, 'okx', { force: true });
  }
  const results = await Promise.all(
    targets.map((a) =>
      syncOptionActivity(userId, a.exchange, {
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
        eq(orders.marketType, 'option'),
        inArray(orders.status, [...OPEN_STATUSES]),
        lt(orders.createdAt, cutoff),
      ),
    )
    .returning({ id: orders.id });
  if (closed.length) {
    console.warn(
      `[option-sync] closed ${closed.length} stale open order(s) beyond ${OPEN_ORDER_MAX_AGE_MS}ms lookup window (local close-out, not an exchange fact)`,
    );
  }
}

export async function runPool<T>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  const workers = Array.from(
    { length: Math.max(1, Math.min(concurrency, items.length)) },
    async () => {
      for (let i = next++; i < items.length; i = next++) {
        const item = items[i];
        if (item !== undefined) await fn(item);
      }
    },
  );
  await Promise.all(workers);
}

let scheduledPassRunning = false;

const SCHEDULER_LOCK_KEY = 'lock:option-sync:scheduler';

const SCHEDULER_LOCK_TTL_MS = SCHEDULED_SYNC_INTERVAL_MS * 2;

const schedulerMetrics = createSchedulerMetrics({
  scheduler: 'option',
  tag: '[option-sync]',
  exchanges: OPTION_SYNC_EXCHANGES,
  intervalMs: SCHEDULED_SYNC_INTERVAL_MS,
  concurrency: SCHEDULED_SYNC_CONCURRENCY,
  triggeredSkips: () => ({
    triggered_sync_skips: triggeredSyncSkipCounts().option,
  }),
});

async function runScheduledPass(pass: PassRecorder): Promise<void> {
  await closeStaleOpenOrders();

  const [byOpenOrder, byPosition] = await Promise.all([
    db
      .selectDistinct({
        userId: orders.userId,
        accountId: orders.exchangeAccountId,
        exchange: orders.exchange,
      })
      .from(orders)
      .where(
        and(
          inArray(orders.exchange, [...OPTION_SYNC_EXCHANGES]),
          eq(orders.marketType, 'option'),
          inArray(orders.status, [...OPEN_STATUSES]),
          gte(orders.createdAt, new Date(Date.now() - OPEN_ORDER_MAX_AGE_MS)),
        ),
      ),
    db
      .selectDistinct({
        userId: optionPositions.userId,
        accountId: optionPositions.exchangeAccountId,
        exchange: optionPositions.exchange,
      })
      .from(optionPositions)
      .innerJoin(
        exchangeAccounts,
        eq(optionPositions.exchangeAccountId, exchangeAccounts.id),
      )
      .where(
        and(
          inArray(optionPositions.exchange, [...OPTION_SYNC_EXCHANGES]),
          eq(exchangeAccounts.status, 'active'),
          isNull(exchangeAccounts.unboundAt),
        ),
      ),
  ]);

  const byOpenLot = await db
    .selectDistinct({
      userId: positionLots.userId,
      accountId: positionLots.exchangeAccountId,
      exchange: positionLots.exchange,
    })
    .from(positionLots)
    .innerJoin(
      exchangeAccounts,
      eq(positionLots.exchangeAccountId, exchangeAccounts.id),
    )
    .where(
      and(
        inArray(positionLots.exchange, [...OPTION_SYNC_EXCHANGES]),
        eq(positionLots.marketType, 'option'),
        gt(sql`${positionLots.remainingQty}::numeric`, 0),
        eq(exchangeAccounts.status, 'active'),
        isNull(exchangeAccounts.unboundAt),
      ),
    );

  const targets = [
    ...new Map(
      [...byOpenOrder, ...byPosition, ...byOpenLot].map((t) => [
        t.accountId,
        t,
      ]),
    ).values(),
  ];

  pass.targetsDone();

  await runPool(targets, SCHEDULED_SYNC_CONCURRENCY, async (t) => {
    const startedAt = performance.now();
    const calledAt = Date.now();
    const r = await syncOptionActivity(t.userId, t.exchange, {
      accountId: t.accountId,
      background: true,
    }).catch((e) => {
      console.warn(
        `[option-sync] scheduled sync account=${t.accountId} threw: ${errMsg(e)}`,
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
        `[option-sync] scheduled sync account=${t.accountId} error=${r.error}`,
      );
    }
  });
}

export function startOptionActivityScheduler(): void {
  schedulerTimer = setInterval(() => {
    if (scheduledPassRunning) {
      schedulerMetrics.noteSkippedTick();
      console.warn(
        '[option-sync] previous scheduled pass still running, skipping this tick',
      );
      return;
    }
    scheduledPassRunning = true;
    scheduledPass = withLock(SCHEDULER_LOCK_KEY, SCHEDULER_LOCK_TTL_MS, () =>
      schedulerMetrics.measurePass(runScheduledPass),
    )
      .catch((e) => {
        console.warn(`[option-sync] scheduled pass failed: ${errMsg(e)}`);
      })
      .finally(() => {
        scheduledPassRunning = false;
        scheduledPass = undefined;
      });
  }, SCHEDULED_SYNC_INTERVAL_MS);
  console.log(
    `[option-sync] scheduler started interval=${SCHEDULED_SYNC_INTERVAL_MS}ms concurrency=${SCHEDULED_SYNC_CONCURRENCY}`,
  );
}

let schedulerTimer: ReturnType<typeof setInterval> | undefined;
let scheduledPass: Promise<unknown> | undefined;

export async function stopOptionActivityScheduler(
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
      `[option-sync] drain timed out, ${inflight.size} sync(s) still in flight`,
    );
  }
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    p,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`timeout after ${ms}ms`)), ms),
    ),
  ]);
}
