import type { ExchangeId, OptionUnderlying } from '@hoko/schemas';
import { useQuery } from '@tanstack/react-query';
import { api, queryInit } from '@/lib/api';
import { useExchangeSimulated } from '@/lib/exchange-accounts';

export function useOptionRefPrices(
  exchange: ExchangeId,
  underlying: OptionUnderlying,
  enabled = true,
  rowSimulated?: boolean,
) {
  const tradeSimulated = useExchangeSimulated(exchange);
  const simulated = rowSimulated ?? tradeSimulated;
  return useQuery({
    queryKey: ['opt-ref-prices', exchange, underlying, simulated],
    queryFn: async ({ signal }) => {
      const res = await api.options['ref-prices'].$get(
        {
          query: {
            exchange,
            underlying,
            simulated: simulated ? 'true' : 'false',
          },
        },
        queryInit(signal),
      );
      if (!res.ok) throw new Error('ref_prices_unavailable');
      const body = await res.json();
      const num = (v: string | undefined) => {
        const n = Number(v);
        return n > 0 ? n : undefined;
      };
      return {
        underlying: num(body.underlying),
        perp: num(body.perp),
        perp_mark: num(body.perp_mark),
      };
    },
    enabled: enabled && simulated !== undefined,
    refetchInterval: 10_000,
    retry: false,
  });
}
