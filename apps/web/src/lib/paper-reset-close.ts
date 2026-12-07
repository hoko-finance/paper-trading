export function isResetClosed(
  r: { realizedPnlUsd?: string; openedAt: number; closedAt: number },
  resets: readonly number[],
): boolean {
  if (r.realizedPnlUsd !== undefined) return false;
  return resets.some((b) => r.openedAt < b && r.closedAt >= b);
}
