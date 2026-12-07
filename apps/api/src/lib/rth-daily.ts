import {
  dayKeyOf,
  RTH_DAILY_VERSION,
  type RthSession,
  rthDaySignature,
  rthSessions,
  type TradFiSession,
} from '@hoko/market-hours';
import type { Candle } from '@hoko/schemas';

const DAY_MS = 86_400_000;

export const RTH_SETTLE_MS = 5 * 60_000;

export interface RthSeriesKey {
  exchange: string;
  env: 'live' | 'demo';
  symbol: string;
  priceType: 'last' | 'mark' | 'index';
  specId: string;
}

export function rthDailyLockKey(k: RthSeriesKey): string {
  return `lock:rth-daily:${k.exchange}:${k.env}:${k.symbol}:${k.priceType}:${k.specId}`;
}

export interface StoredRthDay {
  day: string;
  openTime: number;
  open: string | null;
  high: string | null;
  low: string | null;
  close: string | null;
  volume: string | null;
  empty: boolean;
  spans: string;
  version: number;
}

export interface RthDailyStore {
  days(key: RthSeriesKey, from: string, to: string): Promise<StoredRthDay[]>;
  signatures(
    key: RthSeriesKey,
  ): Promise<Map<string, { spans: string; version: number }>>;
  upsert(key: RthSeriesKey, days: readonly StoredRthDay[]): Promise<void>;
  genesis(key: RthSeriesKey): Promise<number | null>;
  setGenesis(key: RthSeriesKey, at: number): Promise<void>;
  clearGenesis(key: RthSeriesKey): Promise<void>;
}

export type RthPageFetcher = (before: number | undefined) => Promise<Candle[]>;

const firstOpen = (s: RthSession) =>
  (s.spans[0] as readonly [number, number])[0];
const lastEnd = (s: RthSession) =>
  (s.spans[s.spans.length - 1] as readonly [number, number])[1];

const isClosed = (s: RthSession, now: number) =>
  lastEnd(s) + RTH_SETTLE_MS <= now;

export function genesisDayOf(spec: TradFiSession, at: number): string {
  for (let ahead = 20; ahead <= 640; ahead *= 2) {
    const s = rthSessions(spec, at - 2 * DAY_MS, at + ahead * DAY_MS).find(
      (x) => lastEnd(x) > at,
    );
    if (s) return dayKeyOf(s.day);
  }
  return dayKeyOf(Math.floor(at / DAY_MS));
}

function currentDaysBefore(
  spec: TradFiSession,
  day: string,
  days: ReadonlyMap<string, { spans: string; version: number }>,
): boolean {
  let oldest: string | null = null;
  for (const d of days.keys()) {
    if (d < day && (oldest === null || d < oldest)) oldest = d;
  }
  if (oldest === null) return false;
  const lo = Date.parse(`${oldest}T00:00:00Z`) - 2 * DAY_MS;
  const hi = Date.parse(`${day}T00:00:00Z`) + DAY_MS;
  return rthSessions(spec, lo, hi).some((s) => {
    const dk = dayKeyOf(s.day);
    return dk < day && isCurrent(days.get(dk), s);
  });
}

function isCurrent(
  row: { spans: string; version: number } | undefined,
  s: RthSession,
): boolean {
  return (
    row !== undefined &&
    row.version === RTH_DAILY_VERSION &&
    row.spans === rthDaySignature(s)
  );
}

export function sumDecimalStrings(values: readonly string[]): string {
  let dp = 0;
  for (const v of values) {
    const f = v.split('.')[1];
    if (f && f.length > dp) dp = f.length;
  }
  let total = 0n;
  for (const v of values) {
    const neg = v.startsWith('-');
    const [i = '0', f = ''] = (neg ? v.slice(1) : v).split('.');
    const n = BigInt((i || '0') + f.padEnd(dp, '0'));
    total += neg ? -n : n;
  }
  const neg = total < 0n;
  const digits = (neg ? -total : total).toString().padStart(dp + 1, '0');
  const int = digits.slice(0, digits.length - dp);
  const frac = digits.slice(digits.length - dp).replace(/0+$/, '');
  return `${neg ? '-' : ''}${int}${frac ? `.${frac}` : ''}`;
}

