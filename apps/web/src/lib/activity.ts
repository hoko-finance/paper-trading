import type {
  ActivityFill,
  ActivityOrder,
  FillAttribution,
  MarketType,
} from '@hoko/schemas';
import {
  type QueryClient,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { t } from '@/i18n';
import { api, queryInit } from '@/lib/api';
import { type HistoryRange, rangeKey, rangeQuery } from '@/lib/history-range';
import { usePageSize } from '@/stores/ui';

const LIVE_QUERY = {
  staleTime: 5_000,
  refetchInterval: 10_000,
  retry: false,
} as const;

const HISTORY_QUERY = {
  staleTime: 30_000,
  retry: false,
} as const;

function keyOf(
  name: string,
  marketType?: MarketType,
  ...extra: (string | number | undefined)[]
) {
  return [
    'activity',
    name,
    marketType ?? 'all',
    ...extra.filter((v) => v !== undefined),
  ];
}

export function useActivityOpenOrders(marketType?: MarketType) {
  const q = useInfiniteQuery({
    queryKey: keyOf('open-orders', marketType),
    queryFn: async ({ signal, pageParam }) => {
      const res = await api.positions.orders.$get(
        {
          query: {
            ...(pageParam ? { cursor: pageParam } : {}),
            ...(marketType ? { marketType } : {}),
          },
        },
        queryInit(signal),
      );
      if (!res.ok) throw new Error(t('order-failed-load-orders'));
      return res.json();
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor,
    ...LIVE_QUERY,
  });
  useRefetchPositionsWhenOrdersLeave(q.data?.pages);
  return q;
}

const POSITIONS_KEY_OF: Record<MarketType, string | undefined> = {
  perp: 'perp-positions',
  option: 'option-positions',
  spot: undefined,
};

export function useRefetchPositionsWhenOrdersLeave(
  pages:
    | readonly {
        orders: readonly Pick<ActivityOrder, 'clientOrderId' | 'ref'>[];
      }[]
    | undefined,
): void {
  const queryClient = useQueryClient();
  const seen = useRef<Map<string, MarketType> | undefined>(undefined);
  useEffect(() => {
    if (!pages) {
      seen.current = undefined;
      return;
    }
    const now = new Map<string, MarketType>();
    for (const page of pages) {
      for (const o of page.orders) now.set(o.clientOrderId, o.ref.marketType);
    }
    const prev = seen.current;
    seen.current = now;
    if (!prev) return;
    const markets = new Set<string>();
    for (const [id, market] of prev) {
      if (now.has(id)) continue;
      const key = POSITIONS_KEY_OF[market];
      if (key) markets.add(key);
    }
    for (const key of markets) {
      void queryClient.invalidateQueries({ queryKey: [key] });
    }
  }, [pages, queryClient]);
}

export function useActivityOrderHistory(
  marketType?: MarketType,
  opts?: {
    includeConditionals?: boolean;
    range?: HistoryRange;
  },
) {
  const limit = usePageSize();
  const withCond = opts?.includeConditionals === true;
  const range = opts?.range ?? {};
  return useInfiniteQuery({
    queryKey: keyOf(
      'order-history',
      marketType,
      limit,
      withCond ? 'c' : undefined,
      rangeKey(range),
    ),
    queryFn: async ({ signal, pageParam }) => {
      const res = await api.positions.orders.history.$get(
        {
          query: {
            ...(pageParam ? { cursor: pageParam } : {}),
            ...(marketType ? { marketType } : {}),
            ...(limit ? { limit: String(limit) } : {}),
            ...(withCond ? { includeConditionals: 'true' } : {}),
            ...rangeQuery(range),
          },
        },
        queryInit(signal),
      );
      if (!res.ok) throw new Error(t('order-failed-load-order-history'));
      return res.json();
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor,
    ...HISTORY_QUERY,
  });
}

export function useActivityFills(
  marketType?: MarketType,
  attribution: FillAttribution = 'hoko',
  range: HistoryRange = {},
) {
  const limit = usePageSize();
  return useInfiniteQuery({
    queryKey: keyOf('fills', marketType, attribution, limit, rangeKey(range)),
    queryFn: async ({ signal, pageParam }) => {
      const res = await api.positions.fills.$get(
        {
          query: {
            ...(pageParam ? { cursor: pageParam } : {}),
            ...(marketType ? { marketType } : {}),
            attribution,
            ...(limit ? { limit: String(limit) } : {}),
            ...rangeQuery(range),
          },
        },
        queryInit(signal),
      );
      if (!res.ok) throw new Error(t('order-failed-load-trade-history'));
      return res.json();
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor,
    ...HISTORY_QUERY,
  });
}

export function useActivityTriggerOrders(
  marketType?: MarketType,
  opts?: { includeTerminated?: boolean },
) {
  const withTerminated = opts?.includeTerminated === true;
  return useQuery({
    queryKey: keyOf(
      'trigger-orders',
      marketType,
      withTerminated ? 'terminated' : undefined,
    ),
    queryFn: async ({ signal }) => {
      const res = await api.positions['trigger-orders'].$get(
        {
          query: {
            ...(marketType ? { marketType } : {}),
            ...(withTerminated ? { includeTerminated: 'true' } : {}),
          },
        },
        queryInit(signal),
      );
      if (!res.ok) throw new Error(t('order-failed-load-conditional-orders'));
      return res.json();
    },
    ...LIVE_QUERY,
  });
}

export function useOptionTriggerOrders() {
  return useActivityTriggerOrders('option', { includeTerminated: true });
}

export function invalidateActivity(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: ['activity'] });
}

export type { ActivityFill, ActivityOrder, FillAttribution };
