import {
  aggregateRth,
  type RthSession,
  type RthTimeframe,
  rthBuckets,
  spansOf,
} from './rth-bars';

export const RTH_DAILY_VERSION = 1;

export function rthDaySignature(session: RthSession): string {
  return session.spans.map(([a, b]) => `${a}-${b}`).join(',');
}

export function rthDailyToBuckets<
  T extends {
    time: number;
    open: number;
    high: number;
    low: number;
    close: number;
    volume?: number | undefined;
  },
>(daily: readonly T[], tf: RthTimeframe, sessions: readonly RthSession[]): T[] {
  return aggregateRth(daily, spansOf(sessions), rthBuckets(tf, sessions));
}
