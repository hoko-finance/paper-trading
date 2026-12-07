import type { DisplayTimeZone } from '@hoko/schemas';
import { tzLabelOf } from './local-datetime';

export const EXCHANGE_TIME_ZONE = 'Asia/Shanghai';

let choice: DisplayTimeZone = 'browser';

export function setDisplayTimeZone(tz: DisplayTimeZone | undefined): void {
  choice = tz ?? 'browser';
}

export function displayTimeZoneChoice(): DisplayTimeZone {
  return choice;
}

export function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

export function resolveTimeZone(tz: DisplayTimeZone = choice): string {
  if (tz === 'browser') return browserTimeZone();
  if (tz === 'exchange') return EXCHANGE_TIME_ZONE;
  return tz;
}

export function displayTimeZone(): string {
  return resolveTimeZone(choice);
}

export interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterOf(zone: string): Intl.DateTimeFormat {
  let f = formatters.get(zone);
  if (!f) {
    try {
      f = new Intl.DateTimeFormat('en-US', {
        timeZone: zone,
        hourCycle: 'h23',
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: 'numeric',
        minute: 'numeric',
        second: 'numeric',
      });
    } catch {
      f = formatterOf('UTC');
    }
    formatters.set(zone, f);
  }
  return f;
}

export function zonedParts(
  ts: number,
  zone: string = displayTimeZone(),
): ZonedParts {
  const out: ZonedParts = {
    year: 0,
    month: 0,
    day: 0,
    hour: 0,
    minute: 0,
    second: 0,
  };
  for (const p of formatterOf(zone).formatToParts(ts)) {
    if (p.type in out) out[p.type as keyof ZonedParts] = Number(p.value);
  }
  return out;
}

export function zoneOffsetMin(
  ts: number,
  zone: string = displayTimeZone(),
): number {
  const p = zonedParts(ts, zone);
  const asUtc = Date.UTC(
    p.year,
    p.month - 1,
    p.day,
    p.hour,
    p.minute,
    p.second,
  );
  return Math.round((asUtc - Math.floor(ts / 1000) * 1000) / 60_000);
}

export function displayTzLabel(ts: number = Date.now()): string {
  return tzLabelOf(zoneOffsetMin(ts));
}

const p2 = (n: number) => String(n).padStart(2, '0');

export function fmtDate(ts: number, zone?: string): string {
  const d = zonedParts(ts, zone);
  return `${d.year}-${p2(d.month)}-${p2(d.day)}`;
}

export function fmtMonthDay(ts: number, zone?: string): string {
  const d = zonedParts(ts, zone);
  return `${p2(d.month)}-${p2(d.day)}`;
}

export function fmtHourMinute(ts: number, zone?: string): string {
  const d = zonedParts(ts, zone);
  return `${p2(d.hour)}:${p2(d.minute)}`;
}

export function fmtHms(ts: number, zone?: string): string {
  const d = zonedParts(ts, zone);
  return `${p2(d.hour)}:${p2(d.minute)}:${p2(d.second)}`;
}

export function fmtDateMinute(ts: number, zone?: string): string {
  return `${fmtDate(ts, zone)} ${fmtHourMinute(ts, zone)}`;
}

export function fmtDateSecond(ts: number, zone?: string): string {
  return `${fmtDate(ts, zone)} ${fmtHms(ts, zone)}`;
}

export function sameZonedDay(a: number, b: number, zone?: string): boolean {
  return fmtDate(a, zone) === fmtDate(b, zone);
}

export function fmtInputValue(ms: number, zone?: string): string {
  const d = zonedParts(ms, zone);
  return `${d.year}-${p2(d.month)}-${p2(d.day)}T${p2(d.hour)}:${p2(d.minute)}`;
}

export function parseInputValue(value: string, zone?: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value);
  if (!m) return Number.NaN;
  const [, y, mo, d, h, mi] = m.map(Number) as number[];
  const naive = Date.UTC(y!, mo! - 1, d!, h!, mi!);
  let ts = naive - zoneOffsetMin(naive, zone) * 60_000;
  ts = naive - zoneOffsetMin(ts, zone) * 60_000;
  return ts;
}
