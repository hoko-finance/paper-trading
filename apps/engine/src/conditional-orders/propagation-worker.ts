import { randomBytes, randomUUID } from 'node:crypto';
import { schema } from '@hoko/db';
import { generateClientOrderId } from '@hoko/exchange-adapters';
import type {
  ConditionalSpec,
  InstrumentRef,
  OptionUnderlying,
} from '@hoko/schemas';
import {
  isPremiumAxisSource,
  isRetiredSingleLegStrategy,
  type OptionRefSource,
  optionPerpRefSymbol,
  optionStrategyLegSources,
  planStoredOptionStrategy,
  warnRetiredStrategy,
} from '@hoko/schemas';
import {
  applyPropagationItem,
  type ItemOutcome,
  type PropagationRules,
  trailingHardStopCrossed,
} from '@hoko/tpsl-domain';
import { and, asc, eq, lt, or, sql } from 'drizzle-orm';
import { getPublicClient, marketEnvFor } from '../lib/clients';
import { db } from '../lib/db';
import {
  closeLockKey,
  LockUnavailableError,
  tpslOrderLockKey,
  withRequiredLock,
} from '../lib/lock';
import { measureTask } from '../lib/metrics';
import { inAccountIdContext, inUserContext } from '../lib/telemetry-context';
import { TtlCache } from '../lib/ttl-cache';
import { decStr, errMsg, withTimeout } from '../lib/util';
import { premiumLastPrice, premiumPrice } from './monitor';
import { finalizeRun, persistItemOutcome } from './propagation-writeback';

const {
  exchangeAccounts,
  orders,
  templatePropagationItems,
  templatePropagations,
} = schema;

const POLL_MS = 5_000;
const LEASE_TTL_MS = 60_000;
const ITEM_INTERVAL_MS = 200;
const BREAKER_THRESHOLD = 5;
const TPSL_LOCK_TTL_MS = 30_000;
const REF_PRICE_TIMEOUT_MS = 8_000;
const MAX_TAKEOVERS = 5;
const OPTION_TICKER_TTL_MS = 3_000;
const ACCOUNT_ENV_TTL_MS = 60_000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type OptionTicker = Awaited<
  ReturnType<ReturnType<typeof getPublicClient>['getTicker']>
>;

export class PropagationWorker {
  private timer?: ReturnType<typeof setInterval>;
  private running = false;
  private stopping = false;
  private readonly owner =
    `engine-${process.pid}-${randomBytes(3).toString('hex')}`;
  private readonly accountSimulated = new TtlCache<boolean>(ACCOUNT_ENV_TTL_MS);
  private readonly optionTickers = new TtlCache<OptionTicker>(
    OPTION_TICKER_TTL_MS,
  );

  async start(): Promise<void> {
    this.timer = setInterval(() => {
      void this.tick().catch((e) => {
        console.warn(`[propagation] tick failed: ${errMsg(e)}`);
      });
    }, POLL_MS);
    console.log(`[propagation] worker started owner=${this.owner}`);
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    console.log('[propagation] worker stopped');
  }

  private async tick(): Promise<void> {
    if (this.running || this.stopping) return;
    this.running = true;
    try {
      const run = await this.claim();
      if (!run) return;
      await this.processRun(run);
    } finally {
      this.running = false;
    }
  }

