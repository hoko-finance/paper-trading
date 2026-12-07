export interface CoverRule {
  side: 'tp' | 'sl';
  kind: 'fixed' | 'trailing' | 'breakeven';
  ratio: string;
}

const EPS = 1e-9;
const num = (s: string): number => {
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
};
const round2 = (n: number): number => Math.round(n * 100) / 100;

export function sideCover(
  rules: readonly CoverRule[],
  side: 'tp' | 'sl',
): number {
  return round2(
    rules.reduce(
      (a, r) =>
        a + (r.side === side && r.kind !== 'breakeven' ? num(r.ratio) : 0),
      0,
    ),
  );
}

export function sideUncovered(
  rules: readonly CoverRule[],
  side: 'tp' | 'sl',
): number {
  const cover = sideCover(rules, side);
  if (!(cover > 0) || cover >= 100 - EPS) return 0;
  return round2(100 - cover);
}
