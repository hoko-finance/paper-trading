import { zoneOffsetMin } from './display-time';
import { tzLabelOf } from './local-datetime';

export const EXCHANGE_DAY_OFFSET_MIN = 8 * 60;

const pad = (n: number) => String(n).padStart(2, '0');

export function clockText(ms: number, offsetMin: number): string {
  const d = new Date(ms + offsetMin * 60_000);
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

export function dateTimeText(ms: number, offsetMin: number): string {
  const d = new Date(ms + offsetMin * 60_000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${clockText(ms, offsetMin)}`;
}

export function localOffsetMin(ms: number): number {
  return -new Date(ms).getTimezoneOffset();
}

export interface StatusClockView {
  text: string;
  exchange: { at: string; tz: string };
  local: { at: string; tz: string };
}

export function statusClockView(
  ms: number,
  offsets: { display?: number; local?: number } = {},
): StatusClockView {
  const display = offsets.display ?? zoneOffsetMin(ms);
  const local = offsets.local ?? localOffsetMin(ms);
  return {
    text: `${clockText(ms, display)} ${tzLabelOf(display)}`,
    exchange: {
      at: dateTimeText(ms, EXCHANGE_DAY_OFFSET_MIN),
      tz: tzLabelOf(EXCHANGE_DAY_OFFSET_MIN),
    },
    local: { at: dateTimeText(ms, local), tz: tzLabelOf(local) },
  };
}

export function delayToNextSecond(now: number): number {
  return 1000 - (((now % 1000) + 1000) % 1000) + 5;
}
