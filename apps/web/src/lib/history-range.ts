import { parseInputValue, zonedParts } from './display-time';

export interface HistoryDays {
  from: Date;
  to: Date;
}

export interface HistoryRange {
  fromTs?: number;
  toTs?: number;
}

export const HISTORY_PRESETS = ['today', '7d', '30d', '90d'] as const;
export type HistoryPreset = (typeof HISTORY_PRESETS)[number];

const PRESET_DAYS: Record<HistoryPreset, number> = {
  today: 1,
  '7d': 7,
  '30d': 30,
  '90d': 90,
};

export function calendarToday(now: Date = new Date()): Date {
  const p = zonedParts(now.getTime());
  return new Date(p.year, p.month - 1, p.day);
}

function addDays(d: Date, n: number): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
}

function dayStartTs(d: Date): number {
  return parseInputValue(`${ymd(d)}T00:00`);
}

export function rangeOfDays(days: HistoryDays | null): HistoryRange {
  if (!days) return {};
  const [a, b] =
    days.from <= days.to ? [days.from, days.to] : [days.to, days.from];
  return {
    fromTs: dayStartTs(a),
    toTs: dayStartTs(addDays(b, 1)),
  };
}

export function presetDays(
  preset: HistoryPreset,
  now = new Date(),
): HistoryDays {
  const to = calendarToday(now);
  return { from: addDays(to, 1 - PRESET_DAYS[preset]), to };
}

export function presetOf(
  days: HistoryDays | null,
  now = new Date(),
): HistoryPreset | undefined {
  if (!days) return undefined;
  const r = rangeOfDays(days);
  return HISTORY_PRESETS.find((p) => {
    const q = rangeOfDays(presetDays(p, now));
    return q.fromTs === r.fromTs && q.toTs === r.toTs;
  });
}

export function rangeKey(range: HistoryRange): string | undefined {
  if (range.fromTs === undefined && range.toTs === undefined) return undefined;
  return `range:${range.fromTs ?? ''}-${range.toTs ?? ''}`;
}

export function rangeQuery(range: HistoryRange): {
  fromTs?: string;
  toTs?: string;
} {
  return {
    ...(range.fromTs !== undefined ? { fromTs: String(range.fromTs) } : {}),
    ...(range.toTs !== undefined ? { toTs: String(range.toTs) } : {}),
  };
}

const pad = (n: number) => String(n).padStart(2, '0');
const ymd = (d: Date) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export function formatDays(days: HistoryDays): string {
  const [a, b] =
    days.from <= days.to ? [days.from, days.to] : [days.to, days.from];
  return ymd(a) === ymd(b) ? ymd(a) : `${ymd(a)} ~ ${ymd(b)}`;
}
