import { z } from 'zod';
import {
  type CandleInterval,
  candleInterval,
  candleIntervalMs,
} from './market';

export const marketDataProvider = z.enum(['alpaca', 'massive']);
export type MarketDataProvider = z.infer<typeof marketDataProvider>;
export const MARKET_DATA_PROVIDERS = marketDataProvider.options;

export const marketDataSource = z.enum(['alpaca', 'massive', 'yahoo']);
export type MarketDataSource = z.infer<typeof marketDataSource>;
export const MARKET_DATA_SOURCES = marketDataSource.options;

export function isKeyedSource(s: MarketDataSource): s is MarketDataProvider {
  return s !== 'yahoo';
}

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
  Record<MarketDataAssetClass, readonly MarketDataSource[]>
> = {
  stock: ['alpaca', 'massive', 'yahoo'],
  etf: ['alpaca', 'massive', 'yahoo'],
  forex: ['massive', 'yahoo'],
  futures: ['massive', 'yahoo'],
  index: ['massive', 'yahoo'],
};

export const marketDataRouting = z
  .partialRecord(marketDataAssetClass, marketDataSource)
  .refine(
    (r) =>
      Object.entries(r).every(([cls, p]) =>
        MARKET_DATA_COVERAGE[cls as MarketDataAssetClass].includes(
          p as MarketDataSource,
        ),
      ),
    { message: 'provider_not_covering_class' },
  );
export type MarketDataRouting = z.infer<typeof marketDataRouting>;

const entitlementFlags = Object.fromEntries(
  MARKET_DATA_ASSET_CLASSES.map((c) => [c, z.boolean().optional()]),
) as Record<MarketDataAssetClass, z.ZodOptional<z.ZodBoolean>>;

export const marketDataEntitlements = z.object({
  ...entitlementFlags,
  tickers: z.record(z.string(), z.boolean()).optional(),
});
export type MarketDataEntitlements = z.infer<typeof marketDataEntitlements>;

export const PER_TICKER_CLASSES: readonly MarketDataAssetClass[] = ['index'];

export function entitlementKey(
  cls: MarketDataAssetClass,
  ticker: string,
): string {
  return `${cls}:${ticker}`;
}

export function tickerEntitled(
  ent: MarketDataEntitlements | undefined,
  cls: MarketDataAssetClass,
  ticker: string,
): boolean | undefined {
  if (!PER_TICKER_CLASSES.includes(cls)) return ent?.[cls];
  return ent?.tickers?.[entitlementKey(cls, ticker)];
}

export function partlyEntitled(
  ent: MarketDataEntitlements | undefined,
  cls: MarketDataAssetClass,
): boolean {
  if (!PER_TICKER_CLASSES.includes(cls) || ent?.[cls] === false) return false;
  return Object.entries(ent?.tickers ?? {}).some(
    ([k, v]) => k.startsWith(`${cls}:`) && v === false,
  );
}

export function resolveMarketDataSource(
  cls: MarketDataAssetClass,
  routing: MarketDataRouting,
  configured: ReadonlySet<MarketDataSource>,
  entitlements: Partial<
    Record<MarketDataProvider, MarketDataEntitlements>
  > = {},
): MarketDataSource | null {
  const usable = (p: MarketDataSource) =>
    configured.has(p) &&
    (!isKeyedSource(p) || entitlements[p]?.[cls] !== false);
  const chosen = routing[cls];
  if (chosen && usable(chosen)) return chosen;
  return MARKET_DATA_COVERAGE[cls].find(usable) ?? null;
}

export function configuredSources(
  settings: Pick<MarketDataSettings, 'providers' | 'yahoo'>,
): Set<MarketDataSource> {
  const out = new Set<MarketDataSource>(
    settings.providers.filter((p) => p.configured).map((p) => p.provider),
  );
  if (settings.yahoo?.enabled) out.add('yahoo');
  return out;
}

export function marketDataClassBlock(
  cls: MarketDataAssetClass,
  settings: Pick<MarketDataSettings, 'providers' | 'routing' | 'yahoo'>,
): 'no_key' | 'plan' | null {
  const configured = configuredSources(settings);
  const entitlements = Object.fromEntries(
    settings.providers.map((p) => [p.provider, p.entitlements]),
  );
  if (resolveMarketDataSource(cls, settings.routing, configured, entitlements))
    return null;
  return MARKET_DATA_COVERAGE[cls].some((p) => configured.has(p))
    ? 'plan'
    : 'no_key';
}

export const MARKET_DATA_FINEST: Readonly<
  Record<
    MarketDataSource,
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
  yahoo: {
    stock: '1m',
    etf: '1m',
    forex: '1m',
    futures: '1m',
    index: '1m',
  },
};

export function finestIntervalOf(
  provider: MarketDataSource,
  cls: MarketDataAssetClass,
): CandleInterval | null {
  return MARKET_DATA_FINEST[provider][cls] ?? null;
}

export function servesInterval(
  provider: MarketDataSource,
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
  entitlements: marketDataEntitlements,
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

export const marketDataYahooSettings = z.object({ enabled: z.boolean() });
export type MarketDataYahooSettings = z.infer<typeof marketDataYahooSettings>;

export const putMarketDataYahoo = z.strictObject({ enabled: z.boolean() });

export const marketDataSettings = z.object({
  providers: z.array(marketDataCredentialStatus),
  routing: marketDataRouting,
  yahoo: marketDataYahooSettings,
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
  source: marketDataSource,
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
