import { snapDecimals } from './decimal-format';

export function perpLegUp(
  leg: 'takeProfit' | 'stopLoss',
  side: 'buy' | 'sell',
): boolean {
  return leg === 'takeProfit' ? side === 'buy' : side === 'sell';
}

export function alignTriggerAwayFromAnchor(
  raw: number,
  anchor: number,
  up: boolean,
  tick: number,
): number | undefined {
  if (!(tick > 0)) return raw > 0 ? raw : undefined;
  let aligned = alignTriggerToGrid(raw, up, tick);
  const anchorAligned = snapDecimals(Math.round(anchor / tick) * tick, tick);
  if (up ? aligned <= anchorAligned : aligned >= anchorAligned) {
    aligned = snapDecimals(anchorAligned + (up ? tick : -tick), tick);
  }
  return aligned > 0 ? aligned : undefined;
}

export function alignTriggerToGrid(
  raw: number,
  up: boolean,
  tick: number,
): number {
  if (!(tick > 0)) return raw;
  const steps = raw / tick;
  const eps = 1e-9;
  return snapDecimals(
    (up ? Math.ceil(steps - eps) : Math.floor(steps + eps)) * tick,
    tick,
  );
}

export function limitPriceFromOffsetPct(args: {
  triggerPrice: number;
  offsetPct: number;
  closeSide: 'buy' | 'sell';
}): number {
  const magnitude = Math.abs(args.offsetPct) / 100;
  return args.closeSide === 'sell'
    ? args.triggerPrice * (1 - magnitude)
    : args.triggerPrice * (1 + magnitude);
}

export function limitOnFillSide(
  positionSide: 'long' | 'short',
  triggerPrice: number,
  orderPrice: number,
): boolean {
  if (!(triggerPrice > 0) || !(orderPrice > 0)) return true;
  const offset =
    positionSide === 'long'
      ? triggerPrice - orderPrice
      : orderPrice - triggerPrice;
  return offset >= -Math.abs(triggerPrice) * 1e-12;
}

export function slBeyondLiquidation(args: {
  triggerPrice: number;
  liquidationPrice: number | undefined;
  side: 'long' | 'short';
}): boolean {
  const liq = args.liquidationPrice;
  if (liq === undefined || !(liq > 0)) return false;
  return args.side === 'long'
    ? args.triggerPrice <= liq
    : args.triggerPrice >= liq;
}
