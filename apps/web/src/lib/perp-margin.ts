import type { Position } from '@hoko/schemas';

function num(v: string | number | undefined | null): number | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : undefined;
}

export function orderMarginEstimate(o: {
  price: string | number | undefined;
  quantity: string | number | undefined;
  leverage: number | undefined;
  reduceOnly: boolean | undefined;
}): number | undefined {
  if (o.reduceOnly) return undefined;
  const price = num(o.price);
  const qty = num(o.quantity);
  const leverage = num(o.leverage);
  if (price === undefined || !(price > 0)) return undefined;
  if (qty === undefined || !(qty > 0)) return undefined;
  if (leverage === undefined || !(leverage > 0)) return undefined;
  return (price * qty) / leverage;
}

export function maxReducibleMargin(
  p: Pick<
    Position,
    | 'marginUsed'
    | 'leverage'
    | 'notionalUsd'
    | 'markPrice'
    | 'quantity'
    | 'unrealizedPnl'
  >,
): number | undefined {
  const margin = num(p.marginUsed);
  const leverage = num(p.leverage);
  const notional =
    num(p.notionalUsd) ??
    (() => {
      const mark = num(p.markPrice);
      const qty = num(p.quantity);
      return mark !== undefined && qty !== undefined
        ? Math.abs(mark * qty)
        : undefined;
    })();
  if (
    margin === undefined ||
    leverage === undefined ||
    !(leverage > 0) ||
    notional === undefined
  ) {
    return undefined;
  }
  const upl = num(p.unrealizedPnl) ?? 0;
  const initialMargin = notional / leverage;
  return Math.max(0, margin + Math.min(upl, 0) - initialMargin);
}

export function liquidationAfterMarginChange(p: {
  side: 'long' | 'short';
  liquidationPrice: string | number | undefined;
  quantity: string | number | undefined;
  delta: number;
}): number | undefined {
  const liq = num(p.liquidationPrice);
  const qty = Math.abs(num(p.quantity) ?? 0);
  if (liq === undefined || !(qty > 0)) return undefined;
  if (!Number.isFinite(p.delta)) return undefined;
  const shift = p.delta / qty;
  return p.side === 'long' ? Math.max(0, liq - shift) : liq + shift;
}
