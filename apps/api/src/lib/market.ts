import {
  ExchangeUnavailableError,
  marketEnvTag as envTag,
  getAdapter,
  marketEnvFor,
  type PublicMarketClient,
  publicEnvConfig,
} from '@hoko/exchange-adapters';
import {
  type Candle,
  type CandleInterval,
  type CandlePriceType,
  type ChartInterval,
  chartIntervalMs,
  type ExchangeId,
  type InstrumentRef,
  type OptionCandlePriceType,
  type OptionSettle,
  type OptionUnderlying,
} from '@hoko/schemas';

const clients = new Map<string, PublicMarketClient>();

export function getPublicClient(
  exchange: ExchangeId,
  opts?: { simulated?: boolean },
): PublicMarketClient {
  const env = marketEnvFor(exchange, opts?.simulated);
  const key = `${exchange}${envTag(env)}`;
  let client = clients.get(key);
  if (!client) {
    client = getAdapter(exchange).createPublicClient(
      publicEnvConfig(exchange, env),
    );
    clients.set(key, client);
  }
  return client;
}

export function marketEnvTag(
  exchange: ExchangeId,
  simulated?: boolean,
): string {
  return envTag(marketEnvFor(exchange, simulated));
}

export function optionChainCacheKey(
  exchange: ExchangeId,
  simulated: boolean,
  underlying: OptionUnderlying,
  settle: OptionSettle,
  expiryTs: number,
): string {
  const tag = marketEnvTag(exchange, simulated);
  return `opt:chain:${exchange}${tag}:${underlying}:${settle}:${expiryTs}`;
}

const store = new Map<string, { exp: number; value: unknown }>();
const MAX_ENTRIES = 2_000;

function evictForInsert(now: number): void {
  if (store.size < MAX_ENTRIES) return;
  for (const [k, v] of store) {
    if (v.exp <= now) store.delete(k);
  }
  while (store.size >= MAX_ENTRIES) {
    const oldest = store.keys().next().value;
    if (oldest === undefined) break;
    store.delete(oldest);
  }
}

const inflight = new Map<string, Promise<unknown>>();

export async function cached<T>(
  key: string,
  ttlMs: number,
  fn: () => Promise<T>,
): Promise<T> {
  const hit = store.get(key);
  if (hit && hit.exp > Date.now()) return hit.value as T;
  const pending = inflight.get(key);
  if (pending !== undefined) return (await pending) as T;
  const task = fn()
    .then((value) => {
      const now = Date.now();
      if (store.delete(key) === false) evictForInsert(now);
      store.set(key, { exp: now + ttlMs, value });
      return value;
    })
    .finally(() => {
      inflight.delete(key);
    });
  inflight.set(key, task);
  return await task;
}

export function candlesCacheKey(args: {
  exchange: ExchangeId;
  simulated: boolean;
  symbol: string;
  interval: ChartInterval;
  count: number;
  before: number | undefined;
  priceType: CandlePriceType;
  marketType?: 'perp' | 'option';
}): string {
  const { exchange, simulated, symbol, interval, count, before } = args;
  const ns = args.marketType === 'option' ? 'opt' : 'perp';
  const kind = args.priceType === 'last' ? '' : `:${args.priceType}`;
  return `${ns}:candles${kind}:${exchange}${marketEnvTag(exchange, simulated)}:${symbol}:${interval}:${count}:${before ?? 'head'}`;
}

export function fetchPerpCandles(
  client: PublicMarketClient,
  ref: { exchange: ExchangeId; symbol: string },
  interval: CandleInterval,
  count: number,
  before: number | undefined,
  priceType: CandlePriceType,
): Promise<Candle[]> {
  return fetchCandlesByType(
    client,
    { ...ref, marketType: 'perp' },
    interval,
    count,
    before,
    priceType,
  );
}

export function fetchOptionCandles(
  client: PublicMarketClient,
  ref: { exchange: ExchangeId; symbol: string },
  interval: ChartInterval,
  count: number,
  before: number | undefined,
  priceType: OptionCandlePriceType,
): Promise<Candle[]> {
  return fetchCandlesByType(
    client,
    { ...ref, marketType: 'option' },
    interval,
    count,
    before,
    priceType,
  );
}

function fetchCandlesByType(
  client: PublicMarketClient,
  ref: InstrumentRef,
  interval: ChartInterval,
  count: number,
  before: number | undefined,
  priceType: CandlePriceType,
): Promise<Candle[]> {
  const opts = before === undefined ? undefined : { before };
  if (priceType === 'last') {
    return client.getCandles(ref, interval, count, opts);
  }
  if (!client.getReferenceCandles) {
    return Promise.reject(
      new ExchangeUnavailableError(ref.exchange, 'getReferenceCandles: 未接入'),
    );
  }
  return client.getReferenceCandles(priceType, ref, interval, count, opts);
}

export function candlesCacheTtlMs(
  interval: ChartInterval,
  before: number | undefined,
  now: number,
): number {
  if (before === undefined) return 3_000;
  const step = chartIntervalMs[interval];
  const safeOpen = Math.floor(now / step) * step - step;
  return before <= safeOpen ? 600_000 : 3_000;
}
