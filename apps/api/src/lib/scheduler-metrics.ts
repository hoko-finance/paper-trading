import { trackEvent, warnLocal } from '@hoko/telemetry';
import type { authFailureCode } from './auth-failure';
import type { SegmentClock } from './segment-clock';

export const SLOW_ACCOUNT_SYNC_MS = 15_000;

export function logSlowSync(
  tag: string,
  accountId: string,
  background: boolean,
  clock: SegmentClock,
  warn: (msg: string) => void = warnLocal,
): void {
  const total = clock.total();
  if (total <= SLOW_ACCOUNT_SYNC_MS) return;
  warn(
    `${tag} slow sync ${total}ms account=${accountId} background=${background} ${clock.summary()}`,
  );
}

const DRIFT_WARN_DEDUPE_MS = 60 * 60_000;

export const SCHEDULED_PASS_EVENT = 'scheduled_sync_pass_completed';

export type SchedulerName = 'option' | 'perp';

export type AccountSyncOutcome =
  | 'ok'
  | 'failed'
  | 'rate_limited'
  | 'throttled'
  | 'blocked';

const AUTH_FAULT_CODES: Record<ReturnType<typeof authFailureCode>, true> = {
  invalid_key: true,
  ip_rejected: true,
};

export function classifyAccountSync(
  r: {
    error?: string;
    errorDetail?: string;
    syncedAt?: number;
  } | null,
  calledAt: number,
): AccountSyncOutcome {
  if (r === null) return 'failed';
  if (r.error) {
    if (r.error in AUTH_FAULT_CODES) return 'blocked';
    return r.errorDetail === 'rate_limited' ? 'rate_limited' : 'failed';
  }
  if (r.syncedAt === undefined || r.syncedAt < calledAt) return 'throttled';
  return 'ok';
}

function hitExchange(outcome: AccountSyncOutcome): boolean {
  return outcome !== 'throttled' && outcome !== 'blocked';
}

export interface AccountSyncSample {
  exchange: string;
  ms: number;
  outcome: AccountSyncOutcome;
}

export function percentile(
  sorted: readonly number[],
  p: number,
): number | undefined {
  if (sorted.length === 0) return undefined;
  const i = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Math.round(sorted[i] ?? 0);
}

export interface ScheduledPassInput {
  scheduler: SchedulerName;
  exchanges: readonly string[];
  intervalMs: number;
  concurrency: number;
  samples: readonly AccountSyncSample[];
  passMs: number;
  targetsMs: number | undefined;
  skippedTicks: number;
  passFailed: boolean;
  triggeredSkips?: Readonly<Record<string, number>>;
}

export function summarizeScheduledPass(
  input: ScheduledPassInput,
): Record<string, string | number | boolean | undefined> {
  const { samples } = input;
  const byExchange: Record<string, number> = {};
  for (const ex of input.exchanges) byExchange[`accounts_${ex}`] = 0;
  const counts: Record<AccountSyncOutcome, number> = {
    ok: 0,
    failed: 0,
    rate_limited: 0,
    throttled: 0,
    blocked: 0,
  };
  let slow = 0;
  for (const s of samples) {
    const key = `accounts_${s.exchange}`;
    byExchange[key] = (byExchange[key] ?? 0) + 1;
    counts[s.outcome] += 1;
    if (s.ms > SLOW_ACCOUNT_SYNC_MS) slow += 1;
  }
  const sorted = samples
    .filter((s) => hitExchange(s.outcome))
    .map((s) => Math.round(s.ms))
    .sort((a, b) => a - b);
  return {
    scheduler: input.scheduler,
    accounts: samples.length,
    ...byExchange,
    ok_count: counts.ok,
    failed_count: counts.failed,
    rate_limited_count: counts.rate_limited,
    throttled_count: counts.throttled,
    blocked_count: counts.blocked,
    slow_account_count: slow,
    pass_failed: input.passFailed,
    pass_ms: Math.round(input.passMs),
    targets_ms:
      input.targetsMs === undefined ? undefined : Math.round(input.targetsMs),
    account_p50_ms: percentile(sorted, 50),
    account_p95_ms: percentile(sorted, 95),
    account_max_ms: sorted.length ? sorted[sorted.length - 1] : undefined,
    skipped_ticks: input.skippedTicks,
    ...input.triggeredSkips,
    drifted: input.passMs > input.intervalMs,
    interval_ms: input.intervalMs,
    concurrency: input.concurrency,
  };
}

