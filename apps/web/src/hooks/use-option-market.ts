import type { ExchangeId, OptionUnderlying } from '@hoko/schemas';
import { useQuery } from '@tanstack/react-query';
import { useMarketChannel } from '@/hooks/use-market-ws';
import { api, queryInit } from '@/lib/api';
import { useExchangeSimulated } from '@/lib/exchange-accounts';
import {
  bookChannel,
  marketEnvOf,
  optionChannel,
  restInterval,
} from '@/lib/market-live';
import { lotsAreWholeContracts } from '@/lib/option-close-qty';
import { FRESH_MS, isFresh, liveKey, useMarketStore } from '@/stores/market';

export function useOptionInstrument(exchange: ExchangeId, symbol: string) {
  const simulated = useExchangeSimulated(exchange);
  return useQuery({
    queryKey: ['opt-instrument', exchange, symbol, simulated],
    queryFn: async ({ signal }) => {
      const res = await api.options.instrument.$get(
        {
          query: { exchange, symbol, simulated: simulated ? 'true' : 'false' },
        },
        queryInit(signal),
      );
      if (!res.ok) throw new Error((await res.json()).error);
      return res.json();
    },
    enabled: simulated !== undefined,
    staleTime: 5 * 60_000,
    retry: false,
  });
}

export function useOptionWholeContracts(
  exchange: ExchangeId,
  symbol: string,
): boolean | undefined {
  const inst = useOptionInstrument(exchange, symbol).data;
  return inst === undefined
    ? undefined
    : lotsAreWholeContracts(
        Number(inst.lotSize),
        Number(inst.contractMultiplier),
      );
}

export function useOptionQuote(
  exchange: ExchangeId,
  symbol: string,
  opt:
    | { underlying: OptionUnderlying; settle: 'coin' | 'usd'; expiryTs: number }
    | undefined,
) {
  const simulated = useExchangeSimulated(exchange);
  const env = marketEnvOf(simulated);
  const wsChannel = opt
    ? optionChannel(exchange, env, opt.underlying, opt.expiryTs)
    : undefined;
  useMarketChannel(wsChannel);
  const query = useQuery({
    queryKey: [
      'opt-chain',
      exchange,
      opt?.underlying,
      opt?.expiryTs,
      opt?.settle,
      simulated,
    ],
    queryFn: async ({ signal }) => {
      if (!opt) throw new Error('unreachable');
      const res = await api.options.chain.$get(
        {
          query: {
            exchange,
            underlying: opt.underlying,
            expiryTs: String(opt.expiryTs),
            settle: opt.settle,
            simulated: simulated ? 'true' : 'false',
          },
        },
        queryInit(signal, 15_000),
      );
      if (!res.ok) throw new Error((await res.json()).error);
      return res.json();
    },
    enabled: opt !== undefined && simulated !== undefined,
    refetchInterval: restInterval([wsChannel], FRESH_MS.option, 5_000),
    retry: false,
    select: (chain) => chain.quotes.find((q) => q.ref.symbol === symbol),
  });
  const live = useMarketStore(
    (s) => s.optionQuotes[liveKey(exchange, env, symbol)],
  );
  const data =
    live !== undefined && isFresh(live, FRESH_MS.option)
      ? live.data
      : query.data;
  return { ...query, data };
}

export function useOptionBook(exchange: ExchangeId, symbol: string) {
  const simulated = useExchangeSimulated(exchange);
  const env = marketEnvOf(simulated);
  const wsChannel = bookChannel(exchange, env, symbol);
  useMarketChannel(wsChannel);
  const query = useQuery({
    queryKey: ['opt-book', exchange, symbol, simulated],
    queryFn: async ({ signal }) => {
      const res = await api.options.book.$get(
        {
          query: { exchange, symbol, simulated: simulated ? 'true' : 'false' },
        },
        queryInit(signal),
      );
      if (!res.ok) throw new Error((await res.json()).error);
      return res.json();
    },
    enabled: simulated !== undefined,
    refetchInterval: restInterval([wsChannel], FRESH_MS.book, 3_000),
    retry: false,
  });
  const live = useMarketStore((s) => s.books[liveKey(exchange, env, symbol)]);
  const data =
    live !== undefined && isFresh(live, FRESH_MS.book) ? live.data : query.data;
  return { ...query, data };
}

export interface Option24hStats {
  high: number;
  low: number;
  last: number;
  change: number | undefined;
}

export function useOption24hStats(
  exchange: ExchangeId,
  symbol: string,
  enabled = true,
) {
  const simulated = useExchangeSimulated(exchange);
  return useQuery({
    queryKey: ['opt-24h', exchange, symbol, simulated],
    queryFn: async ({ signal }): Promise<Option24hStats | undefined> => {
      const res = await api.options.candles.$get(
        {
          query: {
            exchange,
            symbol,
            interval: '1H',
            limit: '24',
            simulated: simulated ? 'true' : 'false',
          },
        },
        queryInit(signal),
      );
      if (!res.ok) throw new Error((await res.json()).error);
      const bars = await res.json();
      const first = bars[0];
      const lastBar = bars.at(-1);
      if (!first || !lastBar) return undefined;
      let high = Number.NEGATIVE_INFINITY;
      let low = Number.POSITIVE_INFINITY;
      for (const b of bars) {
        high = Math.max(high, Number(b.high));
        low = Math.min(low, Number(b.low));
      }
      const open = Number(first.open);
      const last = Number(lastBar.close);
      return {
        high,
        low,
        last,
        change: open > 0 ? (last - open) / open : undefined,
      };
    },
    enabled: enabled && symbol !== '' && simulated !== undefined,
    refetchInterval: 60_000,
    staleTime: 30_000,
  });
}

export function useLiveOptionMark(
  exchange: ExchangeId,
  symbol: string,
  enabled: boolean,
): number | undefined {
  const meta = useOptionInstrument(exchange, symbol).data;
  const quote = useOptionQuote(
    exchange,
    symbol,
    enabled ? meta?.option : undefined,
  ).data;
  const mark = Number(quote?.markPrice);
  return enabled && mark > 0 ? mark : undefined;
}
