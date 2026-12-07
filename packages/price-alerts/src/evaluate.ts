import { barBucketStart, parseBarTimeframe } from '@hoko/market-hours';
import type { PriceAlert, PriceAlertCondition } from '@hoko/schemas';
import { targetLevelAt } from './line-value';
import { alertActiveAt } from './window';

export interface PricePoint {
  time: number;
  price: number;
}

export type EvaluateResult =
  | {
      fired: false;
      alert: PriceAlert;
    }
  | {
      fired: true;
      alert: PriceAlert;
      direction: 'up' | 'down';
      level: number;
      gapMs: number;
    };

function crossing(
  condition: PriceAlertCondition,
  prev: number,
  l0: number,
  cur: number,
  l1: number,
): 'up' | 'down' | undefined {
  if (condition !== 'crossDown' && prev < l0 && cur >= l1) return 'up';
  if (condition !== 'crossUp' && prev > l0 && cur <= l1) return 'down';
  return undefined;
}

interface Hit {
  direction: 'up' | 'down';
  level: number;
}

const inside = (p: number, lo: number, hi: number) => p >= lo && p <= hi;

function channelHit(
  condition: PriceAlertCondition,
  prev: number | undefined,
  cur: number,
  lo: number,
  hi: number,
): Hit | undefined {
  const upper = { direction: 'up', level: hi } as const;
  const lower = { direction: 'down', level: lo } as const;
  switch (condition) {
    case 'enterChannel':
      if (prev === undefined || inside(prev, lo, hi) || !inside(cur, lo, hi))
        return undefined;
      return prev < lo
        ? { direction: 'up', level: lo }
        : { direction: 'down', level: hi };
    case 'exitChannel':
      if (prev === undefined || !inside(prev, lo, hi) || inside(cur, lo, hi))
        return undefined;
      return cur > hi ? upper : lower;
    case 'insideChannel':
      return inside(cur, lo, hi)
        ? { direction: cur - lo <= hi - cur ? 'down' : 'up', level: cur }
        : undefined;
    case 'outsideChannel':
      return cur > hi ? upper : cur < lo ? lower : undefined;
    default:
      return undefined;
  }
}

function hitOf(
  alert: PriceAlert,
  prev: PricePoint | undefined,
  cur: PricePoint,
): Hit | undefined {
  const t = alert.target;
  if (t.kind === 'channel') {
    return channelHit(
      alert.condition,
      prev?.price,
      cur.price,
      Number(t.lower),
      Number(t.upper),
    );
  }
  const l1 = targetLevelAt(t, cur.time);
  if (l1 === undefined || !Number.isFinite(l1)) return undefined;
  if (alert.condition === 'above')
    return cur.price > l1 ? { direction: 'up', level: l1 } : undefined;
  if (alert.condition === 'below')
    return cur.price < l1 ? { direction: 'down', level: l1 } : undefined;
  if (!prev) return undefined;
  const l0 = targetLevelAt(t, prev.time);
  if (l0 === undefined || !Number.isFinite(l0)) return undefined;
  const direction = crossing(alert.condition, prev.price, l0, cur.price, l1);
  return direction ? { direction, level: l1 } : undefined;
}

function barOf(alert: PriceAlert, time: number): number | undefined {
  if (alert.frequency.kind !== 'perBar') return undefined;
  const tf = parseBarTimeframe(alert.frequency.timeframe);
  return tf ? barBucketStart(time, tf.unit, tf.count) : undefined;
}

export function evaluate(
  alert: PriceAlert,
  prev: PricePoint | undefined,
  cur: PricePoint,
  now: number,
): EvaluateResult {
  const idle: EvaluateResult = { fired: false, alert };
  if (alert.status !== 'active') return idle;
  if (!Number.isFinite(cur.price)) return idle;
  if (prev && !Number.isFinite(prev.price)) return idle;
  if (alert.end?.kind === 'at' && now >= alert.end.at) return idle;
  if (!alertActiveAt(alert, cur.time)) return idle;

  const hit = hitOf(alert, prev, cur);
  if (!hit) return idle;

  const f = alert.frequency;
  if (
    f.kind === 'every' &&
    alert.lastTriggeredAt !== undefined &&
    alert.lastTriggeredAt >= (alert.armedAt ?? 0) &&
    now - alert.lastTriggeredAt < f.cooldownSec * 1000
  ) {
    return idle;
  }
  const bar = barOf(alert, cur.time);
  if (f.kind === 'perBar') {
    if (bar === undefined || bar === alert.lastBarStart) return idle;
  }

  const count = (alert.triggerCount ?? 0) + 1;
  const done =
    f.kind === 'once' ||
    (alert.end?.kind === 'count' && count >= alert.end.count);
  const next: PriceAlert = {
    ...alert,
    lastTriggeredAt: now,
    triggerCount: count,
    ...(bar !== undefined ? { lastBarStart: bar } : {}),
    ...(done ? { status: 'triggered', triggeredAt: now } : {}),
  };

  return {
    fired: true,
    alert: next,
    direction: hit.direction,
    level: hit.level,
    gapMs: prev ? Math.max(0, cur.time - prev.time) : 0,
  };
}

export function expireIfDue(
  alert: PriceAlert,
  now: number,
): PriceAlert | undefined {
  if (alert.status !== 'active' && alert.status !== 'paused') return undefined;
  if (alert.end?.kind !== 'at' || now < alert.end.at) return undefined;
  return { ...alert, status: 'expired' };
}
