import {
  civilDay,
  DAY_MS,
  knownZone,
  rthSessions,
  sessionSpecOfBase,
  type TradFiSession,
  wallTime,
} from '@hoko/market-hours';
import type { PriceAlert, PriceAlertActiveWindow } from '@hoko/schemas';

export function alertSessionSpec(symbol: string): TradFiSession | null {
  return sessionSpecOfBase(symbol.split('-')[0] ?? symbol);
}

const sessionCache = new Map<
  string,
  ReadonlyArray<readonly [number, number]>
>();
const SESSION_CACHE_MAX = 512;

function spansAround(
  spec: TradFiSession,
  key: string,
  t: number,
): ReadonlyArray<readonly [number, number]> {
  const day = Math.floor(t / DAY_MS);
  const k = `${key}|${day}`;
  const hit = sessionCache.get(k);
  if (hit) return hit;
  const spans = rthSessions(
    spec,
    (day - 1) * DAY_MS,
    (day + 2) * DAY_MS,
  ).flatMap((s) => s.spans);
  if (sessionCache.size >= SESSION_CACHE_MAX) sessionCache.clear();
  sessionCache.set(k, spans);
  return spans;
}

export function inRegularSession(symbol: string, t: number): boolean {
  const spec = alertSessionSpec(symbol);
  if (!spec) return false;
  return spansAround(spec, symbol, t).some(([a, b]) => t >= a && t < b);
}

function isoWeekday(day: number): number {
  return ((((day + 3) % 7) + 7) % 7) + 1;
}

export function inCustomWindow(
  w: Extract<PriceAlertActiveWindow, { kind: 'custom' }>,
  t: number,
): boolean {
  if (!knownZone(w.timeZone)) return false;
  const zone = { kind: 'iana', name: w.timeZone } as const;
  const day = civilDay(zone, t);
  const minute = (t - wallTime(zone, day, 0)) / 60_000;
  const days = new Set(w.days);
  if (w.endMin > w.startMin) {
    return (
      days.has(isoWeekday(day)) && minute >= w.startMin && minute < w.endMin
    );
  }
  return (
    (days.has(isoWeekday(day)) && minute >= w.startMin) ||
    (days.has(isoWeekday(day - 1)) && minute < w.endMin)
  );
}

export function alertActiveAt(
  alert: Pick<PriceAlert, 'activeWindow' | 'symbol'>,
  t: number,
): boolean {
  const w = alert.activeWindow;
  if (!w || w.kind === 'always') return true;
  if (w.kind === 'session') return inRegularSession(alert.symbol, t);
  return inCustomWindow(w, t);
}
