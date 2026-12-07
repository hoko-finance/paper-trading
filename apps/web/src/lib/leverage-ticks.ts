const TIERS: readonly {
  upTo: number;
  ticks: readonly number[];
  narrowHidden?: number;
}[] = [
  { upTo: 20, ticks: [1, 2, 5, 8, 10, 15] },
  { upTo: 50, ticks: [1, 5, 10, 15, 20, 30] },
  { upTo: 100, ticks: [1, 5, 10, 20, 50, 75], narrowHidden: 5 },
];

const HIGH_CAP_TICKS = [1, 10, 20, 50, 75, 100] as const;
const HIGH_CAP_STEP = 25;

const HIGH_CAP_NARROW_HIDDEN = { above: 150, tick: 10 } as const;

export function hiddenOnSmallScreen(max: number, v: number): boolean {
  if (v >= max) return false;
  if (max > HIGH_CAP_NARROW_HIDDEN.above) {
    return v === HIGH_CAP_NARROW_HIDDEN.tick;
  }
  return TIERS.find((t) => max <= t.upTo)?.narrowHidden === v;
}

export function leverageTicks(max: number): number[] {
  const base = TIERS.find((t) => max <= t.upTo)?.ticks ?? [
    ...HIGH_CAP_TICKS,
    ...Array.from(
      { length: Math.floor((max - 100) / HIGH_CAP_STEP) },
      (_, i) => 100 + HIGH_CAP_STEP * (i + 1),
    ),
  ];
  return [...base.filter((v) => v < max), max];
}