  private async claim(): Promise<
    typeof templatePropagations.$inferSelect | undefined
  > {
    const candidate = await db.query.templatePropagations.findFirst({
      where: or(
        eq(templatePropagations.status, 'pending'),
        and(
          eq(templatePropagations.status, 'running'),
          lt(templatePropagations.leaseExpiresAt, new Date()),
        ),
      ),
      orderBy: asc(templatePropagations.createdAt),
    });
    if (!candidate) return undefined;
    if (
      candidate.status === 'running' &&
      (candidate.attempt ?? 0) >= MAX_TAKEOVERS
    ) {
      const [gaveUp] = await db
        .update(templatePropagations)
        .set({
          status: 'partial',
          leaseOwner: null,
          leaseToken: null,
          leaseExpiresAt: null,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(templatePropagations.id, candidate.id),
            eq(templatePropagations.epoch, candidate.epoch),
            eq(templatePropagations.status, 'running'),
          ),
        )
        .returning({ id: templatePropagations.id });
      if (gaveUp) {
        console.error(
          `[ALERT][propagation] run takeover limit reached run=${candidate.id} attempts=${candidate.attempt} → partial (retry/abandon 交给用户)`,
        );
      }
      return undefined;
    }
    const token = randomUUID();
    const [claimed] = await db
      .update(templatePropagations)
      .set({
        status: 'running',
        leaseOwner: this.owner,
        leaseToken: token,
        leaseExpiresAt: new Date(Date.now() + LEASE_TTL_MS),
        epoch: sql`${templatePropagations.epoch} + 1`,
        ...(candidate.status === 'running'
          ? { attempt: sql`${templatePropagations.attempt} + 1` }
          : {}),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(templatePropagations.id, candidate.id),
          eq(templatePropagations.epoch, candidate.epoch),
          or(
            eq(templatePropagations.status, 'pending'),
            and(
              eq(templatePropagations.status, 'running'),
              lt(templatePropagations.leaseExpiresAt, sql`now()`),
            ),
          ),
        ),
      )
      .returning();
    return claimed;
  }

  private async renewLease(
    runId: string,
    token: string,
    epoch: number,
  ): Promise<boolean> {
    const [ok] = await db
      .update(templatePropagations)
      .set({ leaseExpiresAt: new Date(Date.now() + LEASE_TTL_MS) })
      .where(
        and(
          eq(templatePropagations.id, runId),
          eq(templatePropagations.leaseToken, token),
          eq(templatePropagations.epoch, epoch),
          eq(templatePropagations.status, 'running'),
        ),
      )
      .returning({ id: templatePropagations.id });
    return Boolean(ok);
  }

  private async processRun(
    run: typeof templatePropagations.$inferSelect,
  ): Promise<void> {
    return inUserContext(run.userId, () =>
      measureTask(
        'propagation',
        'propagation_run',
        () => this.processRunInner(run),
        { discrete: true, props: () => ({ run_id: run.id }) },
      ),
    );
  }

  private async processRunInner(
    run: typeof templatePropagations.$inferSelect,
  ): Promise<void> {
    const token = run.leaseToken as string;
    const items = await db.query.templatePropagationItems.findMany({
      where: and(
        eq(templatePropagationItems.runId, run.id),
        eq(templatePropagationItems.status, 'pending'),
      ),
      orderBy: asc(templatePropagationItems.id),
    });
    console.log(
      `[propagation] run=${run.id} claimed items=${items.length} epoch=${run.epoch} owner=${this.owner}`,
    );
    let consecutiveFailures = 0;
    let lastRenew = Date.now();
    for (const item of items) {
      if (this.stopping) {
        console.log(
          `[propagation] stopping mid-run run=${run.id} owner=${this.owner}: 留给租约到期后接管`,
        );
        return;
      }
      if (Date.now() - lastRenew > LEASE_TTL_MS / 3) {
        if (!(await this.renewLease(run.id, token, run.epoch))) {
          console.warn(
            `[propagation] lease lost run=${run.id} owner=${this.owner}, aborting`,
          );
          return;
        }
        lastRenew = Date.now();
      }
      const outcome = await applyPropagationItem(
        db,
        {
          withLocks: (a, fn) => this.withLocks(a, fn),
          planLegs: (a) => this.planLegs(a),
          newClientOrderId: generateClientOrderId,
        },
        {
          runId: run.id,
          localOrderId: item.localOrderId,
          itemId: item.id,
          toVersion: run.toVersion,
          targetRules: run.targetRules as PropagationRules,
          frozenMode: item.frozenMode === 'rebind' ? 'rebind' : 'amend',
          sourceSpecHash: item.sourceSpecHash,
          fence: { leaseToken: token, epoch: run.epoch },
        },
      ).catch(
        (e): ItemOutcome => ({
          status: 'failed',
          error: errMsg(e).slice(0, 200),
        }),
      );

      await persistItemOutcome(db, {
        itemId: item.id,
        leaseToken: token,
        epoch: run.epoch,
        outcome,
      });
      const leaseLost = outcome.error === 'lease_lost';
      if (leaseLost) {
        console.warn(
          `[propagation] lease lost mid-item run=${run.id}, aborting`,
        );
        return;
      }

      if (outcome.status === 'failed') {
        consecutiveFailures += 1;
        console.warn(
          `[propagation] item failed run=${run.id} order=${item.localOrderId} reason=${outcome.error}`,
        );
        if (consecutiveFailures >= BREAKER_THRESHOLD) {
          console.error(
            `[ALERT][propagation] breaker tripped run=${run.id} consecutiveFailures=${consecutiveFailures}`,
          );
          break;
        }
      } else {
        consecutiveFailures = 0;
      }
      await sleep(ITEM_INTERVAL_MS);
    }
    const final = await finalizeRun(db, {
      runId: run.id,
      leaseToken: token,
      epoch: run.epoch,
    });
    if (!final) {
      console.warn(`[propagation] finalize fenced out run=${run.id}`);
      return;
    }
    const by = final.counts;
    console.log(
      `[propagation] run=${run.id} → ${final.status} succeeded=${by.succeeded ?? 0} skipped=${by.skipped ?? 0} failed=${by.failed ?? 0} pending=${by.pending ?? 0}`,
    );
  }

