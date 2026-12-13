import { schema } from '@hoko/db';
import {
  alignTriggerAwayFromAnchor,
  breakevenBackstopArmed,
  breakevenBackstopRetired,
  type ConditionalSpec,
  type ConditionalState,
  type ConditionalTrigger,
  ENGINE_MONITOR_ALIVE_KEY,
  ENGINE_MONITOR_ALIVE_TTL_MS,
  formatGridDecimal,
  type InstrumentRef,
  isBreakevenBackstop,
  type LegTrigger,
  legActivationPrice,
  legBreakevenFloor,
  legEffectiveTriggerPrice,
  legFavorableUp,
  trailingEffectiveFloor,
  trailingHit,
  trailingTriggerLevel,
} from '@hoko/schemas';
import {
  childOrdersForLegs,
  isLiveLegStatus,
  LIVE_LEG_STATUSES,
} from '@hoko/tpsl-domain';
import { and, asc, eq, gt, inArray, isNull, type SQL, sql } from 'drizzle-orm';
import {
  type AccountRow,
  getPublicClient,
  type MarketEnv,
  marketEnvFor,
  ownedAccount,
} from '../lib/clients';
import { db } from '../lib/db';
import { InstanceGuard } from '../lib/instance-guard';
import { LivenessKey } from '../lib/liveness-key';
import { closeLockKey, tpslOrderLockKey, withRequiredLock } from '../lib/lock';
import { beginCycle, measureTask } from '../lib/metrics';
import {
  failureCode,
  legThreadKey,
  notifyConditionalExecuted,
  notifyConditionalExpired,
  notifyConditionalFailed,
  notifyKindOf,
} from '../lib/notify-events';
import { redis } from '../lib/redis';
import { inAccountContext } from '../lib/telemetry-context';
import { decStr, errMsg, withTimeout } from '../lib/util';
import { isFresh, type PriceBus } from '../market-data/price-bus';
import { BreakevenRatchet, isFillAxisSource, roleTag } from './breakeven';
import { loadCloseBase } from './close-sizing';
import { EntryExecutor } from './entry-executor';
import {
  type ConditionalExecutor,
  type ConditionalRow,
  type ExecOutcome,
  OPEN_STATUSES,
} from './executor';
import { type FeedPorts, marketProfileOf } from './market-profile';
import { OrderTtlSweeper } from './order-ttl-sweeper';

export {
  type BreakevenLotBasis,
  breakevenDueGroups,
  breakevenLotBasis,
  breakevenSettled,
  conditionalStateBasis,
  lotsOpenFeeRate,
  OPTION_FEE_PREMIUM_CAP_PCT,
  optionBreakevenFeePct,
  optionBreakevenTrigger,
  optionFeePremiumCapPct,
  optionPremiumCcys,
  PERP_BREAKEVEN_FEE_BUFFER_PCT,
  perpBreakevenFeePct,
} from './breakeven';

export {
  premiumLastPrice,
  premiumPrice,
} from './market-profiles/option';

const {
  conditionalOrders,
  exchangeAccounts,
  fills,
  orders,
  perpPlanOrderRequests,
} = schema;

const POLL_MS = 3_000;
const TTL_SCAN_MS = 5_000;
const BREAKEVEN_SWEEP_MS = 30_000;
const MAX_ATTEMPTS = 5;
const RETRY_BACKOFF_MS = [2_000, 5_000, 15_000, 60_000];
const STATE_PERSIST_MS = 5_000;

const RESCALE_LOCK_TTL_MS = 10_000;

const POLL_BATCH = 1_000;

const ACTIVATION_PROBE_MS = 60_000;
export const PENDING_ACTIVATION_ALERT_MS = 3 * 60_000;
const PLAN_TRIGGERED_NO_CHILD_ALERT_MS = 3 * 60_000;

export type PlanActivationAction =
  | { action: 'finalize'; reason: 'plan_request_missing' | 'plan_rejected' }
  | { action: 'bind' }
  | { action: 'awaitChild' }
  | { action: 'probe' }
  | { action: 'wait' };

export function planActivationAction(input: {
  ledger: { status: string; planOrderId: string | null } | undefined;
  hasChild: boolean;
}): PlanActivationAction {
  const { ledger, hasChild } = input;
  if (!ledger) return { action: 'finalize', reason: 'plan_request_missing' };
  if (ledger.status === 'rejected') {
    return { action: 'finalize', reason: 'plan_rejected' };
  }
  if (ledger.status === 'triggered') {
    return hasChild ? { action: 'bind' } : { action: 'awaitChild' };
  }
  return ledger.planOrderId ? { action: 'probe' } : { action: 'wait' };
}

export const SOURCE_UNFILLED_SETTLE_MS = 30_000;

export function sourceUnfilledAction(input: {
  terminalAgeMs: number;
  localFillQty: number;
  probe: 'none' | 'zero' | 'gone' | 'failed';
}): 'finalize' | 'wait' {
  if (input.localFillQty > 0) return 'wait';
  if (input.terminalAgeMs < SOURCE_UNFILLED_SETTLE_MS) return 'wait';
  return input.probe === 'zero' || input.probe === 'gone' ? 'finalize' : 'wait';
}

export function pendingActivationAlertDue(input: {
  pendingMs: number;
  sourceStatus: string;
  sourceType: 'market' | 'limit';
  lastProbe: 'zero' | 'gone' | 'failed' | undefined;
}): boolean {
  if (input.pendingMs <= PENDING_ACTIVATION_ALERT_MS) return false;
  const confirmedResting =
    input.lastProbe === 'zero' &&
    input.sourceType === 'limit' &&
    (OPEN_STATUSES as readonly string[]).includes(input.sourceStatus);
  return !confirmedResting;
}

const STAGED_REAP_RECHECK_MS = 30_000;

const PERP_TICK_CACHE_MS = 60_000;

const INDEX_MAX_AGE_MS = 90_000;

const REARM_BACKOFF_MS = [15_000, 60_000, 300_000, 900_000];

const ENTRY_WAIT_MS = 5_000;
const ENTRY_WAIT_MAX = 30;

export const SOFT_RETRY_REASONS: ReadonlySet<string> = new Set([
  'no_position',
  'nothing_closable',
  'close_locked',
  'close_lock_lost',
  'meta_unavailable',
  'price_band_blocked',
]);

const PREMIUM_TICK = 1e-4;

type FillSource = {
  avgFillPrice: string | null;
  filledQuantity: string;
  status: string;
};

interface Tracked {
  row: ConditionalRow;
  state: ConditionalState;
  unsubs: (() => void)[];
  retryTimer?: ReturnType<typeof setTimeout>;
  executing: boolean;
  lastStatePersist: number;
  cycleAttempts: number;
  rearms: number;
  rearmUntil: number;
  entryWaits: number;
  triggerPrice?: number;
}

export function breakevenStateAfterRescale(
  spec: ConditionalSpec,
  state: ConditionalState,
  manual: ReadonlySet<string>,
): ConditionalState {
  if (
    spec.kind !== 'sl' ||
    !state.breakevenApplied ||
    manual.has('trigger.price')
  ) {
    return state;
  }
  const next: ConditionalState = { ...state };
  next.breakevenApplied = undefined;
  next.breakevenProvisional = undefined;
  next.ladderRungApplied = undefined;
  if (!(isBreakevenBackstop(spec) && breakevenBackstopArmed(spec, state))) {
    next.breakevenFloor = undefined;
  }
  return next;
}

export function rescaleSpecByFill(args: {
  anchorPremium: string;
  avgFillPrice: string | null | undefined;
  source?: string;
  triggerPrice?: string;
  absolute?: boolean;
  activationPrice?: string;
  hardStopPrice?: string;
  callbackAbs?: string;
  tick?: number;
  direction?: ConditionalTrigger['direction'];
}):
  | {
      anchorPremium: string;
      triggerPrice?: string;
      activationPrice?: string;
      hardStopPrice?: string;
    }
  | undefined {
  const anchor = Number(args.anchorPremium);
  const avg = Number(args.avgFillPrice ?? 0);
  if (!(anchor > 0) || !(avg > 0)) return undefined;
  if (Math.abs(avg - anchor) <= (args.tick ?? PREMIUM_TICK)) return undefined;
  const out: {
    anchorPremium: string;
    triggerPrice?: string;
    activationPrice?: string;
    hardStopPrice?: string;
  } = { anchorPremium: decStr(avg) };
  if (args.source !== undefined && !isFillAxisSource(args.source)) {
    return out;
  }
  const ratio = avg / anchor;
  const tick = args.tick ?? 0;
  const align = (raw: number, flip = false): string | undefined => {
    if (!(tick > 0) || args.direction === undefined) return decStr(raw);
    const aligned = alignTriggerAwayFromAnchor(
      raw,
      avg,
      (args.direction === 'risesTo') !== flip,
      tick,
    );
    return aligned === undefined
      ? decStr(raw)
      : formatGridDecimal(aligned, tick);
  };
  if (
    !args.absolute &&
    args.triggerPrice !== undefined &&
    Number(args.triggerPrice) > 0
  ) {
    out.triggerPrice = align(Number(args.triggerPrice) * ratio);
  }
  if (args.activationPrice !== undefined && Number(args.activationPrice) > 0) {
    out.activationPrice = align(Number(args.activationPrice) * ratio);
  }
  if (args.hardStopPrice !== undefined && Number(args.hardStopPrice) > 0) {
    const abs = Number(args.callbackAbs);
    if (args.callbackAbs !== undefined && abs > 0 && args.direction) {
      const raw = avg + (args.direction === 'risesTo' ? -abs : abs);
      if (raw > 0) out.hardStopPrice = align(raw, true);
    } else {
      out.hardStopPrice = align(Number(args.hardStopPrice) * ratio, true);
    }
  }
  return out;
}

