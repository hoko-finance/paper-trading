import { trackEvent } from '@hoko/telemetry';

const WINDOW_MS = 60_000;

const MAX_SAMPLES = 500;

interface Series {
  module: string;
  task: string;
  count: number;
  ok: number;
  failed: number;
  samples: number[];
  seen: number;
}

const series = new Map<string, Series>();
let timer: ReturnType<typeof setInterval> | undefined;
let lastProgressAt = Date.now();

export function taskProgressAt(): number {
  return lastProgressAt;
}

function seriesOf(module: string, task: string): Series {
  const key = `${module}|${task}`;
  let s = series.get(key);
  if (!s) {
    s = { module, task, count: 0, ok: 0, failed: 0, samples: [], seen: 0 };
    series.set(key, s);
  }
  return s;
}

function addSample(s: Series, ms: number): void {
  s.seen += 1;
  if (s.samples.length < MAX_SAMPLES) {
    s.samples.push(ms);
    return;
  }
  const i = Math.floor(Math.random() * s.seen);
  if (i < MAX_SAMPLES) s.samples[i] = ms;
}

function percentile(sorted: number[], p: number): number | undefined {
  if (sorted.length === 0) return undefined;
  const i = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Math.round(sorted[i] ?? 0);
}

export async function measureTask<T>(
  module: string,
  task: string,
  run: () => Promise<T>,
  opts?: {
    discrete?: boolean;
    props?: () => Record<string, unknown>;
  },
): Promise<T> {
  const startedAt = performance.now();
  const s = seriesOf(module, task);
  try {
    const result = await run();
    finish(s, startedAt, 'ok', task, opts);
    return result;
  } catch (e) {
    finish(s, startedAt, 'failed', task, opts);
    throw e;
  }
}

function finish(
  s: Series,
  startedAt: number,
  outcome: 'ok' | 'failed',
  task: string,
  opts?: { discrete?: boolean; props?: () => Record<string, unknown> },
): void {
  const durationMs = Math.round(performance.now() - startedAt);
  lastProgressAt = Date.now();
  s.count += 1;
  if (outcome === 'ok') s.ok += 1;
  else s.failed += 1;
  addSample(s, durationMs);

  if (!opts?.discrete) return;
  let props: Record<string, unknown> = {};
  try {
    props = opts.props?.() ?? {};
  } catch {}
  trackEvent(`${task}_${outcome === 'ok' ? 'succeeded' : 'failed'}`, {
    ...props,
    module: s.module,
    duration_ms: durationMs,
  });
}

export function beginCycle(
  module: string,
  task: string,
): (outcome?: 'ok' | 'failed') => void {
  const startedAt = performance.now();
  let settled = false;
  return (outcome = 'ok') => {
    if (settled) return;
    settled = true;
    finish(seriesOf(module, task), startedAt, outcome, task);
  };
}

export function incr(module: string, task: string, n = 1): void {
  const s = seriesOf(module, task);
  s.count += n;
  s.ok += n;
}

function emitWindow(): void {
  for (const s of series.values()) {
    const sorted = [...s.samples].sort((a, b) => a - b);
    trackEvent('engine_heartbeat', {
      module: s.module,
      task: s.task,
      count: s.count,
      ok_count: s.ok,
      failed_count: s.failed,
      p50_ms: percentile(sorted, 50),
      p95_ms: percentile(sorted, 95),
      max_ms: sorted.length ? sorted[sorted.length - 1] : undefined,
      window_ms: WINDOW_MS,
    });
    s.count = 0;
    s.ok = 0;
    s.failed = 0;
    s.samples = [];
    s.seen = 0;
  }
}

export function startEngineHeartbeat(): void {
  if (timer) return;
  timer = setInterval(emitWindow, WINDOW_MS);
  timer.unref?.();
}

export function stopEngineHeartbeat(): void {
  if (timer) clearInterval(timer);
  timer = undefined;
  emitWindow();
}

export function resetEngineMetrics(): void {
  series.clear();
  lastProgressAt = Date.now();
  if (timer) clearInterval(timer);
  timer = undefined;
}
