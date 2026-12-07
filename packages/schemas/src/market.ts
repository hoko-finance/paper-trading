import { z } from 'zod';
import { decimal, timestampMs } from './common';
import {
  type ExchangeId,
  exchangeId,
  instrumentRef,
  optionSettle,
  optionUnderlying,
} from './exchange';

export const ticker = z.object({
  ref: instrumentRef,
  last: decimal,
  bid: decimal,
  ask: decimal,
  markPrice: decimal.optional(),
  lastTradePrice: decimal.optional(),
  indexPrice: decimal.optional(),
  indexTs: timestampMs.optional(),
  open24h: decimal.optional(),
  high24h: decimal.optional(),
  low24h: decimal.optional(),
  volume24h: decimal,
  turnover24h: decimal.optional(),
  openInterest: decimal.optional(),
  change24hPct: decimal,
  ts: timestampMs,
});
export type Ticker = z.infer<typeof ticker>;

const priceLevel = z.tuple([decimal, decimal]);

export const orderBook = z.object({
  ref: instrumentRef,
  bids: z.array(priceLevel),
  asks: z.array(priceLevel),
  ts: timestampMs,
});
export type OrderBook = z.infer<typeof orderBook>;

export const fundingRate = z.object({
  ref: instrumentRef,
  rate: decimal,
  nextFundingTs: timestampMs,
  intervalHours: z.number(),
  lastSettledRate: decimal.optional(),
});
export type FundingRate = z.infer<typeof fundingRate>;

export const candleInterval = z.enum(['1m', '5m', '15m', '1H', '4H', '1D']);
export type CandleInterval = z.infer<typeof candleInterval>;

export const candleIntervalMs: Record<CandleInterval, number> = {
  '1m': 60_000,
  '5m': 5 * 60_000,
  '15m': 15 * 60_000,
  '1H': 60 * 60_000,
  '4H': 4 * 60 * 60_000,
  '1D': 24 * 60 * 60_000,
};

export function isCandleInterval(x: string): x is CandleInterval {
  return (candleInterval.options as readonly string[]).includes(x);
}

export const chartInterval = z.enum([
  '1m',
  '3m',
  '5m',
  '10m',
  '15m',
  '30m',
  '1H',
  '2H',
  '3H',
  '4H',
  '6H',
  '12H',
  '1D',
  '2D',
  '3D',
  '1W',
  '1M',
  '3M',
]);
export type ChartInterval = z.infer<typeof chartInterval>;
export function isChartInterval(x: string): x is ChartInterval {
  return (chartInterval.options as readonly string[]).includes(x);
}

const MIN_MS = 60_000;
const DAY_MS = 24 * 60 * MIN_MS;
export const chartIntervalMs: Record<ChartInterval, number> = {
  '1m': MIN_MS,
  '3m': 3 * MIN_MS,
  '5m': 5 * MIN_MS,
  '10m': 10 * MIN_MS,
  '15m': 15 * MIN_MS,
  '30m': 30 * MIN_MS,
  '1H': 60 * MIN_MS,
  '2H': 120 * MIN_MS,
  '3H': 180 * MIN_MS,
  '4H': 240 * MIN_MS,
  '6H': 360 * MIN_MS,
  '12H': 720 * MIN_MS,
  '1D': DAY_MS,
  '2D': 2 * DAY_MS,
  '3D': 3 * DAY_MS,
  '1W': 7 * DAY_MS,
  '1M': 31 * DAY_MS,
  '3M': 92 * DAY_MS,
};

export const candle = z.object({
  ts: timestampMs,
  open: decimal,
  high: decimal,
  low: decimal,
  close: decimal,
  volume: decimal,
});
export type Candle = z.infer<typeof candle>;

export const rthDailyCandles = z.object({
  bars: z.array(candle),
  backfilling: z.boolean(),
  genesis: z.boolean(),
});
export type RthDailyCandles = z.infer<typeof rthDailyCandles>;

export const candlePriceType = z.enum(['last', 'mark', 'index']);
export type CandlePriceType = z.infer<typeof candlePriceType>;
export type ReferenceCandleType = Exclude<CandlePriceType, 'last'>;

export const REFERENCE_CANDLE_EXCHANGES = [
  'okx',
  'bitget',
] as const satisfies readonly ExchangeId[];
export function supportsCandlePriceType(
  exchange: ExchangeId,
  type: CandlePriceType,
): boolean {
  return (
    type === 'last' ||
    (REFERENCE_CANDLE_EXCHANGES as readonly ExchangeId[]).includes(exchange)
  );
}

export const optionCandlePriceType = z.enum(['last', 'mark']);
export type OptionCandlePriceType = z.infer<typeof optionCandlePriceType>;

export const OPTION_MARK_CANDLE_EXCHANGES = [
  'okx',
] as const satisfies readonly ExchangeId[];
export function supportsOptionCandlePriceType(
  exchange: ExchangeId,
  type: OptionCandlePriceType,
): boolean {
  return (
    type === 'last' ||
    (OPTION_MARK_CANDLE_EXCHANGES as readonly ExchangeId[]).includes(exchange)
  );
}

const OKX_OPTION_LAST = [
  '1m',
  '3m',
  '5m',
  '15m',
  '30m',
  '1H',
  '2H',
  '4H',
  '6H',
  '12H',
  '1D',
  '2D',
  '3D',
  '1W',
  '1M',
  '3M',
] as const satisfies readonly ChartInterval[];
export const OPTION_CANDLE_INTERVALS: Partial<
  Record<
    ExchangeId,
    Partial<Record<OptionCandlePriceType, readonly ChartInterval[]>>
  >
> = {
  okx: {
    last: OKX_OPTION_LAST,
    mark: OKX_OPTION_LAST.filter((i) => i !== '2D' && i !== '3D' && i !== '3M'),
  },
  deribit: {
    last: [
      '1m',
      '3m',
      '5m',
      '10m',
      '15m',
      '30m',
      '1H',
      '2H',
      '3H',
      '4H',
      '6H',
      '12H',
      '1D',
    ],
  },
};

export function optionCandleIntervals(
  exchange: ExchangeId,
  type: OptionCandlePriceType,
): readonly ChartInterval[] {
  return OPTION_CANDLE_INTERVALS[exchange]?.[type] ?? candleInterval.options;
}

const quoteLevel = z.object({ price: decimal, size: decimal.optional() });

export const optionQuote = z.object({
  ref: instrumentRef,
  bid: quoteLevel.optional(),
  ask: quoteLevel.optional(),
  markPrice: decimal,
  markIv: decimal,
  greeks: z
    .object({ delta: decimal, gamma: decimal, vega: decimal, theta: decimal })
    .optional(),
  openInterest: decimal,
  volume24h: decimal,
  underlyingPrice: decimal,
  quoteTs: timestampMs,
  contractMultiplier: decimal.optional(),
  minTradeSize: decimal.optional(),
  lotSize: decimal.optional(),
});
export type OptionQuote = z.infer<typeof optionQuote>;

export const optionChain = z.object({
  exchange: exchangeId,
  underlying: optionUnderlying,
  settle: optionSettle,
  expiryTs: timestampMs,
  quotes: z.array(optionQuote),
});
export type OptionChain = z.infer<typeof optionChain>;
