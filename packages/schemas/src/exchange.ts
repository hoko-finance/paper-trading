import { z } from 'zod';
import { decimal, timestampMs } from './common';

export const exchangeId = z.enum([
  'okx',
  'bitget',
  'binance',
  'bybit',
  'deribit',
  'hyperliquid',
]);
export type ExchangeId = z.infer<typeof exchangeId>;

export const tradeAccountId = z.uuid().optional();

export const marketType = z.enum(['spot', 'perp', 'option']);
export type MarketType = z.infer<typeof marketType>;

export const optionUnderlying = z.enum(['BTC', 'ETH', 'SOL', 'XRP', 'HYPE']);
export type OptionUnderlying = z.infer<typeof optionUnderlying>;

export const optionSettle = z.enum(['coin', 'usd']);
export type OptionSettle = z.infer<typeof optionSettle>;

export type OptionExchange = 'okx' | 'deribit';

export const OPTION_SETTLES_BY_EXCHANGE: Record<
  OptionExchange,
  Partial<Record<OptionUnderlying, readonly OptionSettle[]>>
> = {
  okx: { BTC: ['coin', 'usd'], ETH: ['coin', 'usd'] },
  deribit: {
    BTC: ['coin', 'usd'],
    ETH: ['coin', 'usd'],
    SOL: ['usd'],
    XRP: ['usd'],
    HYPE: ['usd'],
  },
};

export function optionUnderlyingsOf(
  exchange: OptionExchange,
): OptionUnderlying[] {
  return Object.keys(
    OPTION_SETTLES_BY_EXCHANGE[exchange],
  ) as OptionUnderlying[];
}

export function optionSettlesOf(
  exchange: ExchangeId,
  underlying: string,
): readonly OptionSettle[] {
  if (exchange !== 'okx' && exchange !== 'deribit') return [];
  const table: Partial<Record<string, readonly OptionSettle[]>> =
    OPTION_SETTLES_BY_EXCHANGE[exchange];
  return table[underlying] ?? [];
}

export function isOptionListed(
  exchange: ExchangeId,
  underlying: string,
  settle?: OptionSettle,
): underlying is OptionUnderlying {
  const settles = optionSettlesOf(exchange, underlying);
  return settle ? settles.includes(settle) : settles.length > 0;
}

export function optionPerpRefSymbol(
  exchange: ExchangeId,
  underlying: string,
): string {
  if (exchange !== 'deribit') return `${underlying}-USDT-PERP`;
  return optionSettlesOf('deribit', underlying).includes('coin')
    ? `${underlying}-USD-PERP`
    : `${underlying}-USDC-PERP`;
}

export const assetClass = z.enum([
  'crypto',
  'equity',
  'commodity',
  'fx',
  'bond',
]);
export type AssetClass = z.infer<typeof assetClass>;

export const instrumentRef = z.object({
  exchange: exchangeId,
  marketType,
  symbol: z.string(),
});
export type InstrumentRef = z.infer<typeof instrumentRef>;

export const instrumentMeta = z.object({
  ref: instrumentRef,
  rawSymbol: z.string(),
  base: z.string(),
  quote: z.string(),
  settle: z.string(),
  status: z.enum(['live', 'suspended', 'delisted']),
  assetClass: assetClass.optional(),

  tickSize: decimal,
  tickSizeSteps: z
    .array(z.object({ abovePrice: decimal, tickSize: decimal }))
    .optional(),
  lotSize: decimal,
  minTradeSize: decimal,
  contractMultiplier: decimal,
  minNotional: decimal.optional(),

  option: z
    .object({
      underlying: optionUnderlying,
      settle: optionSettle,
      strike: decimal,
      expiryTs: timestampMs,
      type: z.enum(['call', 'put']),
    })
    .optional(),
  perp: z
    .object({
      inverse: z.boolean(),
      maxLeverage: z.number(),
      priceBand: z.object({ buy: z.number(), sell: z.number() }).optional(),
    })
    .optional(),
});
export type InstrumentMeta = z.infer<typeof instrumentMeta>;

const OPTION_EXPIRY_MONTHS: Record<string, number> = {
  JAN: 0,
  FEB: 1,
  MAR: 2,
  APR: 3,
  MAY: 4,
  JUN: 5,
  JUL: 6,
  AUG: 7,
  SEP: 8,
  OCT: 9,
  NOV: 10,
  DEC: 11,
};

export function parseOptionExpiryTs(symbol: string): number | undefined {
  const seg = symbol.split('-')[1] ?? '';
  const m = /^(\d{1,2})([A-Z]{3})(\d{2})$/.exec(seg);
  if (!m) return undefined;
  const month = OPTION_EXPIRY_MONTHS[m[2] as string];
  if (month === undefined) return undefined;
  return Date.UTC(2000 + Number(m[3]), month, Number(m[1]), 8);
}