  private async withLocks<T>(
    args: { accountId: string; symbol: string; localOrderId: string },
    fn: () => Promise<T>,
  ): Promise<{ acquired: boolean; value?: T }> {
    return inAccountIdContext(args.accountId, () => this.withLocksIn(args, fn));
  }

  private async withLocksIn<T>(
    args: { accountId: string; symbol: string; localOrderId: string },
    fn: () => Promise<T>,
  ): Promise<{ acquired: boolean; value?: T }> {
    try {
      const outer = await withRequiredLock(
        closeLockKey(args.accountId, args.symbol),
        TPSL_LOCK_TTL_MS,
        async () => {
          const inner = await withRequiredLock(
            tpslOrderLockKey(args.localOrderId),
            TPSL_LOCK_TTL_MS,
            fn,
          );
          return inner;
        },
      );
      if (!outer.acquired) return { acquired: false };
      const inner = outer.value;
      return inner.acquired
        ? { acquired: true, value: inner.value }
        : { acquired: false };
    } catch (e) {
      if (e instanceof LockUnavailableError) {
        return { acquired: false };
      }
      throw e;
    }
  }

  private async planLegs(args: {
    order: typeof orders.$inferSelect;
    rules: PropagationRules;
    anchorPremium: string;
  }): Promise<{
    specs: ConditionalSpec[];
    skipped: { leg: 'takeProfit' | 'stopLoss'; reason: string }[];
    keepExisting?: { kind: 'tp' | 'sl'; stageIndex?: number; reason: string }[];
  }> {
    const { order, rules } = args;
    const legSources = optionStrategyLegSources(rules);
    const deferred = (['takeProfit', 'stopLoss'] as const)
      .filter((leg) => legSources[leg] !== undefined)
      .map((leg) => ({ leg }));
    if (!deferred.length) {
      if (isRetiredSingleLegStrategy(rules))
        warnRetiredStrategy(`propagation order ${order.id}`);
      return { specs: [], skipped: [] };
    }

    const needs = new Set<OptionRefSource>();
    for (const d of deferred) {
      const source = legSources[d.leg] ?? 'premium';
      if (!isPremiumAxisSource(source)) needs.add(source);
    }
    const refPrices: Partial<Record<OptionRefSource, string>> = {};
    if (needs.size) {
      const marketEnv = marketEnvFor(
        order.exchange,
        await this.simulatedOf(order.exchangeAccountId),
      );
      const underlying = (order.symbol.split('-')[0]?.split('_')[0] ??
        'BTC') as OptionUnderlying;
      if (needs.has('underlying') || needs.has('spot')) {
        try {
          const idx = await withTimeout(
            getPublicClient(order.exchange, marketEnv).getIndexPrice(
              underlying,
            ),
            REF_PRICE_TIMEOUT_MS,
          );
          if (needs.has('underlying')) refPrices.underlying = idx;
          if (needs.has('spot')) refPrices.spot = idx;
        } catch (e) {
          console.warn(`[propagation] index ref price failed: ${errMsg(e)}`);
        }
      }
      if (needs.has('perp') || needs.has('perp_mark')) {
        try {
          const perpRef: InstrumentRef = {
            exchange: order.exchange,
            marketType: 'perp',
            symbol: optionPerpRefSymbol(order.exchange, underlying),
          };
          const perpTicker = await withTimeout(
            getPublicClient(order.exchange, marketEnv).getTicker(perpRef),
            REF_PRICE_TIMEOUT_MS,
          );
          if (needs.has('perp')) refPrices.perp = perpTicker.last;
          if (needs.has('perp_mark') && perpTicker.markPrice)
            refPrices.perp_mark = perpTicker.markPrice;
        } catch (e) {
          console.warn(`[propagation] perp ref price failed: ${errMsg(e)}`);
        }
      }
    }
    const { specs, skipped } = planStoredOptionStrategy(
      rules,
      {
        anchorPremium: decStr(Number(args.anchorPremium)),
        optionType: order.symbol.endsWith('-P') ? 'put' : 'call',
        refPrices,
      },
      { legs: deferred.map((d) => d.leg) },
    );
    const keepExisting = await this.crossedHardStops(order, specs);
    return {
      specs,
      skipped,
      ...(keepExisting.length ? { keepExisting } : {}),
    };
  }

