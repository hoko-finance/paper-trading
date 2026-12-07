import { channelFresh } from '@/stores/market';

export const REST_FALLBACK_MS = 30_000;

export const HIDDEN_MS = 30_000;

function hidden(): boolean {
  return (
    typeof document !== 'undefined' && document.visibilityState === 'hidden'
  );
}

export type MarketEnv = 'live' | 'demo';

export function marketEnvOf(
  simulated: boolean | undefined,
): MarketEnv | undefined {
  if (simulated === undefined) return undefined;
  return simulated ? 'demo' : 'live';
}

export function optionChannel(
  exchange: string,
  env: MarketEnv | undefined,
  underlying: string,
  expiryTs: number | undefined,
): string | undefined {
  if (env === undefined || expiryTs === undefined) return undefined;
  return `md:option:${exchange}:${env}:${underlying}:${expiryTs}`;
}

export function bookChannel(
  exchange: string,
  env: MarketEnv | undefined,
  symbol: string | undefined,
): string | undefined {
  if (env === undefined || symbol === undefined) return undefined;
  return `md:book:${exchange}:${env}:${symbol}`;
}

export const WS_TICKER_EXCHANGES: ReadonlySet<string> = new Set([
  'okx',
  'bitget',
]);

export { candleChannel, WS_CANDLE_EXCHANGES } from './candle-channel';

export function tickerChannel(
  exchange: string,
  env: MarketEnv | undefined,
  symbol: string | undefined,
): string | undefined {
  if (env === undefined || symbol === undefined) return undefined;
  return `md:ticker:${exchange}:${env}:${symbol}`;
}

const gearLatch = new Map<string, { value: number; at: number }>();
const GEAR_LATCH_MAX = 200;

export function restInterval(
  channels: readonly (string | undefined)[],
  maxAgeMs: number,
  fastMs: number,
): () => number {
  const key = `${channels.join(',')}|${maxAgeMs}|${fastMs}`;
  return () => {
    const want = hidden()
      ? Math.max(fastMs, HIDDEN_MS)
      : channels.length > 0 && channels.every((c) => channelFresh(c, maxAgeMs))
        ? REST_FALLBACK_MS
        : fastMs;
    const now = Date.now();
    const prev = gearLatch.get(key);
    if (prev !== undefined && prev.value !== want) {
      if (now - prev.at < Math.min(prev.value, fastMs)) return prev.value;
    }
    if (prev?.value !== want) {
      if (gearLatch.size >= GEAR_LATCH_MAX) gearLatch.clear();
      gearLatch.set(key, { value: want, at: now });
    }
    return want;
  };
}

export function livePollInterval(fastMs: number): () => number {
  return () => (hidden() ? Math.max(fastMs, HIDDEN_MS) : fastMs);
}

export function shouldBlankLiveTable(s: {
  failed: boolean;
  liveFromWs: boolean;
  hasSnapshot: boolean;
}): boolean {
  if (!s.failed) return false;
  return !s.liveFromWs || !s.hasSnapshot;
}

export function optionQuotesLive(freshCount: number, total: number): boolean {
  if (total === 0) return false;
  return freshCount * 2 > total;
}
