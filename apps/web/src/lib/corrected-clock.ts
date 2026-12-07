let read: (() => number) | null = null;

export function provideCorrectedClock(fn: () => number): void {
  read = fn;
}

export function correctedNow(): number {
  if (read == null) return Date.now();
  const now = read();
  return Number.isFinite(now) ? now : Date.now();
}
