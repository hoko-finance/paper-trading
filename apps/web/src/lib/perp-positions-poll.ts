export const POSITIONS_POLL_FAST_MS = 3_000;
export const POSITIONS_POLL_MS = 10_000;

export const POSITIONS_POLL_MIN_GAP_MS = 1_000;

export function sendAnchoredBeat(minGapMs = POSITIONS_POLL_MIN_GAP_MS) {
  let sentAt = Number.NEGATIVE_INFINITY;
  let settledAt = Number.NEGATIVE_INFINITY;
  const armed = new Map<number, number>();
  return {
    markSent(at: number = Date.now()): void {
      sentAt = at;
    },
    markSettled(at: number = Date.now()): void {
      settledAt = at;
    },
    remaining(periodMs: number, now: number = Date.now()): number {
      const due = Math.max(sentAt + periodMs, settledAt + minGapMs);
      const left = due - now;
      let next: number;
      if (left > 0) next = Math.min(periodMs, left);
      else if (-left < minGapMs) next = armed.get(periodMs) ?? minGapMs;
      else next = minGapMs;
      armed.set(periodMs, next);
      return next;
    },
  };
}

export const positionsBeat = sendAnchoredBeat();

export function positionsPoll(fast: boolean): {
  staleTime: number;
  refetchInterval: () => number;
} {
  const period = fast ? POSITIONS_POLL_FAST_MS : POSITIONS_POLL_MS;
  return {
    staleTime: fast ? 1_000 : 5_000,
    refetchInterval: () => positionsBeat.remaining(period),
  };
}
