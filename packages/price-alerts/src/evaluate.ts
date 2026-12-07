import type { PriceAlert, PriceAlertCondition } from '@hoko/schemas';
import { targetLevelAt } from './line-value';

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

export function evaluate(
  alert: PriceAlert,
  prev: PricePoint | undefined,
  cur: PricePoint,
  now: number,
): EvaluateResult {
  const idle: EvaluateResult = { fired: false, alert };
  if (alert.status !== 'active' || !prev) return idle;
  if (!Number.isFinite(prev.price) || !Number.isFinite(cur.price)) return idle;

  const l0 = targetLevelAt(alert.target, prev.time);
  const l1 = targetLevelAt(alert.target, cur.time);
  if (l0 === undefined || l1 === undefined) return idle;
  if (!Number.isFinite(l0) || !Number.isFinite(l1)) return idle;

  const direction = crossing(alert.condition, prev.price, l0, cur.price, l1);
  if (!direction) return idle;

  if (
    alert.frequency.kind === 'every' &&
    alert.lastTriggeredAt !== undefined &&
    now - alert.lastTriggeredAt < alert.frequency.cooldownSec * 1000
  ) {
    return idle;
  }

  const next: PriceAlert =
    alert.frequency.kind === 'once'
      ? {
          ...alert,
          status: 'triggered',
          triggeredAt: now,
          lastTriggeredAt: now,
        }
      : { ...alert, lastTriggeredAt: now };

  return {
    fired: true,
    alert: next,
    direction,
    level: l1,
    gapMs: Math.max(0, cur.time - prev.time),
  };
}
