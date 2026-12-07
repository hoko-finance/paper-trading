const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const DAY_OFFSET = 8 * HOUR;
const WEEK_ANCHOR = 4 * DAY - DAY_OFFSET;

export type BarUnit = 'm' | 'H' | 'D' | 'W' | 'M';

export function parseBarTimeframe(
  tf: string,
): { unit: BarUnit; count: number } | undefined {
  const m = /^([1-9]\d{0,3})([mHDWM])$/.exec(tf);
  if (!m) return undefined;
  return { unit: m[2] as BarUnit, count: Number(m[1]) };
}

export function barBucketStart(
  ts: number,
  unit: BarUnit,
  count: number,
): number {
  switch (unit) {
    case 'm':
    case 'H': {
      const step = count * (unit === 'm' ? MIN : HOUR);
      const day = Math.floor((ts + DAY_OFFSET) / DAY) * DAY - DAY_OFFSET;
      return day + Math.floor((ts - day) / step) * step;
    }
    case 'D': {
      const step = count * DAY;
      return Math.floor((ts + DAY_OFFSET) / step) * step - DAY_OFFSET;
    }
    case 'W': {
      const step = count * 7 * DAY;
      return Math.floor((ts - WEEK_ANCHOR) / step) * step + WEEK_ANCHOR;
    }
    case 'M': {
      const d = new Date(ts + DAY_OFFSET);
      const idx = d.getUTCFullYear() * 12 + d.getUTCMonth();
      const start = idx - (idx % count);
      return Date.UTC(Math.floor(start / 12), start % 12, 1) - DAY_OFFSET;
    }
  }
}