export const ENGINE_OWNED_STATE_FIELDS = [
  'trailingActivated',
  'trailingExtreme',
  'lastRescaledAvgPrice',
  'lastError',
  'carriedAttempt',
  'breakevenFloor',
  'breakevenApplied',
  'breakevenProvisional',
  'ladderRungApplied',
] as const;

const BREAKEVEN_STATE_FIELDS = [
  'breakevenFloor',
  'breakevenApplied',
  'breakevenProvisional',
  'ladderRungApplied',
] as const;

export function mergeRuntimeState(
  fresh: ConditionalState | null | undefined,
  memory: ConditionalState,
): ConditionalState {
  const out: ConditionalState = { ...(fresh ?? {}) };
  for (const key of ENGINE_OWNED_STATE_FIELDS) {
    if ((BREAKEVEN_STATE_FIELDS as readonly string[]).includes(key)) continue;
    const v = memory[key];
    if (v !== undefined) {
      (out as Record<string, unknown>)[key] = v;
    }
  }
  if (memory.breakevenFloor !== undefined) {
    for (const key of BREAKEVEN_STATE_FIELDS) {
      (out as Record<string, unknown>)[key] = memory[key];
    }
  }
  const attempts = Math.max(fresh?.attempts ?? 0, memory.attempts ?? 0);
  if (attempts > 0 || memory.attempts !== undefined) out.attempts = attempts;
  return out;
}

export function backstopOrphaned(args: {
  backstop: { spec: ConditionalRow['spec']; state: ConditionalState | null };
  tpLegs: readonly { status: string }[];
  tpChildInFlight: boolean;
  tpClosed: number;
}): boolean {
  if (!isBreakevenBackstop(args.backstop.spec)) return false;
  return breakevenBackstopRetired({
    backstop: args.backstop,
    tpLive: args.tpLegs.some((l) => isLiveLegStatus(l.status)),
    tpChildInFlight: args.tpChildInFlight,
    tpClosed: args.tpClosed,
  });
}

export function shouldReapOcoSiblings(
  row: Pick<ConditionalRow, 'marketType' | 'kind' | 'spec' | 'groupId'>,
  outcome: ExecOutcome,
): boolean {
  if (!outcome.ok || !outcome.placed) return false;
  if (outcome.closeComplete !== true) return false;
  return (
    (row.marketType === 'perp' || row.marketType === 'option') &&
    (row.kind === 'tp' || row.kind === 'sl') &&
    row.spec.kind !== 'entry' &&
    row.spec.kind !== 'timed_close' &&
    Number(row.spec.ratioPct) === 100 &&
    Boolean(row.groupId)
  );
}

export function shouldCheckStagedTpSpent(
  row: Pick<ConditionalRow, 'marketType' | 'kind' | 'spec' | 'groupId'>,
  outcome: ExecOutcome,
): boolean {
  if (!outcome.ok || !outcome.placed) return false;
  if (outcome.closeComplete !== true) return false;
  return (
    (row.marketType === 'perp' || row.marketType === 'option') &&
    (row.kind === 'tp' || row.kind === 'sl') &&
    row.spec.kind !== 'entry' &&
    row.spec.kind !== 'timed_close' &&
    Number(row.spec.ratioPct) < 100 &&
    Boolean(row.groupId)
  );
}

export function frozenBaseQtyFor(
  row: Pick<ConditionalRow, 'marketType' | 'spec'>,
  sourceStatus: string,
  sourceFilled: number,
): string | undefined {
  if (!marketProfileOf(row).freezesBaseOnTerminalSource) return undefined;
  if (row.spec.kind !== 'tp' && row.spec.kind !== 'sl') return undefined;
  if (row.spec.baseQty !== undefined) return undefined;
  if ((OPEN_STATUSES as readonly string[]).includes(sourceStatus)) {
    return undefined;
  }
  if (!(sourceFilled > 0)) return undefined;
  return decStr(sourceFilled);
}

export function rearmDelayMs(rearms: number): number {
  const i = Math.min(Math.max(rearms - 1, 0), REARM_BACKOFF_MS.length - 1);
  return REARM_BACKOFF_MS[i] ?? 900_000;
}

export function expiryNotice(
  row: Pick<ConditionalRow, 'kind' | 'spec'>,
): { triggerPrice?: string } | undefined {
  if (row.kind !== 'entry') return undefined;
  return row.spec.kind === 'entry'
    ? { triggerPrice: row.spec.trigger.price }
    : {};
}

export class ConditionalOrderMonitor {
  private tracked = new Map<string, Tracked>();
  private accounts = new Map<string, AccountRow>();
  private pollSources = new Map<string, FillSource>();
  private pollTimer?: ReturnType<typeof setInterval>;
  private ttlTimer?: ReturnType<typeof setInterval>;
  private breakevenTimer?: ReturnType<typeof setInterval>;
  private polling = false;
  private stopping = false;
  private inflight = new Set<Promise<void>>();
  private pollCursor: string | null = null;
  private activationProbes = new Map<string, number>();
  private activationProbeOutcomes = new Map<
    string,
    'zero' | 'gone' | 'failed'
  >();
  private pendingAlerted = new Set<string>();
  private planTriggeredSince = new Map<string, number>();
  private notifiedSoftFailures = new Set<string>();
  private stagedReapChecks = new Map<string, number>();
  private backstopOrphanChecks = new Map<string, number>();
  private perpTickCache = new Map<string, { tick: number; ts: number }>();
  private readonly ttlSweeper: OrderTtlSweeper;
  private readonly breakeven: BreakevenRatchet<Tracked>;
  private readonly entryExecutor: EntryExecutor;

  constructor(
    private readonly bus: PriceBus,
    private readonly executor: ConditionalExecutor,
  ) {
    this.entryExecutor = new EntryExecutor(executor);
    this.ttlSweeper = new OrderTtlSweeper(executor, {
      accountsFor: (ids) => this.accountsFor(ids),
      cleanupLocal: (id) => this.cleanupLocal(id),
      isStopping: () => this.stopping,
    });
    this.breakeven = new BreakevenRatchet(this.tracked, {
      accountsFor: (ids) => this.accountsFor(ids),
      currentPrice: (t, account) => this.currentPrice(t, account),
      perpTick: (row, account) => this.perpTick(row, account),
      isStopping: () => this.stopping,
    });
  }

  private readonly instanceGuard = new InstanceGuard('engine:monitor:instance');

  private readonly liveness = new LivenessKey(
    redis,
    ENGINE_MONITOR_ALIVE_KEY,
    ENGINE_MONITOR_ALIVE_TTL_MS,
  );

  async start(): Promise<void> {
    await this.instanceGuard.start();
    await this.poll().catch((e) => {
      console.error(`[monitor] initial poll failed: ${errMsg(e)}`);
    });
    this.pollTimer = setInterval(() => {
      void this.poll().catch((e) => {
        console.warn(`[monitor] poll failed: ${errMsg(e)}`);
      });
    }, POLL_MS);
    this.ttlTimer = setInterval(() => {
      void this.ttlSweeper.ttlScan().catch((e) => {
        console.warn(`[monitor] ttl scan failed: ${errMsg(e)}`);
      });
    }, TTL_SCAN_MS);
    this.breakevenTimer = setInterval(() => {
      void this.breakevenSweep().catch((e) => {
        console.warn(`[monitor] breakeven sweep failed: ${errMsg(e)}`);
      });
    }, BREAKEVEN_SWEEP_MS);
    console.log('[monitor] started');
  }