export function aggregateDay(
  rows: readonly Candle[],
  s: RthSession,
): StoredRthDay {
  const inSession = rows.filter((r) =>
    s.spans.some(([a, b]) => r.ts >= a && r.ts < b),
  );
  const base = {
    day: dayKeyOf(s.day),
    openTime: firstOpen(s),
    spans: rthDaySignature(s),
    version: RTH_DAILY_VERSION,
  };
  const first = inSession[0];
  const last = inSession.at(-1);
  if (!first || !last) {
    return {
      ...base,
      open: null,
      high: null,
      low: null,
      close: null,
      volume: null,
      empty: true,
    };
  }
  let high = first;
  let low = first;
  for (const r of inSession) {
    if (Number(r.high) > Number(high.high)) high = r;
    if (Number(r.low) < Number(low.low)) low = r;
  }
  return {
    ...base,
    open: first.open,
    high: high.high,
    low: low.low,
    close: last.close,
    volume: sumDecimalStrings(inSession.map((r) => r.volume)),
    empty: false,
  };
}

function toCandle(d: StoredRthDay): Candle | null {
  if (d.empty || d.open === null) return null;
  return {
    ts: d.openTime,
    open: d.open,
    high: d.high ?? d.open,
    low: d.low ?? d.open,
    close: d.close ?? d.open,
    volume: d.volume ?? '0',
  };
}

function sessionsBefore(
  spec: TradFiSession,
  end: number,
  limit: number,
): RthSession[] {
  let back = Math.ceil(((limit * 7) / 5) * 1.2) * DAY_MS + 15 * DAY_MS;
  let out: RthSession[] = [];
  for (let i = 0; i < 4; i++) {
    out = rthSessions(spec, end - back, end).filter((s) => firstOpen(s) < end);
    if (out.length >= limit) break;
    back *= 2;
  }
  return out.slice(-limit);
}

async function rowsSince(
  fetchPage: RthPageFetcher,
  from: number,
  maxPages = 4,
): Promise<Candle[]> {
  const byTs = new Map<number, Candle>();
  let before: number | undefined;
  for (let i = 0; i < maxPages; i++) {
    const page = await fetchPage(before);
    if (page.length === 0) break;
    for (const c of page) byTs.set(c.ts, c);
    const earliest = page.reduce(
      (m, c) => Math.min(m, c.ts),
      Number.POSITIVE_INFINITY,
    );
    if (earliest <= from) break;
    before = earliest;
  }
  return [...byTs.values()]
    .filter((c) => c.ts >= from)
    .sort((a, b) => a.ts - b.ts);
}

export interface RthDailyRead {
  bars: Candle[];
  backfilling: boolean;
  genesis: boolean;
}

export async function readRthDaily(
  key: RthSeriesKey,
  spec: TradFiSession,
  q: { before?: number | undefined; limit: number },
  deps: {
    store: RthDailyStore;
    fetchPage: RthPageFetcher;
    now: () => number;
  },
): Promise<RthDailyRead> {
  const now = deps.now();
  const end = Math.min(q.before ?? now + 1, now + 1);
  const sessions = sessionsBefore(spec, end, q.limit);
  const first = sessions[0];
  const last = sessions.at(-1);
  if (!first || !last) return { bars: [], backfilling: false, genesis: false };
  const [rows, genesisAt] = await Promise.all([
    deps.store.days(key, dayKeyOf(first.day), dayKeyOf(last.day)),
    deps.store.genesis(key),
  ]);
  const byDay = new Map(rows.map((r) => [r.day, r]));
  let genesis = genesisAt === null ? null : genesisDayOf(spec, genesisAt);
  if (genesis !== null && currentDaysBefore(spec, genesis, byDay)) {
    genesis = null;
  }
  const out: Candle[] = [];
  let backfilling = false;
  let atGenesis = false;
  for (let i = sessions.length - 1; i >= 0; i--) {
    const s = sessions[i] as RthSession;
    const dk = dayKeyOf(s.day);
    if (genesis !== null && dk < genesis) {
      atGenesis = true;
      break;
    }
    if (!isClosed(s, now)) {
      if (q.before === undefined && firstOpen(s) <= now) {
        const live = aggregateDay(
          await rowsSince(deps.fetchPage, firstOpen(s)),
          s,
        );
        const bar = toCandle(live);
        if (bar) out.push(bar);
      }
      continue;
    }
    const row = byDay.get(dk);
    if (!isCurrent(row, s)) {
      backfilling = true;
      break;
    }
    const bar = toCandle(row as StoredRthDay);
    if (bar) out.push(bar);
  }
  if (!backfilling && !atGenesis && genesis !== null) {
    atGenesis = dayKeyOf(first.day) <= genesis;
  }
  out.reverse();
  return { bars: out, backfilling, genesis: atGenesis };
}

