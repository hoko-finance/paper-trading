import { z } from 'zod';
import {
  type CandleInterval,
  candleInterval,
  candleIntervalMs,
} from './market';

export const marketDataProvider = z.enum(['alpaca', 'massive']);
export type MarketDataProvider = z.infer<typeof marketDataProvider>;
export const MARKET_DATA_PROVIDERS = marketDataProvider.options;

const keyField = z
  .string()
  .trim()
  .min(8)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/);

export const marketDataAssetClass = z.enum([
  'stock',
  'etf',
  'forex',
  'futures',
  'index',
]);
export type MarketDataAssetClass = z.infer<typeof marketDataAssetClass>;
export const MARKET_DATA_ASSET_CLASSES = marketDataAssetClass.options;

export const MARKET_DATA_COVERAGE: Readonly<
  Record<MarketDataAssetClass, readonly MarketDataProvider[]>
> = {
  stock: ['alpaca', 'massive'],
  etf: ['alpaca', 'massive'],
  forex: ['massive'],
  futures: ['massive'],
  index: ['massive'],
};

export const marketDataRouting = z
  .partialRecord(marketDataAssetClass, marketDataProvider)
  .refine(
    (r) =>
      Object.entries(r).every(([cls, p]) =>
        MARKET_DATA_COVERAGE[cls as MarketDataAssetClass].includes(
          p as MarketDataProvider,
        ),
      ),
    { message: 'provider_not_covering_class' },
  );
export type MarketDataRouting = z.infer<typeof marketDataRouting>;

export function resolveMarketDataSource(
  cls: MarketDataAssetClass,
  routing: MarketDataRouting,
  configured: ReadonlySet<MarketDataProvider>,
): MarketDataProvider | null {
  const chosen = routing[cls];
  if (chosen && configured.has(chosen)) return chosen;
  return MARKET_DATA_COVERAGE[cls].find((p) => configured.has(p)) ?? null;
}

export const MARKET_DATA_FINEST: Readonly<
  Record<
    MarketDataProvider,
    Partial<Record<MarketDataAssetClass, CandleInterval>>
  >
> = {
  alpaca: { stock: '1m', etf: '1m' },
  massive: {
    stock: '1m',
    etf: '1m',
    forex: '1m',
    futures: '1m',
    index: '1m',
  },
};

export function finestIntervalOf(
  provider: MarketDataProvider,
  cls: MarketDataAssetClass,
): CandleInterval | null {
  return MARKET_DATA_FINEST[provider][cls] ?? null;
}

export function servesInterval(
  provider: MarketDataProvider,
  cls: MarketDataAssetClass,
  interval: CandleInterval,
): boolean {
  const finest = finestIntervalOf(provider, cls);
  return (
    finest !== null && candleIntervalMs[interval] >= candleIntervalMs[finest]
  );
}

export const alpacaCredentials = z.strictObject({
  keyId: keyField,
  secretKey: keyField,
});
export type AlpacaCredentials = z.infer<typeof alpacaCredentials>;

export const massiveCredentials = z.strictObject({ apiKey: keyField });
export type MassiveCredentials = z.infer<typeof massiveCredentials>;

export const putMarketDataCredentials = z.discriminatedUnion('provider', [
  z.strictObject({
    provider: z.literal('alpaca'),
    credentials: alpacaCredentials,
  }),
  z.strictObject({
    provider: z.literal('massive'),
    credentials: massiveCredentials,
  }),
]);
export type PutMarketDataCredentials = z.infer<typeof putMarketDataCredentials>;

export const MARKET_DATA_KEY_HINT_LEN = 4;

export const marketDataCredentialStatus = z.object({
  provider: marketDataProvider,
  configured: z.boolean(),
  keyHint: z.string().nullable(),
  verifiedAt: z.string().nullable(),
});
export type MarketDataCredentialStatus = z.infer<
  typeof marketDataCredentialStatus
>;

export const marketDataCredentialError = z.enum([
  'credentials_invalid',
  'vendor_unreachable',
]);
export type MarketDataCredentialError = z.infer<
  typeof marketDataCredentialError
>;

export const marketDataSettings = z.object({
  providers: z.array(marketDataCredentialStatus),
  routing: marketDataRouting,
});
export type MarketDataSettings = z.infer<typeof marketDataSettings>;

export const marketDataSymbol = z.object({
  ticker: z.string(),
  description: z.string(),
  type: marketDataAssetClass,
  prefix: z.string().optional(),
});
export type MarketDataSymbolRow = z.infer<typeof marketDataSymbol>;

export const marketDataSymbols = z.object({
  source: marketDataProvider,
  finest: candleInterval,
  symbols: z.array(marketDataSymbol),
});

export const marketDataQuote = z.object({
  ticker: z.string(),
  price: z.string(),
  prevClose: z.string().nullable(),
  ts: z.number(),
});

export const marketDataFailure = z.enum([
  'no_source',
  'interval_not_served',
  'credentials_invalid',
  'plan_not_entitled',
  'rate_limited',
  'not_found',
  'vendor_unreachable',
]);
export type MarketDataFailureCode = z.infer<typeof marketDataFailure>;
