import { floorToStep } from './grid';
import { type PerpQtyUnit, toPerpBaseQty } from './perp-qty-unit';

export interface PerpLeveragePair {
  long: number;
  short: number;
}

export interface PerpOrderQtyParams {
  value: number;
  unit: PerpQtyUnit;
  price: number;
  contractMultiplier: number;
  leverage: PerpLeveragePair;
  lotSize: number;
  qtyDp: number;
  stopPct?: number;
  feeRate?: number;
  lossPrice?: { buy: number; sell: number };
}

export function perpLeverageFor(
  leverage: PerpLeveragePair,
  side: 'buy' | 'sell',
): number {
  return side === 'buy' ? leverage.long : leverage.short;
}

export function sharedPerpLeverage(leverage: PerpLeveragePair): number {
  return Math.min(leverage.long, leverage.short);
}

export function perpOrderBaseQty(
  params: PerpOrderQtyParams,
  side: 'buy' | 'sell',
): number {
  return toPerpBaseQty(params.value, params.unit, {
    price: params.price,
    contractMultiplier: params.contractMultiplier,
    leverage: perpLeverageFor(params.leverage, side),
    ...(params.stopPct !== undefined ? { stopPct: params.stopPct } : {}),
    ...(params.feeRate !== undefined ? { feeRate: params.feeRate } : {}),
    ...(params.lossPrice ? { lossPrice: params.lossPrice[side] } : {}),
  });
}

export function perpOrderQty(
  params: PerpOrderQtyParams,
  side: 'buy' | 'sell',
): number {
  const raw = perpOrderBaseQty(params, side);
  return params.lotSize > 0
    ? floorToStep(raw, params.lotSize, params.qtyDp)
    : raw;
}

export function perpOrderQtyShared(params: PerpOrderQtyParams): number {
  return Math.min(perpOrderQty(params, 'buy'), perpOrderQty(params, 'sell'));
}

export function perpOrderQtyDiffersBySide(params: PerpOrderQtyParams): boolean {
  return perpOrderQty(params, 'buy') !== perpOrderQty(params, 'sell');
}

export function perpOrderQtyTruncated(
  params: PerpOrderQtyParams,
  side: 'buy' | 'sell',
): boolean {
  const raw = perpOrderBaseQty(params, side);
  if (!(raw > 0)) return false;
  return perpOrderQty(params, side) < raw * (1 - 1e-9);
}
