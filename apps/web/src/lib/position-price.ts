import type { MarketType, PositionCloseRow } from '@hoko/schemas';
import { fmtPx, parseOptionSymbol } from './option-format';
import { fmtUsd } from './perp-format';

export function fmtInstrumentPrice(
  ref: { marketType: MarketType; symbol: string },
  v: string | undefined,
): string {
  if (v === undefined) return '—';
  if (ref.marketType === 'option') {
    const { unit } = parseOptionSymbol(ref.symbol);
    if (unit !== 'USD') return `${fmtPx(v)} ${unit}`;
  }
  return fmtUsd(v);
}

export function settlementIndexPrice(r: PositionCloseRow): string | undefined {
  if (r.pnlUsdRate) return r.pnlUsdRate;
  return r.exchange === 'okx' ? r.closePrice : undefined;
}

export function fmtClosePrice(r: PositionCloseRow): string {
  if (r.closeKind === 'settlement' && r.marketType === 'option') {
    const idx = settlementIndexPrice(r);
    return idx === undefined ? '—' : fmtUsd(idx);
  }
  return fmtInstrumentPrice(r, r.closePrice);
}
