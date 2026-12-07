const hm = (h: number, m = 0) => h * 60 + m;

export type Segment = readonly [start: number, end: number];

export type Zone =
  | { kind: 'offset'; minutes: number }
  | { kind: 'iana'; name: string };

export const DAY_MS = 86_400_000;
const MIN_MS = 60_000;

export function knownZone(name: string): boolean {
  try {
    formatOf(name);
    return true;
  } catch {
    return false;
  }
}

const formats = new Map<string, Intl.DateTimeFormat>();

function formatOf(name: string): Intl.DateTimeFormat {
  let f = formats.get(name);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: name,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    formats.set(name, f);
  }
  return f;
}

function ianaOffsetMs(name: string, t: number): number {
  const parts: Record<string, number> = {};
  for (const p of formatOf(name).formatToParts(t)) {
    if (p.type !== 'literal') parts[p.type] = Number(p.value);
  }
  const wall = Date.UTC(
    parts.year ?? 1970,
    (parts.month ?? 1) - 1,
    parts.day ?? 1,
    parts.hour ?? 0,
    parts.minute ?? 0,
    parts.second ?? 0,
  );
  return wall - Math.floor(t / 1000) * 1000;
}

const wallCache = new Map<string, number>();
const WALL_CACHE_MAX = 50_000;

export function wallTime(zone: Zone, day: number, minutes: number): number {
  const naive = day * DAY_MS + minutes * MIN_MS;
  if (zone.kind === 'offset') return naive - zone.minutes * MIN_MS;
  const key = `${zone.name}|${day}|${minutes}`;
  const hit = wallCache.get(key);
  if (hit !== undefined) return hit;
  const first = ianaOffsetMs(zone.name, naive);
  let t = naive - first;
  const second = ianaOffsetMs(zone.name, t);
  if (second !== first) t = naive - second;
  if (wallCache.size >= WALL_CACHE_MAX) wallCache.clear();
  wallCache.set(key, t);
  return t;
}

export function civilDay(zone: Zone, t: number): number {
  if (zone.kind === 'offset') {
    return Math.floor((t + zone.minutes * MIN_MS) / DAY_MS);
  }
  return Math.floor((t + ianaOffsetMs(zone.name, t)) / DAY_MS);
}

export function isWeekend(day: number): boolean {
  const wd = (((day + 4) % 7) + 7) % 7;
  return wd === 0 || wd === 6;
}

export function dayStarts(zone: Zone, from: number, to: number): number[] {
  const out: number[] = [];
  const last = civilDay(zone, to) + 1;
  for (let day = civilDay(zone, from); day <= last; day++) {
    const t = wallTime(zone, day, 0);
    if (t >= from && t <= to) out.push(t);
  }
  return out;
}

export interface Session {
  open: number;
  close: number;
  spans: Array<readonly [number, number]>;
}

export interface SessionDays {
  segmentsOf: (day: number) => readonly Segment[] | null;
  lookbackDays: number;
}

export function sessionsIn(
  zone: Zone,
  segments: readonly Segment[],
  weekdaysOnly: boolean,
  from: number,
  to: number,
  days?: SessionDays,
): Session[] {
  const out: Session[] = [];
  if (!days && segments.length === 0) return out;
  const first = civilDay(zone, from) - 1;
  const last = civilDay(zone, to) + (days ? days.lookbackDays : 0);
  for (let day = first; day <= last; day++) {
    if (weekdaysOnly && isWeekend(day)) continue;
    const segs = days ? days.segmentsOf(day) : segments;
    if (!segs || segs.length === 0) continue;
    const spans = segs.map(
      ([a, b]) => [wallTime(zone, day, a), wallTime(zone, day, b)] as const,
    );
    const open = (spans[0] as readonly [number, number])[0];
    const close = (spans[spans.length - 1] as readonly [number, number])[1];
    if (close <= from || open > to) continue;
    out.push({ open, close, spans });
  }
  return out;
}

export function parseSession(value: string): Segment | null {
  const m = /^(\d{2})(\d{2})-(\d{2})(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const [, h1, m1, h2, m2] = m.map(Number) as [
    number,
    number,
    number,
    number,
    number,
  ];
  if (h1 > 23 || h2 > 24 || m1 > 59 || m2 > 59) return null;
  const start = hm(h1, m1);
  let end = hm(h2, m2);
  if (end <= start) end += 1440;
  return [start, end];
}