export interface RthBackfillBudget {
  pageGapMs: number;
  maxPages: number;
  tries: number;
  retryBaseMs: number;
}

export function rthPageGapMs(exchange: string): number {
  return exchange === 'bitget' ? 500 : 250;
}

export interface RthBackfillResult {
  pages: number;
  written: number;
  genesis: boolean;
  done: boolean;
  error?: string | undefined;
}

function* closedSessionsDesc(
  spec: TradFiSession,
  now: number,
  stopDay: string | null,
): Generator<RthSession> {
  let hi = now;
  let lastDay = Number.POSITIVE_INFINITY;
  const floor = now - 30 * 365 * DAY_MS;
  while (hi > floor) {
    const lo = hi - 120 * DAY_MS;
    const ss = rthSessions(spec, lo, hi);
    for (let i = ss.length - 1; i >= 0; i--) {
      const s = ss[i] as RthSession;
      if (s.day >= lastDay || !isClosed(s, now)) continue;
      if (stopDay !== null && dayKeyOf(s.day) < stopDay) return;
      lastDay = s.day;
      yield s;
    }
    hi = lo;
  }
}

export async function backfillRthDaily(
  key: RthSeriesKey,
  spec: TradFiSession,
  deps: {
    store: RthDailyStore;
    fetchPage: RthPageFetcher;
    now: () => number;
    sleep: (ms: number) => Promise<void>;
    log: (msg: string) => void;
    renew?: () => Promise<boolean>;
  },
  budget: RthBackfillBudget,
): Promise<RthBackfillResult> {
  const now = deps.now();
  const [known, storedGenesis] = await Promise.all([
    deps.store.signatures(key),
    deps.store.genesis(key),
  ]);
  let genesis =
    storedGenesis === null ? null : genesisDayOf(spec, storedGenesis);
  if (genesis !== null && currentDaysBefore(spec, genesis, known)) {
    await deps.store.clearGenesis(key);
    genesis = null;
  }
  const tag = `${key.exchange}:${key.env} ${key.symbol} ${key.priceType}`;
  const result: RthBackfillResult = {
    pages: 0,
    written: 0,
    genesis: false,
    done: false,
  };
  let pending: RthSession[] = [];
  let rows = new Map<number, Candle>();
  let cursor = 0;
  let earliest = Number.POSITIVE_INFINITY;
  let runOpen = false;
  let genesisAt: number | null = null;

  const finishCovered = async () => {
    const done: StoredRthDay[] = [];
    while (pending.length > 0) {
      const s = pending[0] as RthSession;
      if (earliest > firstOpen(s)) break;
      const mine = [...rows.values()]
        .filter((c) => c.ts >= firstOpen(s) && c.ts < lastEnd(s))
        .sort((a, b) => a.ts - b.ts);
      done.push(aggregateDay(mine, s));
      pending.shift();
      for (const ts of rows.keys()) if (ts >= firstOpen(s)) rows.delete(ts);
    }
    if (done.length === 0) return;
    await deps.store.upsert(key, done);
    result.written += done.length;
  };
  const fetchOne = async (): Promise<Candle[] | undefined> => {
    const at = new Date(cursor).toISOString();
    for (let t = 0; t < budget.tries; t++) {
      const started = deps.now();
      try {
        const page = await deps.fetchPage(cursor);
        deps.log(
          `[rth-daily] ${tag} before=${at} rows=${page.length} status=ok ms=${deps.now() - started}`,
        );
        result.error = undefined;
        return page;
      } catch (e) {
        const msg = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
        deps.log(
          `[rth-daily] ${tag} before=${at} status=error try=${t + 1}/${budget.tries} ms=${deps.now() - started} ${msg}`,
        );
        result.error = msg;
        if (t + 1 < budget.tries) await deps.sleep(budget.retryBaseMs * 2 ** t);
      }
    }
    return undefined;
  };
  const fetchRun = async (): Promise<'ok' | 'genesis' | 'budget' | 'error'> => {
    await finishCovered();
    while (pending.length > 0) {
      if (result.pages >= budget.maxPages) return 'budget';
      if (result.pages > 0) await deps.sleep(budget.pageGapMs);
      if (deps.renew && !(await deps.renew())) {
        result.error = 'lock lost';
        return 'error';
      }
      const page = await fetchOne();
      result.pages++;
      if (page === undefined) return 'error';
      if (page.length === 0) {
        const at = Number.isFinite(earliest) ? earliest : cursor;
        if (currentDaysBefore(spec, genesisDayOf(spec, at), known)) {
          result.error = `empty page before ${new Date(at).toISOString()} contradicts stored history`;
          return 'error';
        }
        pending = pending.filter((s) => lastEnd(s) > at);
        earliest = Number.NEGATIVE_INFINITY;
        await finishCovered();
        genesisAt = at;
        return 'genesis';
      }
      for (const c of page) {
        if (c.ts >= cursor) continue;
        rows.set(c.ts, c);
        if (c.ts < earliest) earliest = c.ts;
      }
      if (earliest >= cursor) return 'error';
      cursor = earliest;
      await finishCovered();
    }
    return 'ok';
  };
  const finish = (r: 'ok' | 'genesis' | 'budget' | 'error') => {
    if (r === 'genesis') result.genesis = true;
    result.done = r === 'ok' || r === 'genesis';
    if (r === 'error' && !result.error) result.error = 'no progress';
    return r !== 'ok';
  };

  try {
    for (const s of closedSessionsDesc(spec, now, genesis)) {
      if (isCurrent(known.get(dayKeyOf(s.day)), s)) {
        if (pending.length > 0 && finish(await fetchRun())) return result;
        runOpen = false;
        continue;
      }
      if (!runOpen) {
        rows = new Map();
        cursor = lastEnd(s);
        earliest = Number.POSITIVE_INFINITY;
        runOpen = true;
      }
      pending.push(s);
      if (pending.length >= 30 && finish(await fetchRun())) return result;
    }
    finish(pending.length > 0 ? await fetchRun() : 'ok');
    return result;
  } finally {
    if (result.genesis && genesisAt !== null) {
      await deps.store.setGenesis(key, genesisAt);
    }
  }
}

