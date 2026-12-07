export const LIQUIDATION_BUCKETS = [50, 70, 85] as const;

export const LIQUIDATION_IMMINENT_DISTANCE_PCT = 2;

export const LIQUIDATION_IMMINENT_BUCKET = 100;

export const LIQUIDATION_PROTECTED_BUCKET = Math.max(...LIQUIDATION_BUCKETS);

export interface LiquidationDistanceInput {
  side: 'long' | 'short';
  markPrice: number | string | undefined | null;
  liquidationPrice: number | string | undefined | null;
}

export interface LiquidationRiskInput extends LiquidationDistanceInput {
  entryPrice: number | string | undefined | null;
}

function num(v: number | string | undefined | null): number | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : undefined;
}

export function approachingLiquidation(
  args: LiquidationDistanceInput,
): boolean {
  const mark = num(args.markPrice);
  const liq = num(args.liquidationPrice);
  if (mark === undefined || liq === undefined) return false;
  if (!(mark > 0) || !(liq > 0)) return false;
  return args.side === 'long' ? mark > liq : mark < liq;
}

export function liquidationDistance(
  args: LiquidationDistanceInput,
): number | undefined {
  if (!approachingLiquidation(args)) return undefined;
  const mark = num(args.markPrice) as number;
  const liq = num(args.liquidationPrice) as number;
  return (Math.abs(mark - liq) / mark) * 100;
}

export function liquidationBufferUsedPct(
  args: LiquidationRiskInput,
): number | undefined {
  if (!approachingLiquidation(args)) return undefined;
  const mark = num(args.markPrice) as number;
  const liq = num(args.liquidationPrice) as number;
  const entry = num(args.entryPrice);
  if (entry === undefined || !(entry > 0)) return undefined;

  const span = args.side === 'long' ? entry - liq : liq - entry;
  if (!(span > 0)) return undefined;

  const moved = args.side === 'long' ? entry - mark : mark - entry;
  if (moved <= 0) return 0;
  return (moved / span) * 100;
}

export function liquidationBucket(
  args: LiquidationRiskInput,
): number | undefined {
  const distance = liquidationDistance(args);
  if (distance === undefined) return undefined;
  if (distance < LIQUIDATION_IMMINENT_DISTANCE_PCT) {
    return LIQUIDATION_IMMINENT_BUCKET;
  }
  const used = liquidationBufferUsedPct(args);
  if (used === undefined) return undefined;
  return LIQUIDATION_BUCKETS.filter((b) => used >= b).at(-1);
}
