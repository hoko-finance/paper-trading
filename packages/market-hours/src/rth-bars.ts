import {
  hasDistinctRth,
  parseTvHours,
  sessionDays,
  type TradFiSession,
} from './trading-sessions';
import { civilDay, sessionsIn, type Zone } from './zones';

export interface RthTimeframe {
  readonly unit: 'm' | 'H' | 'D' | 'W' | 'M';
  readonly count: number;
}

const MIN = 60_000;
const DAY = 86_400_000;

export const RTH_GRID_MS = 15 * MIN;

const CANDLE_MS: Record<RthCandleInterval, number> = {
  '1m': MIN,
  '5m': 5 * MIN,
  '15m': 15 * MIN,
};

export interface RthBucket {
  readonly start: number;
  readonly end: number;
}

export interface RthSession {
  readonly day: number;
  readonly spans: ReadonlyArray<readonly [number, number]>;
}

const ethSpecs = new WeakMap<TradFiSession, TradFiSession>();
export function ethAsRegular(spec: TradFiSession): TradFiSession {
  let out = ethSpecs.get(spec);
  if (!out) {
    out = {
      ...spec,
      regular: spec.extended,
      calendar: { ...spec.calendar, regular: spec.calendar.extended },
    };
    ethSpecs.set(spec, out);
  }
  return out;
}

export function rthSpecFor(
  spec: TradFiSession | null | undefined,
  session: string | undefined,
  tf: RthTimeframe,
): TradFiSession | null {
  if (!spec || !hasDistinctRth(spec)) return null;
  if (session !== 'extended' || isRthDaily(tf)) return spec;
  return ethAsRegular(spec);
}

export function rthBase(tf: RthTimeframe): RthCandleInterval {
  if (tf.unit === 'm') {
    return tf.count % 15 === 0 ? '15m' : tf.count % 5 === 0 ? '5m' : '1m';
  }
  return '15m';
}

export function baseMs(base: RthCandleInterval): number {
  return CANDLE_MS[base];
}

export function isRthDaily(tf: RthTimeframe): boolean {
  return tf.unit === 'D' || tf.unit === 'W' || tf.unit === 'M';
}

const floorGrid = (t: number) => Math.floor(t / RTH_GRID_MS) * RTH_GRID_MS;
const ceilGrid = (t: number) => Math.ceil(t / RTH_GRID_MS) * RTH_GRID_MS;

export function rthSessions(
  spec: TradFiSession,
  from: number,
  to: number,
): RthSession[] {
  const zone: Zone = { kind: 'iana', name: spec.zone };
  const out: RthSession[] = [];
  for (const s of sessionsIn(
    zone,
    [],
    true,
    from,
    to,
    sessionDays(spec, 'regular'),
  )) {
    const spans: Array<readonly [number, number]> = [];
    for (const [a, b] of s.spans) {
      const lo = ceilGrid(a);
      const hi = floorGrid(b);
      if (hi > lo) spans.push([lo, hi]);
    }
    if (spans.length === 0) continue;
    out.push({ day: civilDay(zone, s.close - 1), spans });
  }
  out.sort((a, b) => (a.spans[0]?.[0] ?? 0) - (b.spans[0]?.[0] ?? 0));
  return out;
}

const weekOf = (day: number) => Math.floor((day + 3) / 7);
function monthOf(day: number): number {
  const d = new Date(day * DAY);
  return d.getUTCFullYear() * 12 + d.getUTCMonth();
}

export function rthBuckets(
  tf: RthTimeframe,
  sessions: readonly RthSession[],
): RthBucket[] {
  const out: RthBucket[] = [];
  if (tf.unit === 'm' || tf.unit === 'H') {
    const step = tf.count * (tf.unit === 'm' ? MIN : 60 * MIN);
    for (const s of sessions) {
      for (const [a, b] of s.spans) {
        for (let t = a; t < b; t += step) {
          out.push({ start: t, end: Math.min(t + step, b) });
        }
      }
    }
    return out;
  }
  const keyOf = (day: number) =>
    Math.floor(
      (tf.unit === 'D' ? day : tf.unit === 'W' ? weekOf(day) : monthOf(day)) /
        tf.count,
    );
  let key: number | undefined;
  let cur: { start: number; end: number } | undefined;
  for (const s of sessions) {
    const first = s.spans[0];
    const last = s.spans[s.spans.length - 1];
    if (!first || !last) continue;
    const k = keyOf(s.day);
    if (cur && k === key) {
      cur.end = last[1];
      continue;
    }
    cur = { start: first[0], end: last[1] };
    key = k;
    out.push(cur);
  }
  return out;
}

export function spansOf(
  sessions: readonly RthSession[],
): ReadonlyArray<readonly [number, number]> {
  return sessions.flatMap((s) => s.spans);
}

interface Bar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number | undefined;
}

export function aggregateRth<T extends Bar>(
  rows: readonly T[],
  spans: ReadonlyArray<readonly [number, number]>,
  buckets: readonly RthBucket[],
): T[] {
  const out: T[] = [];
  let si = 0;
  let bi = 0;
  let cur: T | undefined;
  let curStart = Number.NaN;
  for (const r of rows) {
    while (
      si < spans.length &&
      (spans[si] as readonly [number, number])[1] <= r.time
    )
      si++;
    const span = spans[si];
    if (!span || r.time < span[0]) continue;
    while (bi < buckets.length && (buckets[bi] as RthBucket).end <= r.time)
      bi++;
    const b = buckets[bi];
    if (!b || r.time < b.start) continue;
    if (cur && curStart === b.start) {
      if (r.high > cur.high) cur.high = r.high;
      if (r.low < cur.low) cur.low = r.low;
      cur.close = r.close;
      cur.volume = (cur.volume ?? 0) + (r.volume ?? 0);
      continue;
    }
    cur = { ...r, time: b.start };
    curStart = b.start;
    out.push(cur);
  }
  return out;
}

export function calendarMsPerBar(
  tf: RthTimeframe,
  spec: TradFiSession,
): number {
  switch (tf.unit) {
    case 'm':
    case 'H': {
      const step = tf.count * (tf.unit === 'm' ? MIN : 60 * MIN);
      const minutes = rthMinutesPerDay(spec);
      const perDay = Math.max(1, Math.ceil((minutes * MIN) / step));
      return (DAY * 7) / 5 / perDay;
    }
    case 'D':
      return ((DAY * 7) / 5) * tf.count;
    case 'W':
      return 7 * DAY * tf.count;
    case 'M':
      return 31 * DAY * tf.count;
  }
}

function rthMinutesPerDay(spec: TradFiSession): number {
  const era = spec.regular[spec.regular.length - 1];
  if (!era) return 390;
  let m = 0;
  for (const [a, b] of parseTvHours(era.hours)) m += b - a;
  return m;
}

export function rthLookbackMs(
  tf: RthTimeframe,
  spec: TradFiSession,
  n: number,
): number {
  return Math.ceil(calendarMsPerBar(tf, spec) * (n + 1) * 1.5) + 7 * DAY;
}

export type RthCandleInterval = '1m' | '5m' | '15m';
