import type { Ticker } from '@hoko/schemas';
import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { useMarketChannels } from '@/hooks/use-market-ws';
import { useStaleTick } from '@/hooks/use-stale-tick';
import { api, queryInit } from '@/lib/api';
import { restInterval } from '@/lib/market-live';
import {
  FRESH_MS,
  isFresh,
  type LiveEntry,
  liveKey,
  useMarketStore,
} from '@/stores/market';

function tickerIsLive(
  entry: LiveEntry<Ticker> | undefined,
): entry is LiveEntry<Ticker> {
  return entry !== undefined && isFresh(entry, FRESH_MS.ticker);
}

export function useTickers(exchange: 'okx', symbols: readonly string[]) {
  const joined = symbols.join(',');
  const channels = useMemo(
    () => joined.split(',').map((s) => `md:ticker:${exchange}:live:${s}`),
    [exchange, joined],
  );
  useMarketChannels(channels);

  const query = useQuery({
    queryKey: ['tickers', exchange, joined],
    queryFn: async ({ signal }) => {
      const res = await api.markets.tickers.$get(
        { query: { exchange, symbols: joined } },
        queryInit(signal),
      );
      if (!res.ok) throw new Error((await res.json()).error);
      return res.json();
    },
    refetchInterval: restInterval(channels, FRESH_MS.ticker, 10_000),
    refetchIntervalInBackground: true,
    retry: false,
  });

  const live = useMarketStore((s) => s.tickers);
  const data = useMemo(():
    | { symbol: string; ticker?: Ticker; error?: string }[]
    | undefined => {
    const base:
      | { symbol: string; ticker?: Ticker; error?: string }[]
      | undefined =
      query.data ?? joined.split(',').map((symbol) => ({ symbol }));
    const merged = base.map((item) => {
      const entry = live[liveKey(exchange, 'live', item.symbol)];
      return tickerIsLive(entry)
        ? { symbol: item.symbol, ticker: entry.data }
        : item;
    });
    return query.data === undefined && merged.every((i) => !i.ticker)
      ? undefined
      : merged;
  }, [query.data, live, exchange, joined]);

  useStaleTick(query.isError, FRESH_MS.ticker);
  const wsSupplying = symbols.some((symbol) =>
    tickerIsLive(live[liveKey(exchange, 'live', symbol)]),
  );
  const isError = query.isError && !wsSupplying;
  return {
    data,
    isPending: query.isPending,
    isError,
    refetch: query.refetch,
  };
}

const OPPORTUNITY_KINDS = ['option_steady', 'funding_turned_negative'] as const;

export function useOpportunities() {
  return useQuery({
    queryKey: ['opportunities'],
    queryFn: async ({ signal }) => {
      const res = await api.markets.opportunities.$get(
        { query: { kinds: OPPORTUNITY_KINDS.join(',') } },
        queryInit(signal),
      );
      if (!res.ok) throw new Error('opportunities unavailable');
      return res.json();
    },
    refetchInterval: 60_000,
    retry: false,
  });
}