export function createRthBackfiller(deps: {
  lock: <T>(
    key: string,
    fn: (renew: () => Promise<boolean>) => Promise<T>,
  ) => Promise<{ acquired: true; value: T } | { acquired: false }>;
  run: (
    key: RthSeriesKey,
    spec: TradFiSession,
    renew: () => Promise<boolean>,
  ) => Promise<RthBackfillResult>;
  now: () => number;
  log: (msg: string) => void;
  cooldownMs?: number;
}) {
  const running = new Map<string, Promise<void>>();
  const failedAt = new Map<string, number>();
  const lanes = new Map<string, Promise<void>>();
  const cooldown = deps.cooldownMs ?? 30_000;
  return {
    ensure(key: RthSeriesKey, spec: TradFiSession): Promise<void> {
      const lockKey = rthDailyLockKey(key);
      const going = running.get(lockKey);
      if (going) return going;
      const failed = failedAt.get(lockKey);
      if (failed !== undefined && deps.now() - failed < cooldown) {
        return Promise.resolve();
      }
      const lane = lanes.get(key.exchange) ?? Promise.resolve();
      const task = (async () => {
        await lane;
        try {
          const out = await deps.lock(lockKey, (renew) =>
            deps.run(key, spec, renew),
          );
          if (!out.acquired) return;
          const r = out.value;
          deps.log(
            `[rth-daily] ${lockKey} run: pages=${r.pages} written=${r.written} done=${r.done} genesis=${r.genesis}${r.error ? ` error=${r.error}` : ''}`,
          );
          if (r.error) failedAt.set(lockKey, deps.now());
          else failedAt.delete(lockKey);
        } catch (e) {
          failedAt.set(lockKey, deps.now());
          deps.log(
            `[rth-daily] ${lockKey} run failed: ${e instanceof Error ? e.message : String(e)}`,
          );
        } finally {
          running.delete(lockKey);
        }
      })();
      running.set(lockKey, task);
      lanes.set(key.exchange, task);
      void task.then(() => {
        if (lanes.get(key.exchange) === task) lanes.delete(key.exchange);
      });
      return task;
    },
    isRunning(key: RthSeriesKey): boolean {
      return running.has(rthDailyLockKey(key));
    },
  };
}