  async stop(): Promise<void> {
    this.stopping = true;
    await this.liveness.stop();
    await this.instanceGuard.stop();
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.ttlTimer) clearInterval(this.ttlTimer);
    if (this.breakevenTimer) clearInterval(this.breakevenTimer);
    for (const t of this.tracked.values()) {
      if (t.retryTimer) clearTimeout(t.retryTimer);
      for (const fn of t.unsubs) fn();
    }
    await Promise.allSettled([...this.inflight]);
    this.tracked.clear();
    this.activationProbes.clear();
    this.activationProbeOutcomes.clear();
    this.pendingAlerted.clear();
    this.planTriggeredSince.clear();
    this.ttlSweeper.clearAttempts();
    this.stagedReapChecks.clear();
    this.backstopOrphanChecks.clear();
    console.log('[monitor] stopped');
  }

  private async poll(): Promise<void> {
    if (this.polling || this.stopping) return;
    this.polling = true;
    const done = beginCycle('conditional_orders', 'conditional_order_poll');
    try {
      const cursor = this.pollCursor;
      const rows = await db.query.conditionalOrders.findMany({
        where: and(
          inArray(conditionalOrders.marketType, ['option', 'perp']),
          inArray(conditionalOrders.status, LIVE_LEG_STATUSES),
          ...(cursor ? [gt(conditionalOrders.id, cursor)] : []),
        ),
        orderBy: asc(conditionalOrders.id),
        limit: POLL_BATCH,
      });
      const pageEnd =
        rows.length === POLL_BATCH ? (rows[rows.length - 1]?.id ?? null) : null;
      this.pollCursor = pageEnd;

      const sourceIds = [
        ...new Set(
          rows.flatMap((r) =>
            r.status === 'active' &&
            (r.kind === 'tp' || r.kind === 'sl') &&
            r.sourceOrderId
              ? [r.sourceOrderId]
              : [],
          ),
        ),
      ];
      const sourceById = new Map<string, FillSource>();
      if (sourceIds.length) {
        const srcRows = await db.query.orders.findMany({
          where: inArray(orders.id, sourceIds),
          columns: {
            id: true,
            avgFillPrice: true,
            filledQuantity: true,
            status: true,
          },
        });
        for (const s of srcRows) sourceById.set(s.id, s);
      }
      this.pollSources = sourceById;
      const accountIds = [...new Set(rows.map((r) => r.exchangeAccountId))];
      this.accounts.clear();
      if (accountIds.length) {
        const accounts = await db.query.exchangeAccounts.findMany({
          where: inArray(exchangeAccounts.id, accountIds),
        });
        for (const a of accounts) this.accounts.set(a.id, a);
      }

      void this.liveness.beat();
      const seen = new Set<string>();
      const now = Date.now();
      for (const row of rows) {
        seen.add(row.id);
        await this.pollOne(row, now);
        void this.liveness.beat();
      }

      for (const [id, t] of this.tracked) {
        if (seen.has(id)) continue;
        if (cursor !== null && id <= cursor) continue;
        if (pageEnd !== null && id > pageEnd) continue;
        if (t.retryTimer) clearTimeout(t.retryTimer);
        for (const fn of t.unsubs) fn();
        this.tracked.delete(id);
        this.activationProbes.delete(id);
        this.activationProbeOutcomes.delete(id);
        this.pendingAlerted.delete(id);
        this.planTriggeredSince.delete(id);
      }
    } finally {
      this.polling = false;
      done();
    }
  }

  private async pollOne(row: ConditionalRow, now: number): Promise<void> {
    const loaded = this.accounts.get(row.exchangeAccountId);
    const account = ownedAccount(loaded, row);
    if (loaded && !account) return;
    if (account?.status !== 'active') {
      await this.finalize(row.id, 'canceled', 'account_inactive');
      return;
    }
    await inAccountContext(account, () => this.pollRow(row, account, now));
  }

  private async pollRow(
    row: ConditionalRow,
    account: AccountRow,
    now: number,
  ): Promise<void> {
    if (
      row.expiresAt &&
      row.expiresAt.getTime() <= now &&
      row.status !== 'triggered'
    ) {
      this.notifyExpired(row, account);
      await this.finalize(row.id, 'expired');
      return;
    }

    let t = this.tracked.get(row.id);
    if (!t) {
      t = {
        row,
        state: row.state ?? {},
        unsubs: [],
        executing: false,
        lastStatePersist: 0,
        cycleAttempts: 0,
        rearms: 0,
        rearmUntil: 0,
        entryWaits: 0,
      };
      this.tracked.set(row.id, t);
      if (row.status === 'active') this.subscribeFeeds(t, account);
    } else {
      const wasStatus = t.row.status;
      if (row.revision > t.row.revision) {
        if (!t.executing) t.state = row.state ?? {};
        t.row = row;
      } else if (row.revision === t.row.revision) {
        t.row = row;
      }
      if (wasStatus === 'pending' && row.status === 'active') {
        this.subscribeFeeds(t, account);
      }
    }

    if (row.status === 'pending') {
      await this.checkActivation(t, account);
    } else if (row.status === 'active') {
      if (row.kind === 'tp' || row.kind === 'sl') {
        await this.checkFillRescale(
          t,
          account,
          row.sourceOrderId
            ? this.pollSources.get(row.sourceOrderId)
            : undefined,
        ).catch((e) => {
          console.warn(
            `[monitor] fill rescale check failed id=${row.id}: ${errMsg(e)}`,
          );
        });
      }
      if (
        (row.kind === 'sl' || row.kind === 'tp') &&
        (row.marketType === 'perp' || row.marketType === 'option') &&
        row.groupId &&
        !t.executing
      ) {
        await this.recheckStagedTpReap(t).catch((e) => {
          console.warn(
            `[monitor] staged tp recheck failed id=${row.id}: ${errMsg(e)}`,
          );
        });
        if (!this.tracked.has(row.id)) return;
      }
      if (
        isBreakevenBackstop(row.spec) &&
        row.groupId &&
        !t.executing &&
        !breakevenBackstopArmed(row.spec, t.state)
      ) {
        await this.recheckBackstopOrphan(t).catch((e) => {
          console.warn(
            `[monitor] backstop orphan recheck failed id=${row.id}: ${errMsg(e)}`,
          );
        });
        if (!this.tracked.has(row.id)) return;
      }
      if (row.kind === 'timed_close') {
        if (row.triggerAt && row.triggerAt.getTime() <= now) {
          this.fire(t, account);
        }
      } else {
        this.evaluate(t, account);
      }
    } else if (
      row.status === 'triggered' &&
      !t.executing &&
      t.rearmUntil <= now
    ) {
      this.launchExecution(t, account);
    }
  }

  private async checkActivation(
    t: Tracked,
    account: AccountRow,
  ): Promise<void> {
    const row = t.row;
    if (row.kind !== 'tp' && row.kind !== 'sl') {
      if (await this.updateStatus(t, 'active')) this.subscribeFeeds(t, account);
      return;
    }
    if (!row.sourceOrderId) {
      if (row.planRequestId) {
        await this.checkPlanActivation(t, account, row.planRequestId);
        return;
      }
      await this.finalize(row.id, 'canceled', 'no_source_order');
      return;
    }
    const src = await db.query.orders.findFirst({
      where: eq(orders.id, row.sourceOrderId),
      columns: {
        id: true,
        status: true,
        type: true,
        filledQuantity: true,
        avgFillPrice: true,
        exchange: true,
        symbol: true,
        marketType: true,
        exchangeOrderId: true,
        clientOrderId: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    if (!src) {
      await this.finalize(row.id, 'canceled', 'source_missing');
      return;
    }
    let filled = Number(src.filledQuantity);
    let avgFillPrice = src.avgFillPrice;
    let srcStatus: string = src.status;

    const now = Date.now();
    const terminalUnfilled =
      !(filled > 0) && (src.status === 'canceled' || src.status === 'expired');
    const terminalAgeMs = now - src.updatedAt.getTime();
    let probeOutcome: 'none' | 'zero' | 'gone' | 'failed' = 'none';
    if (
      !(filled > 0) &&
      ((OPEN_STATUSES as readonly string[]).includes(src.status) ||
        src.status === 'filled' ||
        (terminalUnfilled && terminalAgeMs >= SOURCE_UNFILLED_SETTLE_MS))
    ) {
      const lastProbe = this.activationProbes.get(row.id) ?? 0;
      if (now - lastProbe >= ACTIVATION_PROBE_MS) {
        this.activationProbes.set(row.id, now);
        const probed = await this.executor.probeSourceFill(account, src);
        probeOutcome =
          probed === 'gone'
            ? 'gone'
            : probed === undefined
              ? 'failed'
              : probed > 0
                ? 'none'
                : 'zero';
        if (probeOutcome !== 'none') {
          this.activationProbeOutcomes.set(row.id, probeOutcome);
        }
        if (typeof probed === 'number' && probed > 0) {
          filled = probed;
          const refreshed = await db.query.orders.findFirst({
            where: eq(orders.id, src.id),
            columns: { avgFillPrice: true, status: true },
          });
          avgFillPrice = refreshed?.avgFillPrice ?? null;
          if (refreshed?.status) srcStatus = refreshed.status;
          console.warn(
            `[monitor] leg activated by engine probe id=${row.id} kind=${row.kind} source=${src.id} filled=${filled}（api 对账未回写）`,
          );
        }
      }
      const pendingSince = row.planRequestId
        ? Math.max(row.createdAt.getTime(), src.createdAt.getTime())
        : row.createdAt.getTime();
      const lastOutcome = this.activationProbeOutcomes.get(row.id);
      if (
        !(filled > 0) &&
        !terminalUnfilled &&
        pendingActivationAlertDue({
          pendingMs: now - pendingSince,
          sourceStatus: src.status,
          sourceType: src.type,
          lastProbe: lastOutcome,
        }) &&
        !this.pendingAlerted.has(row.id)
      ) {
        this.pendingAlerted.add(row.id);
        console.error(
          `[ALERT][monitor] protective leg still pending id=${row.id} kind=${row.kind} symbol=${row.symbol} source=${src.id} srcStatus=${src.status} srcType=${src.type} probe=${lastOutcome ?? 'never'} ageSec=${Math.round((now - pendingSince) / 1000)}`,
        );
      }
    }

    if (filled > 0) {
      await this.applyFillRescale(
        t,
        account,
        avgFillPrice,
        frozenBaseQtyFor(t.row, srcStatus, filled),
      );
      if (!(await this.updateStatus(t, 'active'))) return;
      this.subscribeFeeds(t, account);
      this.activationProbes.delete(row.id);
      this.activationProbeOutcomes.delete(row.id);
      this.pendingAlerted.delete(row.id);
      console.log(`[monitor] leg activated id=${row.id} kind=${row.kind}`);
      return;
    }
    if (src.status === 'rejected') {
      await this.finalize(row.id, 'canceled', 'source_unfilled');
      return;
    }
    if (!terminalUnfilled) return;
    const localFillQty = await this.localFillQty(src.id);
    const action = sourceUnfilledAction({
      terminalAgeMs,
      localFillQty: localFillQty ?? Number.POSITIVE_INFINITY,
      probe: probeOutcome,
    });
    if (action === 'finalize') {
      await this.finalize(row.id, 'canceled', 'source_unfilled');
      return;
    }
    if (
      localFillQty !== undefined &&
      localFillQty > 0 &&
      !this.pendingAlerted.has(row.id)
    ) {
      this.pendingAlerted.add(row.id);
      console.error(
        `[ALERT][monitor] source order ${src.status} with zero filledQuantity but local fills=${localFillQty}; holding leg id=${row.id} kind=${row.kind} symbol=${row.symbol} source=${src.id}`,
      );
    }
  }

  private async localFillQty(orderId: string): Promise<number | undefined> {
    const rows = await db
      .select({ qty: sql<string | null>`sum(${fills.quantity})` })
      .from(fills)
      .where(eq(fills.orderId, orderId))
      .catch(() => undefined);
    return rows ? Number(rows[0]?.qty ?? 0) : undefined;
  }

  private async checkPlanActivation(
    t: Tracked,
    account: AccountRow,
    planRequestId: string,
  ): Promise<void> {
    const row = t.row;
    const ledger = await db.query.perpPlanOrderRequests.findFirst({
      where: eq(perpPlanOrderRequests.id, planRequestId),
      columns: { id: true, status: true, planOrderId: true, symbol: true },
    });
    const child =
      ledger?.status === 'triggered'
        ? await db.query.orders.findFirst({
            where: eq(orders.planRequestId, planRequestId),
            columns: { id: true },
          })
        : undefined;
    const decided = planActivationAction({ ledger, hasChild: !!child });
    if (decided.action === 'finalize') {
      await this.finalize(row.id, 'canceled', decided.reason);
      return;
    }
    const now = Date.now();
    if (decided.action === 'bind' || decided.action === 'awaitChild') {
      if (child) {
        if (
          !(await this.casUpdate(
            t,
            { sourceOrderId: child.id },
            isNull(conditionalOrders.sourceOrderId),
          ))
        ) {
          return;
        }
        t.row = { ...t.row, sourceOrderId: child.id };
        this.planTriggeredSince.delete(row.id);
        this.activationProbeOutcomes.delete(row.id);
        this.pendingAlerted.delete(row.id);
        console.log(
          `[monitor] plan leg bound to source id=${row.id} planRequest=${planRequestId} source=${child.id}`,
        );
        await this.checkActivation(t, account);
        return;
      }
      const since = this.planTriggeredSince.get(row.id) ?? now;
      this.planTriggeredSince.set(row.id, since);
      if (
        now - since > PLAN_TRIGGERED_NO_CHILD_ALERT_MS &&
        !this.pendingAlerted.has(row.id)
      ) {
        this.pendingAlerted.add(row.id);
        console.error(
          `[ALERT][monitor] plan triggered but no child order id=${row.id} kind=${row.kind} symbol=${row.symbol} planRequest=${planRequestId} ageSec=${Math.round((now - since) / 1000)}`,
        );
      }
      return;
    }
    if (decided.action === 'wait') return;
    if (!ledger?.planOrderId) return;
    const lastProbe = this.activationProbes.get(row.id) ?? 0;
    if (now - lastProbe < ACTIVATION_PROBE_MS) return;
    this.activationProbes.set(row.id, now);
    const verdict = await this.executor.probePlanTrigger(account, {
      planRequestId,
      planOrderId: ledger.planOrderId,
      symbol: ledger.symbol,
    });
    if (verdict === 'canceled') {
      await this.finalize(row.id, 'canceled', 'plan_canceled');
      return;
    }
    if (verdict === 'claimed') {
      const refreshed = await db.query.conditionalOrders.findFirst({
        where: eq(conditionalOrders.id, row.id),
      });
      if (refreshed?.sourceOrderId) {
        t.row = refreshed;
        this.activationProbes.delete(row.id);
        await this.checkActivation(t, account);
      }
    }
  }

  private async applyFillRescale(
    t: Tracked,
    account: AccountRow,
    avgFillPrice: string | null,
    frozenBaseQty?: string,
  ): Promise<void> {
    const spec = t.row.spec;
    if (spec.kind !== 'tp' && spec.kind !== 'sl') return;
    const sourceOrderId = t.row.sourceOrderId;
    if (!sourceOrderId) return;
    const freeze = frozenBaseQty !== undefined && spec.baseQty === undefined;
    if (
      !freeze &&
      avgFillPrice &&
      t.state.lastRescaledAvgPrice === avgFillPrice
    ) {
      return;
    }
    const manual = new Set(t.state.manualOverrideFields ?? []);
    const tick = marketProfileOf(t.row).reanchorAlignsToContractTick
      ? await this.perpTick(t.row, account)
      : undefined;
    const rescale = rescaleSpecByFill({
      anchorPremium: spec.anchorPremium,
      avgFillPrice,
      ...(spec.trigger ? { source: spec.trigger.source } : {}),
      ...(!spec.trailing && spec.trigger?.price !== undefined
        ? { triggerPrice: spec.trigger.price }
        : {}),
      ...(spec.trigger?.absolute ? { absolute: true } : {}),
      ...(spec.trailing ? { activationPrice: legActivationPrice(spec) } : {}),
      ...(spec.trailing?.hardStopPrice !== undefined
        ? { hardStopPrice: spec.trailing.hardStopPrice }
        : {}),
      ...(spec.trailing?.callbackAbs !== undefined
        ? { callbackAbs: spec.trailing.callbackAbs }
        : {}),
      ...(tick !== undefined && spec.trigger
        ? { tick, direction: spec.trigger.direction }
        : {}),
    });
    if (!rescale && !freeze) return;
    const next = structuredClone(spec);
    if (rescale) {
      next.anchorPremium = rescale.anchorPremium;
      if (
        next.trigger &&
        rescale.triggerPrice &&
        !manual.has('trigger.price')
      ) {
        next.trigger = { ...next.trigger, price: rescale.triggerPrice };
      }
      if (
        next.trailing &&
        rescale.activationPrice &&
        !manual.has('trailing.activationPrice') &&
        !t.state.trailingActivated
      ) {
        next.trailing = {
          ...next.trailing,
          activationPrice: rescale.activationPrice,
        };
      }
      if (
        next.trailing &&
        rescale.hardStopPrice &&
        !manual.has('trailing.hardStopPrice')
      ) {
        next.trailing = {
          ...next.trailing,
          hardStopPrice: rescale.hardStopPrice,
        };
      }
    }
    if (freeze) {
      next.baseQty = frozenBaseQty;
      next.baseManualClosed = '0';
    }
    const polled: ConditionalState = {
      ...t.state,
      ...(avgFillPrice ? { lastRescaledAvgPrice: avgFillPrice } : {}),
    };
    const state = rescale
      ? breakevenStateAfterRescale(spec, polled, manual)
      : polled;
    let outcome: { acquired: boolean; value?: boolean };
    try {
      const outer = await withRequiredLock(
        closeLockKey(t.row.exchangeAccountId, t.row.symbol),
        RESCALE_LOCK_TTL_MS,
        async () =>
          withRequiredLock(
            tpslOrderLockKey(sourceOrderId),
            RESCALE_LOCK_TTL_MS,
            async () =>
              this.casUpdate(t, { spec: next, state, amendedAt: new Date() }),
          ),
      );
      outcome = outer.acquired
        ? outer.value.acquired
          ? { acquired: true, value: outer.value.value }
          : { acquired: false }
        : { acquired: false };
    } catch (e) {
      console.warn(
        `[monitor] fill rescale skipped (lock unavailable) id=${t.row.id}: ${errMsg(e)}`,
      );
      return;
    }
    if (!outcome.acquired || !outcome.value) return;
    t.row = { ...t.row, spec: next };
    t.state = state;
    if (rescale) {
      console.log(
        `[audit] conditional anchored to fill id=${t.row.id} kind=${t.row.kind} anchor ${spec.anchorPremium} -> ${rescale.anchorPremium} trigger ${spec.trigger?.price ?? '-'} -> ${rescale.triggerPrice ?? '-'}${tick !== undefined ? ` tick=${tick}` : ''}`,
      );
    }
    if (freeze) {
      console.log(
        `[audit] conditional base frozen id=${t.row.id} kind=${t.row.kind} baseQty=${frozenBaseQty}（源单终态，分批止盈收割可用）`,
      );
    }
  }

  private async checkFillRescale(
    t: Tracked,
    account: AccountRow,
    prefetched?: FillSource,
  ): Promise<void> {
    const spec = t.row.spec;
    if (spec.kind !== 'tp' && spec.kind !== 'sl') return;
    if (!t.row.sourceOrderId) return;
    const src =
      prefetched ??
      (await db.query.orders.findFirst({
        where: eq(orders.id, t.row.sourceOrderId),
        columns: { avgFillPrice: true, filledQuantity: true, status: true },
      }));
    const filled = Number(src?.filledQuantity ?? 0);
    if (!src || !(filled > 0)) return;
    const frozen = frozenBaseQtyFor(t.row, src.status, filled);
    const avgChanged =
      Boolean(src.avgFillPrice) &&
      t.state.lastRescaledAvgPrice !== src.avgFillPrice;
    if (!avgChanged && frozen === undefined) return;
    await this.applyFillRescale(t, account, src.avgFillPrice, frozen);
  }

  private async perpTick(
    row: ConditionalRow,
    account: AccountRow,
  ): Promise<number | undefined> {
    const marketEnv: MarketEnv = marketEnvFor(row.exchange, account.simulated);
    const key = `${row.exchange}:${marketEnv}:${row.symbol}`;
    const hit = this.perpTickCache.get(key);
    if (hit && Date.now() - hit.ts < PERP_TICK_CACHE_MS) return hit.tick;
    try {
      const list = await withTimeout(
        getPublicClient(row.exchange, marketEnv).getInstruments('perp'),
        10_000,
      );
      const found = list.find((i) => i.ref.symbol === row.symbol);
      const tick = Number(found?.tickSize ?? 0);
      if (!(tick > 0)) return undefined;
      this.perpTickCache.set(key, { tick, ts: Date.now() });
      return tick;
    } catch (e) {
      console.warn(
        `[monitor] perp tick unavailable ${row.symbol}: ${errMsg(e)}（重锚按未对齐价）`,
      );
      return undefined;
    }
  }

  private specTrigger(t: Tracked): ConditionalTrigger | LegTrigger | undefined {
    const spec = t.row.spec;
    return spec.kind === 'timed_close' ? undefined : spec.trigger;
  }

  private subscribeFeeds(t: Tracked, account: AccountRow): void {
    if (t.unsubs.length) return;
    const trigger = this.specTrigger(t);
    if (!trigger) return;
    const row = t.row;
    const marketEnv = marketEnvFor(row.exchange, account.simulated);
    const onTick = (): void => this.evaluate(t, account);
    t.unsubs.push(
      ...marketProfileOf(row).subscribeFeeds(
        this.feedPorts(),
        row,
        trigger,
        marketEnv,
        onTick,
      ),
    );
  }

  private feedPorts(): FeedPorts {
    return {
      bus: this.bus,
      markOrLast: (symbol, ticker) => this.markOrLast(symbol, ticker),
      perpIndexPrice: (marketEnv, ref) => this.perpIndexPrice(marketEnv, ref),
    };
  }

  private perpIndexPrice(
    marketEnv: MarketEnv,
    ref: InstrumentRef,
  ): number | undefined {
    const ticker = this.bus.lastTicker(marketEnv, ref, INDEX_MAX_AGE_MS);
    const price = Number(ticker?.indexPrice);
    if (!(price > 0)) return undefined;
    const at = Number(ticker?.indexTs ?? ticker?.ts ?? 0);
    return isFresh(at, Date.now(), INDEX_MAX_AGE_MS) ? price : undefined;
  }

  private currentPrice(t: Tracked, account: AccountRow): number | undefined {
    const trigger = this.specTrigger(t);
    if (!trigger) return undefined;
    const row = t.row;
    const marketEnv = marketEnvFor(row.exchange, account.simulated);
    return marketProfileOf(row).currentPrice(
      this.feedPorts(),
      row,
      trigger,
      marketEnv,
    );
  }

  private evaluate(t: Tracked, account: AccountRow): void {
    if (this.stopping || t.executing || t.row.status !== 'active') return;
    if (t.rearmUntil > Date.now()) return;
    const spec = t.row.spec;
    if (spec.kind === 'timed_close' || spec.kind === 'entry') {
      if (spec.kind === 'entry') this.evaluateFixed(t, account);
      return;
    }
    if (spec.trailing) {
      this.evaluateTrailing(t, account);
      return;
    }
    this.evaluateFixed(t, account);
  }

  private evaluateFixed(t: Tracked, account: AccountRow): void {
    const trigger = this.specTrigger(t);
    if (!trigger) return;
    const price = this.currentPrice(t, account);
    if (price === undefined) return;
    const spec = t.row.spec;
    const line =
      spec.kind === 'tp' || spec.kind === 'sl'
        ? legEffectiveTriggerPrice(spec, t.state)
        : trigger.price;
    if (line === undefined) return;
    const level = Number(line);
    if (!(level > 0)) return;
    const hit =
      trigger.direction === 'risesTo' ? price >= level : price <= level;
    if (hit) this.fire(t, account, { triggerPrice: level, observed: price });
  }

  private evaluateTrailing(t: Tracked, account: AccountRow): void {
    const spec = t.row.spec;
    if (spec.kind !== 'tp' && spec.kind !== 'sl') return;
    const trailing = spec.trailing;
    const trigger = this.specTrigger(t);
    if (!trailing || !trigger) return;
    const price = this.currentPrice(t, account);
    if (price === undefined) return;
    const favorableUp = legFavorableUp(spec);
    const floorRaw = legBreakevenFloor(t.state);
    const breakevenFloor = trailingEffectiveFloor({
      favorableUp,
      ...(trailing.hardStopPrice !== undefined
        ? { hardStop: Number(trailing.hardStopPrice) }
        : {}),
      ...(floorRaw !== undefined ? { breakevenFloor: Number(floorRaw) } : {}),
    });

    if (!t.state.trailingActivated) {
      const activation = Number(legActivationPrice(spec));
      const activated = favorableUp ? price >= activation : price <= activation;
      if (!activated) {
        if (
          breakevenFloor !== undefined &&
          trailingHit(favorableUp, price, breakevenFloor)
        ) {
          this.fire(t, account, {
            triggerPrice: breakevenFloor,
            observed: price,
          });
        }
        return;
      }
      t.state.trailingActivated = true;
      t.state.trailingExtreme = String(price);
      void this.persistState(t, true);
      console.log(
        `[monitor] trailing activated id=${t.row.id} price=${price} activation=${legActivationPrice(spec)}`,
      );
      return;
    }

    const extreme = Number(t.state.trailingExtreme ?? price);
    if (favorableUp ? price > extreme : price < extreme) {
      t.state.trailingExtreme = String(price);
      void this.persistState(t, false);
    }
    const current = Number(t.state.trailingExtreme ?? extreme);
    const level = trailingTriggerLevel({
      favorableUp,
      extreme: current,
      ...(trailing.callbackPct !== undefined
        ? { callbackPct: Number(trailing.callbackPct) }
        : {}),
      ...(trailing.callbackAbs !== undefined
        ? { callbackAbs: Number(trailing.callbackAbs) }
        : {}),
      ...(breakevenFloor !== undefined ? { breakevenFloor } : {}),
    });
    if (trailingHit(favorableUp, price, level)) {
      this.fire(t, account, { triggerPrice: level, observed: price });
    }
  }

  private fire(
    t: Tracked,
    account: AccountRow,
    ctx?: { triggerPrice: number; observed: number },
  ): void {
    if (t.executing || this.stopping) return;
    if (t.rearmUntil > Date.now()) return;
    t.executing = true;
    const task = (async () => {
      const updated = await this.casUpdate(
        t,
        { status: 'triggered' },
        eq(conditionalOrders.status, 'active'),
      );
      if (!updated) {
        t.executing = false;
        return;
      }
      t.row = { ...t.row, status: 'triggered' };
      if (ctx) t.triggerPrice = ctx.triggerPrice;
      console.log(
        `[audit] conditional triggered id=${t.row.id} kind=${t.row.kind}${roleTag(t.row)} symbol=${t.row.symbol}${ctx ? ` trigger=${ctx.triggerPrice} observed=${ctx.observed}` : ''}`,
      );
      await this.execute(t, account);
    })().catch((e) => {
      if (t.row.status === 'triggered') {
        void this.onExecuteThrew(t, account, e, 'fire');
      } else {
        t.executing = false;
        console.error(
          `[ALERT][monitor] fire failed id=${t.row.id}: ${errMsg(e)}`,
        );
      }
    });
    this.trackInflight(task);
  }

  private async onExecuteThrew(
    t: Tracked,
    account: AccountRow,
    e: unknown,
    where: string,
  ): Promise<void> {
    console.error(
      `[ALERT][monitor] ${where} execute threw id=${t.row.id}: ${errMsg(e)}`,
    );
    try {
      await this.failOrRetry(t, account, `execute_threw: ${errMsg(e)}`, {
        retriable: true,
        soft: false,
        keepGeneration: true,
      });
    } catch (e2) {
      t.executing = false;
      console.error(
        `[ALERT][monitor] failOrRetry threw after ${where} id=${t.row.id}: ${errMsg(e2)}`,
      );
    }
  }

  private launchExecution(t: Tracked, account: AccountRow): void {
    if (t.executing) return;
    t.executing = true;
    this.trackInflight(
      this.execute(t, account).catch((e) =>
        this.onExecuteThrew(t, account, e, 'launch'),
      ),
    );
  }

  private trackInflight(p: Promise<void>): void {
    this.inflight.add(p);
    void p.finally(() => this.inflight.delete(p));
  }

  private async execute(t: Tracked, account: AccountRow): Promise<void> {
    return inAccountContext(account, () => this.executeMeasured(t, account));
  }

  private async executeMeasured(
    t: Tracked,
    account: AccountRow,
  ): Promise<void> {
    return measureTask(
      'conditional_orders',
      'conditional_order_execute',
      () => this.executeInner(t, account),
      {
        discrete: true,
        props: () => ({
          exchange: account.exchange,
          spec_kind: t.row.spec.kind,
          attempt: t.state.attempts ?? 0,
        }),
      },
    );
  }

  private async executeInner(t: Tracked, account: AccountRow): Promise<void> {
    const row = t.row;
    const spec = row.spec;
    const attempt = t.state.attempts ?? 0;

    if (spec.kind === 'entry') {
      const outcome = await this.entryExecutor.executeEntry({
        row,
        account,
        order: spec.order,
        attempt,
      });
      await this.settle(t, account, outcome);
      return;
    }

    if (spec.kind === 'timed_close') {
      await this.executeTimedClose(t, account, attempt);
      return;
    }

    const trigger = spec.trigger;
    const trailingLeg = 'trailing' in spec && spec.trailing !== undefined;
    const premiumBasePx = marketProfileOf(row).limitBaseFollowsTrigger(
      trigger?.source,
    )
      ? t.triggerPrice !== undefined
        ? decStr(t.triggerPrice)
        : trailingLeg
          ? undefined
          : legEffectiveTriggerPrice(spec, t.state)
      : undefined;
    const outcome = await this.executor.executeClose({
      row,
      account,
      ratioPct: Number(spec.ratioPct),
      execution: spec.execution,
      premiumBasePx,
      attempt,
      carried: t.state.carriedAttempt === attempt,
      reason: spec.kind,
    });
    const tpFilledBase =
      outcome.ok && outcome.placed ? Number(outcome.filledBase ?? 0) : 0;
    await this.settle(t, account, outcome, () => {
      if (spec.kind === 'tp' && tpFilledBase > 0) {
        void this.applyBreakeven(row.groupId, row.id).catch((e) => {
          console.warn(`[monitor] breakeven apply failed: ${errMsg(e)}`);
        });
      }
    });
  }

  private async executeTimedClose(
    t: Tracked,
    account: AccountRow,
    attempt: number,
  ): Promise<void> {
    const row = t.row;
    if (row.groupId) {
      try {
        await db
          .update(conditionalOrders)
          .set({
            status: 'canceled',
            error: 'timed_close_reached',
            revision: sql`${conditionalOrders.revision} + 1`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(conditionalOrders.groupId, row.groupId),
              eq(conditionalOrders.kind, 'entry'),
              inArray(conditionalOrders.status, ['pending', 'active']),
            ),
          );
      } catch (e) {
        console.warn(
          `[monitor] timed_close cancel entry failed id=${row.id} group=${row.groupId}: ${errMsg(e)}`,
        );
        await this.failOrRetry(t, account, 'entry_cancel_failed', {
          retriable: true,
          soft: false,
          keepGeneration: true,
        });
        return;
      }

      const entries = await db.query.conditionalOrders.findMany({
        where: and(
          eq(conditionalOrders.groupId, row.groupId),
          eq(conditionalOrders.kind, 'entry'),
        ),
        columns: { id: true, status: true },
      });
      if (entries.some((e) => e.status === 'triggered')) {
        t.entryWaits += 1;
        if (t.entryWaits > ENTRY_WAIT_MAX) {
          console.error(
            `[ALERT][monitor] timed_close gave up waiting entry id=${row.id} group=${row.groupId} waits=${t.entryWaits}`,
          );
          await this.settle(t, account, {
            ok: false,
            retriable: false,
            error: 'entry_in_flight_timeout',
          });
          return;
        }
        console.warn(
          `[monitor] timed_close waits entry in flight id=${row.id} group=${row.groupId} wait=${t.entryWaits}/${ENTRY_WAIT_MAX}`,
        );
        this.scheduleRetry(t, account, ENTRY_WAIT_MS);
        return;
      }
    }
    const linked = await db.query.conditionalOrders.findFirst({
      where: eq(conditionalOrders.id, row.id),
      columns: { sourceOrderId: true },
    });
    const sourceOrderId = linked?.sourceOrderId ?? row.sourceOrderId;
    if (sourceOrderId !== row.sourceOrderId) {
      t.row = { ...t.row, sourceOrderId };
    }
    if (!sourceOrderId) {
      await this.settle(t, account, {
        ok: true,
        placed: false,
        reason: 'entry_never_fired',
      });
      return;
    }
    const src = await db.query.orders.findFirst({
      where: eq(orders.id, sourceOrderId),
    });
    if (!src) {
      await this.settle(t, account, {
        ok: true,
        placed: false,
        reason: 'source_missing',
      });
      return;
    }
    if (
      src.status === 'pending' ||
      src.status === 'open' ||
      src.status === 'partiallyFilled'
    ) {
      const canceled = src.exchangeOrderId
        ? await this.executor.cancelLocalOrder(account, src, 'canceled')
        : await this.executor.cancelLocalOrderByClientId(
            account,
            src,
            'canceled',
          );
      if (canceled === 'failed') {
        console.warn(
          `[monitor] timed_close source cancel failed id=${row.id} order=${src.id}`,
        );
        await this.failOrRetry(t, account, 'source_cancel_failed', {
          retriable: true,
          soft: false,
          keepGeneration: true,
        });
        return;
      }
      if (canceled !== 'canceled' && canceled !== 'gone') {
        console.warn(
          `[monitor] timed_close source fill unverified id=${row.id} order=${src.id} cancel=${canceled}`,
        );
        const code =
          canceled === 'gone_unverified'
            ? 'source_gone_unverified'
            : 'source_fill_unverified';
        await this.failOrRetry(t, account, code, {
          retriable: true,
          soft: false,
          keepGeneration: true,
        });
        return;
      }
    }
    const refreshed = await db.query.orders.findFirst({
      where: eq(orders.id, sourceOrderId),
      columns: { filledQuantity: true },
    });
    if (!(Number(refreshed?.filledQuantity ?? 0) > 0)) {
      await this.settle(t, account, {
        ok: true,
        placed: false,
        reason: 'nothing_filled',
      });
      return;
    }
    const outcome = await this.executor.executeClose({
      row: t.row,
      account,
      ratioPct: 100,
      execution: { type: 'market' },
      attempt,
      reason: 'timed_close',
    });
    await this.settle(t, account, outcome);
  }

  private async settle(
    t: Tracked,
    account: AccountRow,
    outcome: ExecOutcome,
    onDone?: () => void,
  ): Promise<void> {
    const row = t.row;
    if (outcome.ok && outcome.placed) {
      this.notifyExecuted(
        t,
        account,
        outcome.localOrderId,
        outcome.filledBase,
        undefined,
        outcome,
      );
      if (await this.sourceStillOpen(t)) {
        const kept = await this.reactivate(t, account, 'source_still_open', {
          triggeredOrderId: outcome.localOrderId,
        });
        console.log(
          `[audit] conditional executed, keep monitoring id=${row.id} kind=${row.kind}${roleTag(row)} order=${outcome.localOrderId} kept=${kept}`,
        );
        onDone?.();
        return;
      }
      const wrote = await this.casUpdate(t, {
        status: 'done',
        triggeredOrderId: outcome.localOrderId,
        state: t.state,
      });
      if (shouldReapOcoSiblings(row, outcome)) {
        void this.reapOcoSiblings(row).catch((e) => {
          console.warn(
            `[monitor] oco sibling reap failed group=${row.groupId}: ${errMsg(e)}`,
          );
        });
      } else if (shouldCheckStagedTpSpent(row, outcome)) {
        void this.reapStagedTpSiblings(row).catch((e) => {
          console.warn(
            `[monitor] staged tp reap failed group=${row.groupId}: ${errMsg(e)}`,
          );
        });
      }
      if (!wrote) {
        console.error(
          `[ALERT][monitor] done writeback lost (row moved) id=${row.id} kind=${row.kind} order=${outcome.localOrderId}`,
        );
      }
      this.cleanupLocal(row.id);
      console.log(
        `[audit] conditional done id=${row.id} kind=${row.kind}${roleTag(row)} order=${outcome.localOrderId}`,
      );
      onDone?.();
      return;
    }
    if (outcome.ok) {
      if (outcome.reason === 'leg_abandoned') {
        t.executing = false;
        this.cleanupLocal(row.id);
        console.log(
          `[monitor] conditional leg abandoned (re-read next poll) id=${row.id} kind=${row.kind}`,
        );
        return;
      }
      if (SOFT_RETRY_REASONS.has(outcome.reason)) {
        await this.failOrRetry(t, account, outcome.reason, {
          retriable: true,
          soft: true,
          keepGeneration: true,
        });
        return;
      }
      const asDone =
        outcome.reason === 'already_done' ||
        outcome.reason === 'entry_never_fired' ||
        outcome.reason === 'nothing_filled';
      if (
        outcome.reason === 'already_done' &&
        (await this.sourceStillOpen(t))
      ) {
        await this.reactivate(t, account, 'awaiting_more_fill');
        return;
      }
      await this.finalize(row.id, asDone ? 'done' : 'canceled', outcome.reason);
      if (asDone) onDone?.();
      return;
    }

    await this.failOrRetry(t, account, outcome.error, {
      retriable: outcome.retriable,
      soft: false,
      ...(outcome.keepGeneration ? { keepGeneration: true as const } : {}),
      ...(outcome.placedLocalOrderId
        ? { placedLocalOrderId: outcome.placedLocalOrderId }
        : {}),
    });
  }

  private async sourceStillOpen(t: Tracked): Promise<boolean> {
    const row = t.row;
    if (row.kind !== 'tp' && row.kind !== 'sl') return false;
    const spec = row.spec;
    if (spec.kind !== 'tp' && spec.kind !== 'sl') return false;
    if (Number(spec.ratioPct) !== 100) return false;
    if (!row.sourceOrderId) return false;
    if (row.expiresAt && row.expiresAt.getTime() <= Date.now()) return false;
    const src = await db.query.orders.findFirst({
      where: eq(orders.id, row.sourceOrderId),
      columns: { status: true },
    });
    if (!src) return false;
    return (OPEN_STATUSES as readonly string[]).includes(src.status);
  }

  private notifyExecuted(
    t: Tracked,
    account: AccountRow,
    localOrderId: string,
    filledBase?: string,
    postWorkFailed?: boolean,
    basis?: {
      avgFillPrice?: string | undefined;
      entryPrice?: string | undefined;
      positionSide?: 'long' | 'short' | undefined;
      leverage?: number | undefined;
    },
  ): void {
    void notifyConditionalExecuted({
      userId: t.row.userId,
      exchangeAccountId: t.row.exchangeAccountId,
      conditionalId: t.row.id,
      revision: t.row.revision,
      kind: notifyKindOf(t.row),
      symbol: t.row.symbol,
      marketType: t.row.marketType,
      localOrderId,
      ...(t.triggerPrice !== undefined ? { triggerPrice: t.triggerPrice } : {}),
      ...(filledBase !== undefined ? { filledBase } : {}),
      ...(postWorkFailed ? { postWorkFailed: true } : {}),
      ...(basis?.avgFillPrice ? { avgFillPrice: basis.avgFillPrice } : {}),
      ...(basis?.entryPrice ? { entryPrice: basis.entryPrice } : {}),
      ...(basis?.positionSide ? { positionSide: basis.positionSide } : {}),
      ...(basis?.leverage !== undefined ? { leverage: basis.leverage } : {}),
      ...(legThreadKey(t.row) ? { threadKey: legThreadKey(t.row) } : {}),
      account: {
        exchange: account.exchange,
        apiKeyMasked: account.apiKeyMasked,
        simulated: account.simulated,
      },
    });
  }

  private notifyFailed(
    t: Tracked,
    account: AccountRow,
    reason: string,
    keepMonitoring: boolean,
  ): void {
    if (keepMonitoring) {
      const key = `${t.row.id}:${failureCode(reason)}`;
      if (this.notifiedSoftFailures.has(key)) return;
      this.notifiedSoftFailures.add(key);
    }
    void notifyConditionalFailed({
      userId: t.row.userId,
      conditionalId: t.row.id,
      revision: t.row.revision,
      kind: notifyKindOf(t.row),
      symbol: t.row.symbol,
      marketType: t.row.marketType,
      reason,
      keepMonitoring,
      ...(t.triggerPrice !== undefined ? { triggerPrice: t.triggerPrice } : {}),
      ...(legThreadKey(t.row) ? { threadKey: legThreadKey(t.row) } : {}),
      account: {
        exchange: account.exchange,
        apiKeyMasked: account.apiKeyMasked,
        simulated: account.simulated,
      },
    });
  }

  private notifyExpired(row: ConditionalRow, account: AccountRow): void {
    const notice = expiryNotice(row);
    if (!notice) return;
    const price = notice.triggerPrice;
    void notifyConditionalExpired({
      userId: row.userId,
      conditionalId: row.id,
      kind: row.kind,
      symbol: row.symbol,
      marketType: row.marketType,
      ...(price !== undefined ? { triggerPrice: price } : {}),
      ...(legThreadKey(row) ? { threadKey: legThreadKey(row) } : {}),
      account: {
        exchange: account.exchange,
        apiKeyMasked: account.apiKeyMasked,
        simulated: account.simulated,
      },
    });
  }

  private async failOrRetry(
    t: Tracked,
    account: AccountRow,
    error: string,
    opts: {
      retriable: boolean;
      soft: boolean;
      keepGeneration?: true;
      placedLocalOrderId?: string;
    },
  ): Promise<void> {
    const row = t.row;
    const attempts = opts.keepGeneration
      ? (t.state.attempts ?? 0)
      : (t.state.attempts ?? 0) + 1;
    t.state.attempts = attempts;
    t.cycleAttempts += 1;
    const cycle = t.cycleAttempts;
    t.state.lastError = error;
    if (!opts.retriable || cycle >= MAX_ATTEMPTS) {
      if (opts.placedLocalOrderId) {
        await this.casUpdate(t, {
          status: 'done',
          triggeredOrderId: opts.placedLocalOrderId,
          error,
          state: t.state,
        });
        this.notifyExecuted(
          t,
          account,
          opts.placedLocalOrderId,
          undefined,
          true,
        );
        this.cleanupLocal(row.id);
        console.error(
          `[ALERT][monitor] entry placed but post-work exhausted id=${row.id} order=${opts.placedLocalOrderId} attempts=${cycle} error=${error}`,
        );
        return;
      }
      if (
        marketProfileOf(row).noPositionExhausted === 'finalize' &&
        opts.soft &&
        error === 'no_position' &&
        (row.kind === 'tp' || row.kind === 'sl')
      ) {
        this.notifyFailed(t, account, 'position_gone', false);
        await this.finalize(row.id, 'canceled', 'position_gone');
        return;
      }
      if (
        (opts.soft || opts.retriable) &&
        (row.kind === 'tp' || row.kind === 'sl')
      ) {
        console.error(
          `[ALERT][monitor] conditional ${opts.soft ? 'soft-fail' : 'retry-exhausted'}, keep monitoring id=${row.id} kind=${row.kind} symbol=${row.symbol} attempts=${cycle} gen=${attempts} reason=${error}`,
        );
        this.notifyFailed(t, account, error, true);
        if (opts.keepGeneration) t.state.carriedAttempt = attempts;
        await this.reactivate(
          t,
          account,
          error,
          opts.keepGeneration ? { keepGeneration: true } : undefined,
        );
        return;
      }
      if (opts.soft) {
        console.error(
          `[ALERT][monitor] conditional soft-fail exhausted id=${row.id} kind=${row.kind} symbol=${row.symbol} attempts=${cycle} gen=${attempts} reason=${error}`,
        );
        this.notifyFailed(t, account, error, false);
        await this.finalize(row.id, 'canceled', error);
        return;
      }
      await this.casUpdate(t, { status: 'failed', error, state: t.state });
      this.notifyFailed(t, account, error, false);
      this.cleanupLocal(row.id);
      console.error(
        `[ALERT][monitor] conditional FAILED id=${row.id} kind=${row.kind} symbol=${row.symbol} attempts=${cycle} gen=${attempts} error=${error}`,
      );
      return;
    }
    await this.persistState(t, true);
    const backoff =
      RETRY_BACKOFF_MS[Math.min(cycle - 1, RETRY_BACKOFF_MS.length - 1)] ??
      60_000;
    const delay = Math.round(backoff * (0.8 + Math.random() * 0.4));
    console.warn(
      `[monitor] conditional retry id=${row.id} attempt=${cycle} gen=${attempts} in=${delay}ms error=${error}`,
    );
    this.scheduleRetry(t, account, delay);
  }

  private scheduleRetry(t: Tracked, account: AccountRow, delay: number): void {
    if (t.retryTimer) clearTimeout(t.retryTimer);
    t.retryTimer = setTimeout(() => {
      t.retryTimer = undefined;
      if (this.stopping) return;
      this.trackInflight(
        this.execute(t, account).catch((e) =>
          this.onExecuteThrew(t, account, e, 'retry'),
        ),
      );
    }, delay);
  }

  private async reactivate(
    t: Tracked,
    account: AccountRow,
    reason: string,
    extra?: {
      triggeredOrderId?: string;
      keepGeneration?: true;
    },
  ): Promise<boolean> {
    t.rearms += 1;
    t.cycleAttempts = 0;
    if (!extra?.keepGeneration) t.state.attempts = (t.state.attempts ?? 0) + 1;
    t.entryWaits = 0;
    t.triggerPrice = undefined;
    const updated = await this.casUpdate(
      t,
      {
        status: 'active',
        error: reason,
        state: t.state,
        ...(extra?.triggeredOrderId
          ? { triggeredOrderId: extra.triggeredOrderId }
          : {}),
      },
      eq(conditionalOrders.status, 'triggered'),
    );
    if (!updated) {
      t.executing = false;
      this.cleanupLocal(t.row.id);
      return false;
    }
    t.row = { ...t.row, status: 'active', error: reason };
    t.executing = false;
    if (account.status === 'active') this.subscribeFeeds(t, account);
    const cooldown = rearmDelayMs(t.rearms);
    t.rearmUntil = Date.now() + cooldown;
    console.warn(
      `[monitor] conditional rearmed id=${t.row.id} kind=${t.row.kind} reason=${reason} rearms=${t.rearms} cooldownMs=${cooldown}`,
    );
    return true;
  }

  private async reapOcoSiblings(
    row: ConditionalRow,
    opts?: {
      includeSelf?: boolean;
    },
  ): Promise<void> {
    if (!row.groupId) return;
    const reaped = await db
      .update(conditionalOrders)
      .set({
        status: 'canceled',
        error: 'oco_sibling_done',
        revision: sql`${conditionalOrders.revision} + 1`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(conditionalOrders.groupId, row.groupId),
          inArray(conditionalOrders.kind, ['tp', 'sl']),
          inArray(conditionalOrders.status, ['pending', 'active']),
          ...(opts?.includeSelf
            ? []
            : [sql`${conditionalOrders.id} <> ${row.id}`]),
        ),
      )
      .returning({ id: conditionalOrders.id, kind: conditionalOrders.kind });
    for (const r of reaped) {
      this.cleanupLocal(r.id);
      console.log(
        `[audit] oco sibling reaped id=${r.id} kind=${r.kind} by=${row.id} group=${row.groupId}`,
      );
    }
  }

  private async reapStagedTpSiblings(
    row: ConditionalRow,
    opts?: { includeSelf?: boolean },
  ): Promise<void> {
    if (!row.groupId) return;
    const base = await this.stagedReapBase(row);
    if (base === undefined) return;

    const legs = await db.query.conditionalOrders.findMany({
      where: and(
        eq(conditionalOrders.groupId, row.groupId),
        inArray(conditionalOrders.kind, ['tp', 'sl']),
      ),
      columns: { id: true, status: true },
    });
    if (
      !legs.some(
        (l) =>
          (opts?.includeSelf || l.id !== row.id) &&
          (l.status === 'pending' || l.status === 'active'),
      )
    )
      return;
    let closed = 0;
    for (const v of (
      await this.executor.closedByLegs(legs.map((l) => l.id))
    ).values()) {
      closed += v;
    }
    if (closed + Math.max(1e-8, base * 1e-6) < base) {
      if (!opts?.includeSelf) {
        console.log(
          `[monitor] group not spent group=${row.groupId} closed=${closed} base=${base}; siblings kept`,
        );
      }
      return;
    }
    console.log(
      `[audit] group spent group=${row.groupId} closed=${closed} base=${base}; reaping live siblings`,
    );
    await this.reapOcoSiblings(row, opts);
  }

  private async stagedReapBase(
    row: ConditionalRow,
  ): Promise<number | undefined> {
    if (row.spec.kind !== 'tp' && row.spec.kind !== 'sl') return undefined;
    const closeBase = await loadCloseBase(row, {
      requireTerminalSource: true,
      shrink: (r, base) => this.executor.ledgerShrunkBase(r, base),
    });
    if (!closeBase.ok) return undefined;
    return closeBase.base > 0 ? closeBase.base : undefined;
  }

  private async recheckStagedTpReap(t: Tracked): Promise<void> {
    const row = t.row;
    if (!row.groupId) return;
    const now = Date.now();
    const last = this.stagedReapChecks.get(row.groupId) ?? 0;
    if (now - last < STAGED_REAP_RECHECK_MS) return;
    this.stagedReapChecks.set(row.groupId, now);
    await this.reapStagedTpSiblings(row, { includeSelf: true });
  }

  private async recheckBackstopOrphan(t: Tracked): Promise<void> {
    const row = t.row;
    if (!row.groupId) return;
    const now = Date.now();
    const last = this.backstopOrphanChecks.get(row.id) ?? 0;
    if (now - last < STAGED_REAP_RECHECK_MS) return;
    this.backstopOrphanChecks.set(row.id, now);
    const tpLegs = await db.query.conditionalOrders.findMany({
      where: and(
        eq(conditionalOrders.groupId, row.groupId),
        eq(conditionalOrders.kind, 'tp'),
      ),
      columns: { id: true, status: true },
    });
    const tpIds = tpLegs.map((l) => l.id);
    const [children, closed] = await Promise.all([
      childOrdersForLegs(db, tpIds),
      this.executor.closedByLegs(tpIds),
    ]);
    let tpClosed = 0;
    for (const v of closed.values()) tpClosed += v;
    if (
      !backstopOrphaned({
        backstop: { spec: row.spec, state: t.state },
        tpLegs,
        tpChildInFlight: children.length > 0,
        tpClosed,
      })
    ) {
      return;
    }
    const [gone] = await db
      .update(conditionalOrders)
      .set({
        status: 'canceled',
        error: 'backstop_orphaned',
        revision: row.revision + 1,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(conditionalOrders.id, row.id),
          eq(conditionalOrders.revision, row.revision),
          inArray(conditionalOrders.status, ['pending', 'active']),
        ),
      )
      .returning({ id: conditionalOrders.id });
    if (!gone) return;
    this.cleanupLocal(row.id);
    console.log(
      `[audit] breakeven backstop orphaned, canceled id=${row.id} group=${row.groupId} role=backstop`,
    );
  }

  private breakevenSweep(): Promise<void> {
    return this.breakeven.breakevenSweep();
  }

  private applyBreakeven(groupId: string | null, by: string): Promise<void> {
    return this.breakeven.applyBreakeven(groupId, by);
  }

  private markOrLast(
    symbol: string,
    ticker: { markPrice?: string; last?: string },
  ): number {
    if (ticker.markPrice !== undefined) {
      this.markFallbackWarned.delete(symbol);
      return Number(ticker.markPrice);
    }
    if (!this.markFallbackWarned.has(symbol)) {
      this.markFallbackWarned.add(symbol);
      console.warn(
        `[monitor] mark price missing for ${symbol}, falling back to last（按标记价判的腿此刻在最新价轨上）`,
      );
    }
    return Number(ticker.last);
  }
  private readonly markFallbackWarned = new Set<string>();

  private async accountsFor(ids: string[]): Promise<Map<string, AccountRow>> {
    const unique = [...new Set(ids)];
    if (!unique.length) return new Map();
    const rows = await db.query.exchangeAccounts.findMany({
      where: inArray(exchangeAccounts.id, unique),
    });
    return new Map(rows.map((r) => [r.id, r]));
  }

  private async casUpdate(
    t: Tracked,
    values: Partial<typeof conditionalOrders.$inferInsert>,
    extraWhere?: SQL,
  ): Promise<boolean> {
    const [updated] = await db
      .update(conditionalOrders)
      .set({ ...values, revision: t.row.revision + 1, updatedAt: new Date() })
      .where(
        and(
          eq(conditionalOrders.id, t.row.id),
          eq(conditionalOrders.revision, t.row.revision),
          ...(extraWhere ? [extraWhere] : []),
        ),
      )
      .returning({ revision: conditionalOrders.revision });
    if (!updated) return false;
    t.row = { ...t.row, revision: updated.revision };
    return true;
  }

  private async persistState(t: Tracked, force: boolean): Promise<void> {
    const now = Date.now();
    if (!force && now - t.lastStatePersist < STATE_PERSIST_MS) return;
    t.lastStatePersist = now;
    try {
      if (await this.casUpdate(t, { state: t.state })) return;
      const fresh = await db.query.conditionalOrders.findFirst({
        where: eq(conditionalOrders.id, t.row.id),
      });
      if (!fresh || fresh.status !== t.row.status || t.executing) return;
      const merged = mergeRuntimeState(fresh.state, t.state);
      t.row = fresh;
      t.state = merged;
      const wrote = await this.casUpdate(t, { state: merged });
      console.warn(
        `[monitor] state persist ${wrote ? 'retried after revision moved' : 'lost twice (revision keeps moving)'} id=${t.row.id}`,
      );
    } catch (e) {
      console.warn(
        `[monitor] state persist failed id=${t.row.id}: ${errMsg(e)}`,
      );
    }
  }

  private async updateStatus(t: Tracked, status: 'active'): Promise<boolean> {
    const updated = await this.casUpdate(
      t,
      { status },
      eq(conditionalOrders.status, 'pending'),
    );
    if (!updated) {
      this.cleanupLocal(t.row.id);
      return false;
    }
    t.row = { ...t.row, status };
    return true;
  }

  private async finalize(
    id: string,
    status: 'done' | 'canceled' | 'expired',
    error?: string,
  ): Promise<void> {
    await db
      .update(conditionalOrders)
      .set({
        status,
        ...(error ? { error } : {}),
        revision: sql`${conditionalOrders.revision} + 1`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(conditionalOrders.id, id),
          inArray(conditionalOrders.status, LIVE_LEG_STATUSES),
        ),
      );
    this.cleanupLocal(id);
    console.log(
      `[monitor] conditional ${status} id=${id}${error ? ` (${error})` : ''}`,
    );
  }

  private cleanupLocal(id: string): void {
    this.activationProbes.delete(id);
    this.activationProbeOutcomes.delete(id);
    this.pendingAlerted.delete(id);
    for (const key of this.notifiedSoftFailures) {
      if (key.startsWith(`${id}:`)) this.notifiedSoftFailures.delete(key);
    }
    const t = this.tracked.get(id);
    if (!t) return;
    if (t.retryTimer) clearTimeout(t.retryTimer);
    for (const fn of t.unsubs) fn();
    this.tracked.delete(id);
    if (t.row.groupId) this.stagedReapChecks.delete(t.row.groupId);
    this.backstopOrphanChecks.delete(id);
  }
}
