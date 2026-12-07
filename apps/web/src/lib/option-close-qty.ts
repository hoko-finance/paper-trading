import { formatDecimal } from '@hoko/schemas';
import { decimalsOf } from '@/lib/price-format';

export type CloseQtyUnit = 'contracts' | 'base' | 'pct';

export type CloseQtyBasis = {
  orders: readonly number[];
  step: number;
  minBase: number;
  contractMult: number;
};

const EPS = 1e-9;

function lotsIn(qty: number, step: number): number {
  return Math.max(0, Math.round(qty / step));
}

export function totalLots(b: CloseQtyBasis): number {
  return b.orders.reduce((a, q) => a + lotsIn(q, b.step), 0);
}

export function minLots(b: CloseQtyBasis): number {
  return Math.max(1, Math.ceil(b.minBase / b.step - EPS));
}

export function basisUsable(b: CloseQtyBasis | undefined): b is CloseQtyBasis {
  return b !== undefined && b.step > 0 && totalLots(b) > 0;
}

export function closeQtyUnits(b: CloseQtyBasis): CloseQtyUnit[] {
  return lotsAreWholeContracts(b.step, b.contractMult)
    ? ['contracts', 'base', 'pct']
    : ['base', 'pct'];
}

export function lotsAreWholeContracts(
  step: number,
  contractMult: number,
): boolean {
  const r = contractMult > 0 ? step / contractMult : 0;
  return r >= 1 - EPS && Math.abs(r - Math.round(r)) < 1e-6;
}

export function pctOfLots(b: CloseQtyBasis, lots: number): string {
  const n = totalLots(b);
  if (lots >= n) return '100';
  const exact = (lots / n) * 100;
  const up = Math.ceil(exact * 1e6 - 1e-6) / 1e6;
  return trimZeros(up.toFixed(6));
}

export function effectiveLots(b: CloseQtyBasis, pct: number): number {
  if (!(pct > 0)) return 0;
  const min = minLots(b);
  let sum = 0;
  for (const q of b.orders) {
    const lots = lotsIn(q, b.step);
    if (lots <= 0) continue;
    const floored = Math.floor((lots * Math.min(pct, 100)) / 100 + EPS);
    sum += floored < min ? Math.min(min, lots) : floored;
  }
  return sum;
}

export type CloseQtyAdjust = 'capped' | 'rounded' | 'raised';

export type CloseQtySnap = {
  lots: number;
  pct: string;
  adjust?: CloseQtyAdjust;
};

export function snapCloseQty(
  b: CloseQtyBasis,
  unit: CloseQtyUnit,
  raw: string,
): CloseQtySnap | undefined {
  const s = raw.trim();
  const v = Number(s);
  if (s === '' || !Number.isFinite(v) || v < 0) return undefined;
  const n = totalLots(b);
  if (n <= 0) return undefined;
  const exact =
    unit === 'contracts'
      ? (v * b.contractMult) / b.step
      : unit === 'base'
        ? v / b.step
        : (v / 100) * n;
  if (exact > n + EPS) return { lots: n, pct: '100', adjust: 'capped' };
  let lots = Math.round(exact);
  let adjust: CloseQtyAdjust | undefined =
    Math.abs(lots - exact) > 1e-6 ? 'rounded' : undefined;
  const min = minLots(b);
  if (lots < min) {
    lots = Math.min(min, n);
    adjust = 'raised';
  }
  return { lots, pct: pctOfLots(b, lots), ...(adjust ? { adjust } : {}) };
}

export function lotsText(
  b: CloseQtyBasis,
  unit: CloseQtyUnit,
  lots: number,
): string {
  if (unit === 'contracts') {
    return trimZeros(((lots * b.step) / b.contractMult).toFixed(0));
  }
  if (unit === 'base') {
    return trimZeros((lots * b.step).toFixed(decimalsOf(b.step)));
  }
  return trimZeros(((lots / totalLots(b)) * 100).toFixed(2));
}

export function pctText(
  b: CloseQtyBasis,
  unit: CloseQtyUnit,
  pct: string,
): string {
  const p = Number(pct);
  if (pct.trim() === '' || !Number.isFinite(p)) return '';
  if (unit === 'pct') return trimZeros(p.toFixed(2));
  return lotsText(b, unit, effectiveLots(b, p));
}

export function closeQtyInputRe(b: CloseQtyBasis, unit: CloseQtyUnit): RegExp {
  if (unit === 'contracts') return /^\d*$/;
  const dp = unit === 'base' ? decimalsOf(b.step) : 2;
  return dp > 0 ? new RegExp(`^\\d*(\\.\\d{0,${dp}})?$`) : /^\d*$/;
}

function trimZeros(s: string): string {
  return s.includes('.') ? s.replace(/\.?0+$/, '') : s;
}

export function rebaseTypedQty(
  qty: string,
  prevUnitBase: number,
  nextUnitBase: number,
): string {
  const n = Number(qty);
  if (
    !(n > 0) ||
    !(prevUnitBase > 0) ||
    !(nextUnitBase > 0) ||
    prevUnitBase === nextUnitBase
  ) {
    return qty;
  }
  return formatDecimal((n * prevUnitBase) / nextUnitBase, 8);
}
