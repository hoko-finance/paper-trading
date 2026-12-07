import type { ExchangeId } from '@hoko/schemas';
import { PERP_TRADE_EXCHANGES } from '@/lib/perp-orders';

const SYMBOL_RE = /^[A-Z0-9]{1,20}-[A-Z0-9]{1,10}-PERP$/;

export interface PerpUrlTarget {
  exchange?: ExchangeId;
  symbol?: string;
}

export function readPerpUrlTarget(search: string): PerpUrlTarget {
  const params = new URLSearchParams(search);
  const ex = params.get('ex');
  const symbol = params.get('symbol')?.toUpperCase();
  return {
    exchange: PERP_TRADE_EXCHANGES.find((e) => e === ex),
    symbol: symbol && SYMBOL_RE.test(symbol) ? symbol : undefined,
  };
}

export function withoutPerpUrlTarget(search: string): string {
  const params = new URLSearchParams(search);
  params.delete('ex');
  params.delete('symbol');
  const rest = params.toString();
  return rest ? `?${rest}` : '';
}
