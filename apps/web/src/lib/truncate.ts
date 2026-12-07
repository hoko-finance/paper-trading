export function truncTo(n: number, dp: number): number {
  if (!Number.isFinite(n) || dp < 0 || Math.abs(n) >= 1e21) return n;
  const s = n.toFixed(Math.min(dp + 6, 100));
  const dot = s.indexOf('.');
  const cut = Number(dp === 0 ? s.slice(0, dot) : s.slice(0, dot + dp + 1));
  return cut === 0 ? 0 : cut;
}

export function truncFixed(n: number, dp: number): string {
  return truncTo(n, dp).toFixed(dp);
}
