import type { Ticker } from '@hoko/schemas';
import { useMarketChannel } from '@/hooks/use-market-ws';
import { useStaleTick } from '@/hooks/use-stale-tick';
import {
  marketEnvOf,
  tickerChannel,
  WS_TICKER_EXCHANGES,
} from '@/lib/market-live';
import { LIVE_MARK_MAX_AGE_MS } from '@/lib/perp-live-pnl';
import { type LiveEntry, liveKey, useMarketStore } from '@/stores/market';

export function usePositionTicker(
  exchange: string,
  symbol: string,
  simulated: boolean | undefined,
): LiveEntry<Ticker> | undefined {
  const env = marketEnvOf(simulated);
  const channel = WS_TICKER_EXCHANGES.has(exchange)
    ? tickerChannel(exchange, env, symbol)
    : undefined;
  useMarketChannel(channel);
  const ticker = useMarketStore((s) =>
    channel ? s.tickers[liveKey(exchange, env, symbol)] : undefined,
  );
  useStaleTick(ticker !== undefined, LIVE_MARK_MAX_AGE_MS);
  return ticker;
}
