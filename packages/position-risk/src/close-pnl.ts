import type { InstrumentRef } from '@hoko/schemas';
import { usdQuoteCurrency } from './quote';

export function grossClosePnl(args: {
  positionSide: 'long' | 'short';
  entryPrice: number;
  closePrice: number;
  qty: number;
}): number {
  const diff =
    args.positionSide === 'long'
      ? args.closePrice - args.entryPrice
      : args.entryPrice - args.closePrice;
  return diff * args.qty;
}

export interface ClosePnl {
  pnl: number;
  currency: string;
  priceChangeRatio: number;
  roe?: number;
}

export function closePnl(input: {
  ref: Pick<InstrumentRef, 'marketType' | 'symbol'>;
  positionSide: 'long' | 'short';
  entryPrice: number | string | null | undefined;
  closePrice: number | string | null | undefined;
  qty: number | string | null | undefined;
  leverage?: number | string | null | undefined;
}): ClosePnl | undefined {
  const currency = usdQuoteCurrency(input.ref);
  if (!currency) return undefined;
  const entryPrice = num(input.entryPrice);
  const closePrice = num(input.closePrice);
  const qty = num(input.qty);
  if (entryPrice === undefined || closePrice === undefined) return undefined;
  if (qty === undefined || !(qty > 0)) return undefined;
  if (!(entryPrice > 0) || !(closePrice > 0)) return undefined;
  const pnl = grossClosePnl({
    positionSide: input.positionSide,
    entryPrice,
    closePrice,
    qty,
  });
  const priceChangeRatio = (closePrice - entryPrice) / entryPrice;
  const leverage = num(input.leverage);
  const roe =
    input.ref.marketType === 'perp' && leverage !== undefined && leverage > 0
      ? (pnl / (entryPrice * qty)) * leverage
      : undefined;
  return {
    pnl,
    currency,
    priceChangeRatio,
    ...(roe !== undefined ? { roe } : {}),
  };
}

function num(value: number | string | null | undefined): number | undefined {
  if (value === null || value === undefined || value === '') return undefined;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : undefined;
}
