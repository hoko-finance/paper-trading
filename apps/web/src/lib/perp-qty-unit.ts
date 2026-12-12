import type { AssetClass, ExchangeId } from '@hoko/schemas';
import { perpCostForQuantity, perpQuantityForCost } from '@hoko/schemas';
import { t } from '../i18n';
import { isTradFiBase } from './coin-names';
import { ceilToStep, floorToStep } from './grid';
import { perpLossForQuantity, perpQuantityForLoss } from './perp-loss-sizing';

export type PerpQtyUnit = 'base' | 'quote' | 'cont' | 'lot' | 'cost' | 'loss';

export type PerpSizeUnit = Exclude<PerpQtyUnit, 'cost' | 'loss'>;

export function isPerpMoneyUnit(unit: PerpQtyUnit): unit is 'cost' | 'loss' {
  return unit === 'cost' || unit === 'loss';
}

const CONTRACT_UNIT_EXCHANGES: readonly ExchangeId[] = ['okx'];

export interface PerpQtyUnitContext {
  price: number;
  contractMultiplier: number;
  leverage?: number;
  stopPct?: number;
  lossPrice?: number;
  feeRate?: number;
}

export function isTradFiUnderlying(params: {
  assetClass: AssetClass | undefined;
  base: string;
}): boolean {
  if (params.assetClass !== undefined) return params.assetClass !== 'crypto';
  return isTradFiBase(params.base);
}

export interface PerpQtyUnitAvailability {
  exchange: ExchangeId | undefined;
  contractMultiplier: number;
  tradFi: boolean;
}

export function availablePerpQtyUnits(
  ctx: PerpQtyUnitAvailability,
): PerpQtyUnit[] {
  const units: PerpQtyUnit[] = ['base', 'quote'];
  if (
    ctx.contractMultiplier > 0 &&
    ctx.exchange !== undefined &&
    CONTRACT_UNIT_EXCHANGES.includes(ctx.exchange)
  ) {
    units.push('cont');
  }
  if (ctx.tradFi) units.push('lot');
  units.push('cost', 'loss');
  return units;
}

export function availablePerpSizeUnits(
  ctx: PerpQtyUnitAvailability,
): PerpSizeUnit[] {
  return availablePerpQtyUnits(ctx).filter(
    (u): u is PerpSizeUnit => !isPerpMoneyUnit(u),
  );
}

export function perpQtyUnitLabel(
  unit: PerpQtyUnit,
  names: { base: string; quote: string },
): string {
  switch (unit) {
    case 'base':
      return names.base;
    case 'quote':
      return names.quote;
    case 'cont':
      return t('order-contracts-unit');
    case 'lot':
      return t('order-lot');
    case 'cost':
    case 'loss':
      return names.quote;
  }
}

export function perpQtyUnitHint(
  unit: PerpQtyUnit,
  names: { base: string; quote: string },
  contractMultiplier: number,
): string {
  switch (unit) {
    case 'base':
      return t('order-coins');
    case 'quote':
      return t('order-notional-size-price-not-cost');
    case 'cont':
      return t('order-1-contract-contractmultiplier-base', {
        contractMultiplier,
        base: names.base,
      });
    case 'lot':
      return t('order-1-lot-1-base', { base: names.base });
    case 'cost':
      return t('order-margin-fees-changing-leverage-does-not');
    case 'loss':
      return t('perp-loss-unit-hint');
  }
}

export function toPerpBaseQty(
  value: number,
  unit: PerpQtyUnit,
  ctx: PerpQtyUnitContext,
): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  switch (unit) {
    case 'base':
    case 'lot':
      return value;
    case 'quote':
      return ctx.price > 0 ? value / ctx.price : 0;
    case 'cont':
      return ctx.contractMultiplier > 0 ? value * ctx.contractMultiplier : 0;
    case 'cost':
      return perpQuantityForCost({
        cost: value,
        price: ctx.price,
        leverage: ctx.leverage ?? 0,
      });
    case 'loss':
      return perpQuantityForLoss({
        loss: value,
        price: ctx.lossPrice ?? ctx.price,
        leverage: ctx.leverage ?? 0,
        stopPct: ctx.stopPct ?? 0,
        feeRate: ctx.feeRate,
      });
  }
}

export function fromPerpBaseQty(
  baseQty: number,
  unit: PerpQtyUnit,
  ctx: PerpQtyUnitContext,
): number {
  if (!Number.isFinite(baseQty) || baseQty <= 0) return 0;
  switch (unit) {
    case 'base':
    case 'lot':
      return baseQty;
    case 'quote':
      return ctx.price > 0 ? baseQty * ctx.price : 0;
    case 'cont':
      return ctx.contractMultiplier > 0 ? baseQty / ctx.contractMultiplier : 0;
    case 'cost':
      return perpCostForQuantity({
        quantity: baseQty,
        price: ctx.price,
        leverage: ctx.leverage ?? 0,
      });
    case 'loss':
      return perpLossForQuantity({
        quantity: baseQty,
        price: ctx.lossPrice ?? ctx.price,
        leverage: ctx.leverage ?? 0,
        stopPct: ctx.stopPct ?? 0,
        feeRate: ctx.feeRate,
      });
  }
}

export function perpQtyUnitDecimals(
  unit: PerpQtyUnit,
  opts: { lotSize: number; contractMultiplier: number },
): number {
  if (unit === 'quote' || isPerpMoneyUnit(unit)) return 2;
  if (unit === 'cont') {
    return opts.contractMultiplier > 0
      ? stepDecimals(opts.lotSize / opts.contractMultiplier)
      : 0;
  }
  return stepDecimals(opts.lotSize);
}

function stepDecimals(step: number): number {
  if (!Number.isFinite(step) || step <= 0) return 8;
  if (step >= 1) return 0;
  const s = step.toFixed(12).replace(/0+$/, '');
  const dot = s.indexOf('.');
  return dot < 0 ? 0 : Math.min(8, s.length - dot - 1);
}

export function perpQtyUnitValue(
  value: number,
  unit: PerpQtyUnit,
  opts: { lotSize: number; contractMultiplier: number },
): string {
  if (!Number.isFinite(value) || value <= 0) return '';
  const dp = perpQtyUnitDecimals(unit, opts);
  const factor = 10 ** dp;
  const floored = Math.floor(value * factor + 1e-9) / factor;
  if (!(floored > 0)) return '';
  const s = floored.toFixed(dp);
  return s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s;
}

export function perpQtyInputRe(dp: number): RegExp {
  return new RegExp(dp > 0 ? `^\\d*(\\.\\d{0,${dp}})?$` : '^\\d*$');
}

export function perpCloseQtyForPercent(
  heldQty: number,
  pct: number,
  lotSize: number,
): string {
  if (!(heldQty > 0) || !(pct > 0)) return '0';
  const raw = (heldQty * Math.min(pct, 100)) / 100;
  const opts = { lotSize, contractMultiplier: 0 };
  const dp = perpQtyUnitDecimals('base', opts);
  const onGrid =
    lotSize > 0
      ? pct >= 100
        ? ceilToStep(raw, lotSize, dp)
        : floorToStep(raw, lotSize, dp)
      : raw;
  return perpQtyUnitValue(onGrid, 'base', opts) || '0';
}
