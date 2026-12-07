import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo } from 'react';
import { invalidateActivity } from '@/lib/activity';
import { usePerpExchange } from '@/lib/perp-orders';
import { useTradeAccountId } from '@/lib/trade-account';
import { marketWs, useMarketChannels } from './use-market-ws';

export const ACCOUNT_POSITIONS_CHANNEL_PREFIX = 'acct:me:positions:';
export function accountPositionsChannel(accountId: string): string {
  return `${ACCOUNT_POSITIONS_CHANNEL_PREFIX}${accountId}`;
}
export const ACCOUNT_ORDERS_CHANNEL = 'acct:me:orders';
const EMPTY: readonly string[] = [];

export function useAccountPositionsStream(active: boolean): void {
  const queryClient = useQueryClient();
  const accountId = useTradeAccountId(usePerpExchange());
  const positionsChannel = accountId
    ? accountPositionsChannel(accountId)
    : undefined;
  const channels = useMemo(
    () =>
      positionsChannel
        ? [positionsChannel, ACCOUNT_ORDERS_CHANNEL]
        : [ACCOUNT_ORDERS_CHANNEL],
    [positionsChannel],
  );
  useMarketChannels(active ? channels : EMPTY);
  useEffect(() => {
    if (!active) return;
    const offPositions = positionsChannel
      ? marketWs.onPush(positionsChannel, () => {
          void queryClient.invalidateQueries({ queryKey: ['perp-positions'] });
        })
      : () => {};
    const offOrders = marketWs.onPush(ACCOUNT_ORDERS_CHANNEL, () => {
      invalidateActivity(queryClient);
      void queryClient.invalidateQueries({ queryKey: ['perp-account'] });
    });
    return () => {
      offPositions();
      offOrders();
    };
  }, [active, positionsChannel, queryClient]);
}
