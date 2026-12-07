import { approachingLiquidation } from './liquidation';

export const STOP_LOSS_SLIPPAGE_MARGIN_PCT = 0.5;

export const STOP_LOSS_FULL_COVERAGE_PCT = 99;

export type StopLossFlaw =
  | 'unknown'
  | 'none'
  | 'wrong_side'
  | 'too_close'
  | 'already_passed'
  | 'limit_execution'
  | 'paused'
  | 'partial_coverage';

const FLAW_SEVERITY: readonly StopLossFlaw[] = [
  'wrong_side',
  'too_close',
  'limit_execution',
  'paused',
  'partial_coverage',
  'already_passed',
  'unknown',
  'none',
];

export interface StopLossLegInput {
  leg: 'takeProfit' | 'stopLoss';
  triggerPrice: number | string;
  execution: 'market' | 'limit';
  quantity?: number | string | null;
  paused?: boolean | undefined;
}

export interface StopLossProtectionInput {
  side: 'long' | 'short';
  markPrice: number | string | undefined | null;
  liquidationPrice: number | string | undefined | null;
  quantity: number | string | undefined | null;
  legs: readonly StopLossLegInput[] | undefined | null;
}

export interface StopLossProtection {
  effective: boolean;
  triggerPrice?: number;
  coveredPct?: number;
  flaws: StopLossFlaw[];
}

function num(v: number | string | undefined | null): number | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : undefined;
}

const UNKNOWN: StopLossProtection = { effective: false, flaws: ['unknown'] };

export function stopLossOnWrongSide(args: {
  side: 'long' | 'short';
  triggerPrice: number;
  liquidationPrice: number;
}): boolean {
  return args.side === 'long'
    ? args.triggerPrice <= args.liquidationPrice
    : args.triggerPrice >= args.liquidationPrice;
}

export function stopLossProtection(
  args: StopLossProtectionInput,
): StopLossProtection {
  if (!args.legs) return UNKNOWN;
  const stops = args.legs.filter((l) => l.leg === 'stopLoss');
  if (stops.length === 0) return { effective: false, flaws: ['none'] };

  const mark = num(args.markPrice);
  const liq = num(args.liquidationPrice);
  const size = num(args.quantity);
  if (mark === undefined || !(mark > 0)) return UNKNOWN;
  if (liq === undefined || !(liq > 0)) return UNKNOWN;
  if (size === undefined || !(size > 0)) return UNKNOWN;
  if (
    !approachingLiquidation({
      side: args.side,
      markPrice: mark,
      liquidationPrice: liq,
    })
  ) {
    return UNKNOWN;
  }

  const flaws = new Set<StopLossFlaw>();
  let covered = 0;
  let worst: number | undefined;

  for (const leg of stops) {
    const trigger = num(leg.triggerPrice);
    if (trigger === undefined || !(trigger > 0)) {
      flaws.add('unknown');
      continue;
    }
    if (
      stopLossOnWrongSide({
        side: args.side,
        triggerPrice: trigger,
        liquidationPrice: liq,
      })
    ) {
      flaws.add('wrong_side');
      continue;
    }
    if (
      (Math.abs(trigger - liq) / mark) * 100 <
      STOP_LOSS_SLIPPAGE_MARGIN_PCT
    ) {
      flaws.add('too_close');
      continue;
    }
    const passed = args.side === 'long' ? trigger >= mark : trigger <= mark;
    if (passed) {
      flaws.add('already_passed');
      continue;
    }
    if (leg.execution !== 'market') {
      flaws.add('limit_execution');
      continue;
    }
    if (leg.paused === true) {
      flaws.add('paused');
      continue;
    }

    const legQty = num(leg.quantity);
    covered += legQty !== undefined && legQty > 0 ? legQty : size;
    worst =
      worst === undefined
        ? trigger
        : args.side === 'long'
          ? Math.min(worst, trigger)
          : Math.max(worst, trigger);
  }

  const coveredPct = (covered / size) * 100;
  const effective =
    worst !== undefined && coveredPct >= STOP_LOSS_FULL_COVERAGE_PCT;
  if (!effective && covered > 0) flaws.add('partial_coverage');

  return {
    effective,
    ...(worst !== undefined ? { triggerPrice: worst } : {}),
    coveredPct,
    flaws: FLAW_SEVERITY.filter((f) => flaws.has(f)),
  };
}

export function wrongSideStopLosses(args: StopLossProtectionInput): number[] {
  if (!args.legs) return [];
  const liq = num(args.liquidationPrice);
  if (liq === undefined || !(liq > 0)) return [];
  if (
    !approachingLiquidation({
      side: args.side,
      markPrice: args.markPrice,
      liquidationPrice: liq,
    })
  ) {
    return [];
  }

  const wrong = new Set<number>();
  for (const leg of args.legs) {
    if (leg.leg !== 'stopLoss') continue;
    if (leg.paused === true) continue;
    const trigger = num(leg.triggerPrice);
    if (trigger === undefined || !(trigger > 0)) continue;
    if (
      stopLossOnWrongSide({
        side: args.side,
        triggerPrice: trigger,
        liquidationPrice: liq,
      })
    ) {
      wrong.add(trigger);
    }
  }
  return [...wrong].sort((a, b) => a - b);
}

export const LIQUIDATION_PRICE_BAND_PCT = 1;

export function liquidationPriceBand(
  price: number | string | undefined | null,
): number | undefined {
  const p = num(price);
  if (p === undefined || !(p > 0)) return undefined;
  return Math.round(
    Math.log(p) / Math.log(1 + LIQUIDATION_PRICE_BAND_PCT / 100),
  );
}
