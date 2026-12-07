import type { ExchangeId } from '@hoko/schemas';
import { useMemo, useState } from 'react';
import type { QtyField } from '@/components/tpsl/position-tpsl-rule-card';
import { useOptionInstrument } from '@/hooks/use-option-market';
import { t } from '@/i18n';
import {
  basisUsable,
  type CloseQtyBasis,
  type CloseQtyUnit,
  closeQtyInputRe,
  closeQtyUnits,
  effectiveLots,
  lotsText,
  minLots,
  snapCloseQty,
  totalLots,
} from '@/lib/option-close-qty';
import { decStr, parseOptionSymbol } from '@/lib/option-format';
import type { PositionRuleDraft } from '@/lib/position-tpsl-rules';
import { decimalsOf } from '@/lib/price-format';

export function useOptionCloseQtyField(args: {
  exchange: ExchangeId;
  symbol: string;
  orders: readonly number[];
  store: 'pct' | 'base';
}): {
  field?: QtyField;
  alloc?: (rules: PositionRuleDraft[]) => { used: string; cap: string };
  basis?: CloseQtyBasis;
} {
  const { exchange, symbol, orders, store } = args;
  const asset = parseOptionSymbol(symbol).asset;
  const instQ = useOptionInstrument(exchange, symbol);
  const ordersKey = orders.join(',');
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed by value, not array identity
  const basis = useMemo((): CloseQtyBasis | undefined => {
    const inst = instQ.data;
    if (!inst) return undefined;
    const b: CloseQtyBasis = {
      orders: orders.filter((q) => q > 0),
      step: Number(inst.lotSize),
      minBase: Number(inst.minTradeSize) || 0,
      contractMult: Number(inst.contractMultiplier) || 0,
    };
    return basisUsable(b) ? b : undefined;
  }, [instQ.data, ordersKey]);
  const [unitPick, setUnitPick] = useState<CloseQtyUnit>('contracts');
  if (!basis) return {};
  const b = basis;
  const offered = closeQtyUnits(b);
  const unit: CloseQtyUnit = offered.includes(unitPick)
    ? unitPick
    : (offered[0] ?? 'pct');

  const totalBase = b.orders.reduce((a, q) => a + q, 0);
  const pctOf = (stored: string): number => {
    const v = Number(stored);
    if (stored.trim() === '' || !Number.isFinite(v)) return Number.NaN;
    return store === 'pct' ? v : (v / totalBase) * 100;
  };
  const storedOf = (n: number, pct: string): string =>
    store === 'pct' ? pct : trimZeros((n * b.step).toFixed(decimalsOf(b.step)));

  const unitLabel = (u: CloseQtyUnit) =>
    u === 'contracts' ? t('order-contracts-unit') : u === 'base' ? asset : '%';
  const withUnit = (u: CloseQtyUnit, v: string) =>
    u === 'contracts'
      ? t('option-v0-contract', { v0: v })
      : u === 'base'
        ? `${v} ${asset}`
        : `${v}%`;
  const lotUnit: CloseQtyUnit = offered.includes('contracts')
    ? 'contracts'
    : 'base';
  const inUnit = (n: number, u: CloseQtyUnit = unit) =>
    withUnit(u, lotsText(b, u, n));
  const text = (stored: string): string => {
    const p = pctOf(stored);
    if (!Number.isFinite(p)) return '';
    if (unit === 'pct') return decStr(p, 2);
    return lotsText(b, unit, effectiveLots(b, p));
  };

  const field: QtyField = {
    unit,
    units: offered.map((u) => ({ value: u, label: unitLabel(u) })),
    onUnit: (u) => setUnitPick(u as CloseQtyUnit),
    re: closeQtyInputRe(b, unit),
    text,
    label: (stored) => {
      const s = text(stored);
      return s === '' ? '—' : withUnit(unit, s);
    },
    snap: (raw) => {
      const r = snapCloseQty(b, unit, raw);
      if (!r) return undefined;
      const now = inUnit(r.lots);
      const note =
        r.adjust === 'capped'
          ? t('option-close-qty-capped', { max: now })
          : r.adjust === 'raised'
            ? t('option-close-qty-raised', {
                min: inUnit(minLots(b), lotUnit),
                v: now,
              })
            : r.adjust === 'rounded'
              ? t('option-close-qty-rounded', {
                  step: inUnit(1, lotUnit),
                  v: now,
                })
              : undefined;
      return { value: storedOf(r.lots, r.pct), ...(note ? { note } : {}) };
    },
    note: (stored) => {
      if (b.orders.length < 2) return undefined;
      const p = pctOf(stored);
      if (!(p > 0)) return undefined;
      const asked = Math.round((Math.min(p, 100) / 100) * totalLots(b));
      const real = effectiveLots(b, p);
      return real === asked
        ? undefined
        : t('option-close-qty-per-order', { v: inUnit(real) });
    },
  };

  const alloc = (rules: PositionRuleDraft[]) => {
    if (unit === 'pct') {
      const used = rules.reduce((a, r) => a + (pctOf(r.qty) || 0), 0);
      return { used: decStr(used, 2), cap: '100 %' };
    }
    const used = rules.reduce(
      (a, r) => a + effectiveLots(b, pctOf(r.qty) || 0),
      0,
    );
    return {
      used: lotsText(b, unit, used),
      cap: `${lotsText(b, unit, totalLots(b))} ${unitLabel(unit)}`,
    };
  };

  return { field, alloc, basis: b };
}

function trimZeros(s: string): string {
  return s.includes('.') ? s.replace(/\.?0+$/, '') : s;
}
