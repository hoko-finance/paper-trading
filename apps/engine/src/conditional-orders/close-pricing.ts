import type { PriceLimit } from '@hoko/exchange-adapters';
import { isValidLimitOffset, limitPriceFromOffsetPct } from '@hoko/schemas';
import { decStr } from '../lib/util';
import type { ConditionalRow } from './executor';

const CLOSE_MARKET_SLIPPAGE = 0.1;

export function usableOffsetPct(
  offsetPct: string | undefined,
  row: Pick<ConditionalRow, 'id' | 'kind'>,
): boolean {
  if (offsetPct === undefined) return true;
  if (isValidLimitOffset(offsetPct)) return true;
  console.warn(
    `[executor] limit offset out of range id=${row.id} kind=${row.kind} offsetPct=${offsetPct} → 退化为按基准价挂单（保护照常落地，只是不让价）`,
  );
  return false;
}

export function perpLimitClosePrice(args: {
  base: number;
  execution: {
    limitOffsetPct?: string | undefined;
    limitOffsetAbs?: string | undefined;
  };
  closeSide: 'buy' | 'sell';
  row: Pick<ConditionalRow, 'id' | 'kind'>;
}): number {
  const { base, execution, closeSide, row } = args;
  let price = usableOffsetPct(execution.limitOffsetPct, row)
    ? limitPriceFromOffsetPct({
        triggerPrice: base,
        offsetPct: Number(execution.limitOffsetPct ?? 0),
        closeSide,
      })
    : base;
  const offsetAbs = Number(execution.limitOffsetAbs ?? 0);
  if (offsetAbs > 0) {
    const shifted = price + (closeSide === 'sell' ? -offsetAbs : offsetAbs);
    if (shifted > 0) price = shifted;
    else
      console.warn(
        `[executor] limit offset abs beyond zero id=${row.id} kind=${row.kind} base=${base} offsetAbs=${offsetAbs} → 退化为按基准价挂单（保护照常落地，只是不让价）`,
      );
  }
  return price;
}

export const BOOK_UNAVAILABLE = 'book_unavailable' as const;

export const PERP_BAND_EDGE_MARGIN = 0.001;

export function perpLimitCloseBandPx(args: {
  price: string;
  closeSide: 'buy' | 'sell';
  band: PriceLimit | undefined;
}): { px: string; bandClamped: boolean; priceRounding: 'down' | 'up' } {
  const { price, closeSide, band } = args;
  const minSell = Number(band?.minSell);
  const maxBuy = Number(band?.maxBuy);
  const inner: PriceLimit = {
    ...(minSell > 0
      ? { minSell: decStr(minSell * (1 + PERP_BAND_EDGE_MARGIN)) }
      : {}),
    ...(maxBuy > 0
      ? { maxBuy: decStr(maxBuy * (1 - PERP_BAND_EDGE_MARGIN)) }
      : {}),
  };
  const px = clampToPriceBand(price, closeSide, inner);
  const bandClamped = px !== price;
  const concession = closeSide === 'sell' ? 'down' : 'up';
  const inward = closeSide === 'sell' ? 'up' : 'down';
  return { px, bandClamped, priceRounding: bandClamped ? inward : concession };
}

export function sweepPrice(
  levels: [string, string][],
  baseQty: number,
  side: 'buy' | 'sell',
): string {
  let acc = 0;
  let worst = Number(levels[0]?.[0]);
  for (const [px, size] of levels) {
    const p = Number(px);
    if (!(p > 0)) break;
    worst = p;
    acc += Number(size) || 0;
    if (acc >= baseQty) break;
  }
  const slipped =
    side === 'sell'
      ? worst * (1 - CLOSE_MARKET_SLIPPAGE)
      : worst * (1 + CLOSE_MARKET_SLIPPAGE);
  return decStr(slipped > 0 ? slipped : worst);
}

export function clampToPriceBand(
  px: string,
  side: 'buy' | 'sell',
  band: PriceLimit | undefined,
): string {
  const p = Number(px);
  if (!(p > 0)) return px;
  const edge = Number(
    (side === 'sell' ? band?.minSell : band?.maxBuy) ?? Number.NaN,
  );
  if (!(edge > 0)) return px;
  if (side === 'sell') return p >= edge ? px : decStr(edge);
  return p <= edge ? px : decStr(edge);
}

export function bookTopOutsideBand(
  top: string,
  side: 'buy' | 'sell',
  band: PriceLimit | undefined,
): boolean {
  const t = Number(top);
  const edge = Number(
    (side === 'sell' ? band?.minSell : band?.maxBuy) ?? Number.NaN,
  );
  if (!(t > 0) || !(edge > 0)) return false;
  return side === 'sell' ? t < edge : t > edge;
}
