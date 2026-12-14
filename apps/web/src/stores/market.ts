import type { OptionQuote, OrderBook, Ticker } from '@hoko/schemas';
import { create } from 'zustand';
import type { MarketEnv } from '@/lib/market-live';

export interface LiveEntry<T> {
  data: T;
  at: number;
}

export interface Keyed<T> {
  env: MarketEnv;
  data: T;
}

interface MarketState {
  tickers: Record<string, LiveEntry<Ticker>>;
  optionQuotes: Record<string, LiveEntry<OptionQuote>>;
  books: Record<string, LiveEntry<OrderBook>>;
  channelAt: Record<string, number>;
  wsStatus: 'connecting' | 'connected' | 'disconnected';
  wsDownSince: number;
  wsConnectedAt?: number;
  lastPushAt?: number;
  applyBatch: (batch: {
    tickers: Keyed<Ticker>[];
    optionQuotes: Keyed<OptionQuote>[];
    books: Keyed<OrderBook>[];
    channels: string[];
  }) => void;
  setWsStatus: (s: MarketState['wsStatus']) => void;
  noteFeedResumed: () => void;
}

export const useMarketStore = create<MarketState>((set) => ({
  tickers: {},
  optionQuotes: {},
  books: {},
  channelAt: {},
  wsStatus: 'disconnected',
  wsDownSince: Date.now(),
  applyBatch: ({ tickers, optionQuotes, books, channels }) =>
    set((s) => {
      const at = Date.now();
      const next: Partial<MarketState> = {};
      if (tickers.length > 0) {
        next.tickers = { ...s.tickers };
        for (const { env, data } of tickers) {
          next.tickers[liveKey(data.ref.exchange, env, data.ref.symbol)] = {
            data,
            at,
          };
        }
      }
      if (optionQuotes.length > 0) {
        next.optionQuotes = { ...s.optionQuotes };
        for (const { env, data } of optionQuotes) {
          next.optionQuotes[liveKey(data.ref.exchange, env, data.ref.symbol)] =
            { data, at };
        }
      }
      if (books.length > 0) {
        next.books = { ...s.books };
        for (const { env, data } of books) {
          next.books[liveKey(data.ref.exchange, env, data.ref.symbol)] = {
            data,
            at,
          };
        }
      }
      if (channels.length > 0) {
        next.channelAt = { ...s.channelAt };
        for (const c of channels) next.channelAt[c] = at;
        next.lastPushAt = at;
      }
      return next;
    }),
  noteFeedResumed: () =>
    set((s) =>
      s.wsStatus === 'connected' ? { wsConnectedAt: Date.now() } : {},
    ),
  setWsStatus: (wsStatus) =>
    set((s) => {
      if (s.wsStatus === wsStatus) return {};
      if (wsStatus === 'connected') {
        return { wsStatus, wsConnectedAt: Date.now() };
      }
      return s.wsStatus === 'connected'
        ? { wsStatus, wsDownSince: Date.now() }
        : { wsStatus };
    }),
}));

export function channelFresh(
  channel: string | undefined,
  maxAgeMs: number,
): boolean {
  if (channel === undefined) return false;
  const at = useMarketStore.getState().channelAt[channel];
  return at !== undefined && Date.now() - at < maxAgeMs;
}

export function liveKey(
  exchange: string,
  env: MarketEnv | undefined,
  symbol: string,
): string {
  return `${exchange}:${env ?? '?'}:${symbol}`;
}

export const FRESH_MS = {
  ticker: 10_000,
  option: 15_000,
  book: 6_000,
  candle: 10_000,
};

export function isFresh(
  entry: LiveEntry<unknown> | undefined,
  maxAgeMs: number,
): boolean {
  return entry !== undefined && Date.now() - entry.at < maxAgeMs;
}
