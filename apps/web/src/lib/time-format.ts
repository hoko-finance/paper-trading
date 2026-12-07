import { fmtDateMinute, fmtHourMinute } from './display-time';

export function fmtTime(ts: number): string {
  if (!ts) return '—';
  return fmtDateMinute(ts);
}

export function fmtClock(ts: number): string {
  if (!ts) return '—';
  return fmtHourMinute(ts);
}