  private simulatedOf(accountId: string): Promise<boolean> {
    return this.accountSimulated.get(accountId, async () => {
      const account = await db.query.exchangeAccounts.findFirst({
        where: eq(exchangeAccounts.id, accountId),
        columns: { simulated: true },
      });
      return account?.simulated ?? false;
    });
  }

  private async crossedHardStops(
    order: typeof orders.$inferSelect,
    specs: ConditionalSpec[],
  ): Promise<{ kind: 'tp' | 'sl'; stageIndex?: number; reason: string }[]> {
    if (!(Number(order.filledQuantity) > 0)) return [];
    const candidates = specs.filter(
      (s): s is Extract<ConditionalSpec, { kind: 'tp' | 'sl' }> =>
        (s.kind === 'tp' || s.kind === 'sl') &&
        s.trailing?.hardStopPrice !== undefined &&
        isPremiumAxisSource(s.trigger?.source),
    );
    if (!candidates.length) return [];
    let ticker: OptionTicker | undefined;
    try {
      const marketEnv = marketEnvFor(
        order.exchange,
        await this.simulatedOf(order.exchangeAccountId),
      );

      ticker = await this.optionTickers.get(
        `${order.exchange}|${marketEnv}|${order.symbol}`,
        () =>
          withTimeout(
            getPublicClient(order.exchange, marketEnv).getTicker({
              exchange: order.exchange,
              marketType: 'option',
              symbol: order.symbol,
            }),
            REF_PRICE_TIMEOUT_MS,
          ),
      );
    } catch (e) {
      console.warn(
        `[propagation] option ticker failed order=${order.id}: ${errMsg(e)}`,
      );
    }
    const out: { kind: 'tp' | 'sl'; stageIndex?: number; reason: string }[] =
      [];
    for (const s of candidates) {
      const current = !ticker
        ? undefined
        : s.trigger?.source === 'premium_last'
          ? premiumLastPrice(ticker)
          : premiumPrice(ticker);
      const reason =
        current === undefined
          ? 'hard_stop_unverified'
          : trailingHardStopCrossed(s, current)
            ? 'hard_stop_crossed'
            : undefined;
      if (!reason) continue;
      console.error(
        `[ALERT][propagation] trailing sl kept on old spec order=${order.id} symbol=${order.symbol} reason=${reason} hardStop=${s.trailing?.hardStopPrice} current=${current ?? 'unknown'}`,
      );
      out.push({
        kind: s.kind,
        ...(s.stageIndex !== undefined ? { stageIndex: s.stageIndex } : {}),
        reason,
      });
    }
    return out;
  }
}
