import type { CandleInterval } from '@hoko/schemas';

type Env = 'live' | 'demo';

export const WS_CANDLE_EXCHANGES: ReadonlySet<string> = new Set([
  'okx',
  'bitget',
]);

export function candleChannel(
  exchange: string,
  env: Env | undefined,
  symbol: string | undefined,
  interval: CandleInterval,
): string | undefined {
  if (env === undefined || symbol === undefined) return undefined;
  if (!WS_CANDLE_EXCHANGES.has(exchange)) return undefined;
  return `md:candle:${exchange}:${env}:${symbol}:${interval}`;
}
