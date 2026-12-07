import type { PerpMarginMode, PerpMaxOpenInfo } from '@hoko/schemas';
import { maxPerpQuantity, PERP_MAX_QTY_SAFETY } from '@hoko/schemas';
import { floorToStep } from '@/lib/grid';

export function maxOpenAtPrice(
  info: PerpMaxOpenInfo,
  from: string | undefined,
  to: string | undefined,
): PerpMaxOpenInfo {
  const fromPx = Number(from);
  if (!(fromPx > 0)) return info;
  const toPx = Number(to);
  if (!(toPx > 0)) return {};
  if (toPx <= fromPx) return info;
  const ratio = fromPx / toPx;
  const scale = (v: string | undefined) => {
    const n = Number(v);
    return v === undefined || !Number.isFinite(n) ? v : String(n * ratio);
  };
  const buy = scale(info.buy);
  const sell = scale(info.sell);
  return {
    ...(buy !== undefined ? { buy } : {}),
    ...(sell !== undefined ? { sell } : {}),
  };
}

export function planMaxOpen(
  info: PerpMaxOpenInfo,
  lastPrice: number,
  anchor: number,
): PerpMaxOpenInfo {
  return maxOpenAtPrice(
    info,
    lastPrice > 0 ? String(lastPrice) : undefined,
    anchor > 0 ? String(anchor) : undefined,
  );
}

export function perpAvailableMargin(
  account: { availableMargin?: string; walletBalance?: string } | undefined,
  marginMode: PerpMarginMode,
): number {
  const margin = Number(account?.availableMargin);
  const wallet = Number(account?.walletBalance);
  return marginMode === 'isolated' &&
    account?.walletBalance !== undefined &&
    Number.isFinite(wallet)
    ? Math.min(margin, wallet)
    : margin;
}

export function perpExchangeMaxFor(
  info: PerpMaxOpenInfo | undefined,
  side: 'buy' | 'sell',
): number | undefined {
  const v = side === 'buy' ? info?.buy : info?.sell;
  const n = Number(v);
  return v !== undefined && Number.isFinite(n) && n >= 0
    ? n * PERP_MAX_QTY_SAFETY
    : undefined;
}

export function perpLocalMaxOpen(p: {
  available: number;
  price: number;
  leverage: number;
  side: 'buy' | 'sell';
  marketOrder: boolean;
  markPrice?: number;
  lotSize: number;
  qtyDp: number;
}): number {
  const raw = maxPerpQuantity({
    availableMargin: p.available,
    price: p.price,
    leverage: p.leverage,
    marketOrder: p.marketOrder,
    ...(p.markPrice !== undefined && p.markPrice > 0
      ? { side: p.side, markPrice: p.markPrice }
      : {}),
  });
  return p.lotSize > 0 ? floorToStep(raw, p.lotSize, p.qtyDp) : raw;
}

export function perpMaxOpenQty(
  exchangeMax: PerpMaxOpenInfo | undefined,
  local: Parameters<typeof perpLocalMaxOpen>[0],
): number {
  const ex = perpExchangeMaxFor(exchangeMax, local.side);
  if (ex === undefined) return perpLocalMaxOpen(local);
  return local.lotSize > 0 ? floorToStep(ex, local.lotSize, local.qtyDp) : ex;
}