export interface SchedulerMetricsDeps {
  track: (event: string, props: Record<string, unknown>) => void;
  warn: (msg: string) => void;
  now: () => number;
}

export function createSchedulerMetrics(
  cfg: Omit<
    ScheduledPassInput,
    | 'samples'
    | 'passMs'
    | 'targetsMs'
    | 'skippedTicks'
    | 'triggeredSkips'
    | 'passFailed'
  > & {
    tag: string;
    triggeredSkips?: () => Readonly<Record<string, number>>;
  },
  deps: SchedulerMetricsDeps = {
    track: trackEvent,
    warn: (msg) => console.warn(msg),
    now: Date.now,
  },
) {
  let skippedTicks = 0;
  let lastDriftWarnAt: number | undefined;
  let lastTriggered = cfg.triggeredSkips?.() ?? {};
  const triggeredDelta = (): Record<string, number> | undefined => {
    if (!cfg.triggeredSkips) return undefined;
    const now = cfg.triggeredSkips();
    const delta: Record<string, number> = {};
    for (const [k, v] of Object.entries(now)) {
      delta[k] = Math.max(0, v - (lastTriggered[k] ?? 0));
    }
    lastTriggered = now;
    return delta;
  };
  return {
    noteSkippedTick(): void {
      skippedTicks += 1;
    },
    report(
      samples: readonly AccountSyncSample[],
      passMs: number,
      targetsMs: number | undefined,
      passFailed = false,
    ): ReturnType<typeof summarizeScheduledPass> {
      const props = summarizeScheduledPass({
        scheduler: cfg.scheduler,
        exchanges: cfg.exchanges,
        intervalMs: cfg.intervalMs,
        concurrency: cfg.concurrency,
        samples,
        passMs,
        targetsMs,
        skippedTicks,
        triggeredSkips: triggeredDelta(),
        passFailed,
      });
      skippedTicks = 0;
      deps.track(SCHEDULED_PASS_EVENT, props);
      if (props.drifted) {
        const now = deps.now();
        if (
          lastDriftWarnAt === undefined ||
          now - lastDriftWarnAt >= DRIFT_WARN_DEDUPE_MS
        ) {
          lastDriftWarnAt = now;
          deps.warn(
            `${cfg.tag} scheduled pass took ${props.pass_ms}ms > interval ${cfg.intervalMs}ms (period drifting) accounts=${props.accounts} p95=${props.account_p95_ms}ms max=${props.account_max_ms}ms skipped_ticks=${props.skipped_ticks}`,
          );
        }
      }
      return props;
    },
    async measurePass(
      run: (pass: PassRecorder) => Promise<void>,
    ): Promise<void> {
      const startedAt = performance.now();
      let targetsAt: number | undefined;
      const samples: AccountSyncSample[] = [];
      let failed = true;
      try {
        await run({
          targetsDone() {
            targetsAt = performance.now();
          },
          record(sample) {
            samples.push(sample);
          },
        });
        failed = false;
      } finally {
        try {
          this.report(
            samples,
            performance.now() - startedAt,
            targetsAt === undefined ? undefined : targetsAt - startedAt,
            failed,
          );
        } catch {}
      }
    },
  };
}

export interface PassRecorder {
  targetsDone(): void;
  record(sample: AccountSyncSample): void;
}
