import type { PerpTriggerPriceType } from '@hoko/schemas';
import { useQuery } from '@tanstack/react-query';
import { api, queryInit } from '@/lib/api';
import { marketEnvOf } from '@/lib/market-live';

export function perpMarketQuery(
  exchange: string | undefined,
  simulated: boolean | undefined,
  symbol: string,
) {
  return {
    queryKey: ['perps-market', exchange, marketEnvOf(simulated), symbol],
    queryFn: async ({ signal }: { signal: AbortSignal }) => {
      const res = await api.perps.market.$get(
        {
          query: {
            exchange: exchange as 'okx',
            symbol,
            simulated: simulated ? 'true' : 'false',
          },
        },
        queryInit(signal),
      );
      if (!res.ok) throw new Error((await res.json()).error);
      return res.json();
    },
    enabled: exchange !== undefined && simulated !== undefined,
  };
}

export type PerpTrackPrices = Record<PerpTriggerPriceType, number>;

export function usePerpTrackPrices(args: {
  exchange: string | undefined;
  simulated: boolean | undefined;
  symbol: string;
  fallbackMark?: number | undefined;
}): PerpTrackPrices {
  const q = useQuery({
    ...perpMarketQuery(args.exchange, args.simulated, args.symbol),
    refetchInterval: 3_000,
  });
  const tk = q.data?.ticker;
  const n = (v: string | undefined) => (v === undefined ? Number.NaN : +v);
  const mark = n(tk?.markPrice);
  return {
    last: n(tk?.lastTradePrice ?? tk?.last),
    mark: mark > 0 ? mark : (args.fallbackMark ?? Number.NaN),
    index: n(tk?.indexPrice),
  };
}

export function trackRefPrice(
  prices: PerpTrackPrices,
  src: PerpTriggerPriceType,
): number | undefined {
  const v = prices[src];
  return v > 0 ? v : undefined;
}
