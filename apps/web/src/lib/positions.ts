import type {
  PortfolioPositionRow,
  PositionCloseRow,
  PositionHistoryRow,
  PositionHistoryStats,
} from '@hoko/schemas';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { joinSep, t } from '@/i18n';
import { api, queryInit } from '@/lib/api';
import { type HistoryRange, rangeKey, rangeQuery } from '@/lib/history-range';
import { usePageSize } from '@/stores/ui';

const SUMMARY_QUERY = {
  staleTime: 10_000,
  refetchInterval: 20_000,
  retry: false,
} as const;

const HISTORY_QUERY = {
  staleTime: 30_000,
  retry: false,
} as const;

export function usePositionsSummary() {
  return useQuery({
    queryKey: ['positions-summary'],
    queryFn: async ({ signal }) => {
      const res = await api.positions.summary.$get(
        undefined,
        queryInit(signal),
      );
      if (!res.ok) throw new Error(t('exchange-failed-load-positions'));
      return res.json();
    },
    ...SUMMARY_QUERY,
  });
}

export interface PositionHistoryFilter {
  marketType?: 'perp' | 'option' | 'spot';
  symbol?: string;
  range?: HistoryRange;
}

export function usePositionHistory(filter: PositionHistoryFilter = {}) {
  const limit = usePageSize();
  const rk = filter.range ? rangeKey(filter.range) : undefined;
  return useInfiniteQuery({
    queryKey: [
      'positions-history',
      filter.marketType ?? '',
      filter.symbol ?? '',
      limit,
      ...(rk ? [rk] : []),
    ],
    queryFn: async ({ signal, pageParam }) => {
      const res = await api.positions.history.$get(
        {
          query: {
            ...(pageParam ? { cursor: pageParam } : {}),
            ...(filter.marketType ? { marketType: filter.marketType } : {}),
            ...(filter.symbol ? { symbol: filter.symbol } : {}),
            ...(filter.range ? rangeQuery(filter.range) : {}),
            limit: String(limit),
          },
        },
        queryInit(signal),
      );
      if (!res.ok) throw new Error(t('positions-failed-load-closed-trades'));
      return res.json();
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor,
    ...HISTORY_QUERY,
  });
}

export type PositionsState =
  | 'loading'
  | 'failed'
  | 'syncing'
  | 'unbound'
  | 'empty'
  | 'ready';

export function positionsState(args: {
  isPending: boolean;
  isError: boolean;
  data:
    | {
        positions: unknown[];
        accounts: { syncedAt?: number }[];
        error?: string;
      }
    | undefined;
}): PositionsState {
  if (args.isPending) return 'loading';
  if (args.isError || !args.data) return 'failed';
  if (args.data.error === 'no_exchange_account') return 'unbound';
  if (args.data.positions.length > 0) return 'ready';
  if (args.data.accounts.some((a) => a.syncedAt === undefined)) {
    return 'syncing';
  }
  return 'empty';
}

export {
  type PositionSort,
  sortByLiquidationRisk,
  sortByPnlImpact,
  sortPositions,
} from './position-sort';

export function excludedNote(
  totals:
    | { uncountedPositions: number; simulatedPositions: number }
    | undefined,
): string | undefined {
  if (!totals) return undefined;
  const parts = [
    totals.uncountedPositions > 0
      ? t('positions-uncountedpositions-not-converted-usd', {
          uncountedPositions: totals.uncountedPositions,
        })
      : null,
    totals.simulatedPositions > 0
      ? t('positions-simulatedpositions-demo', {
          simulatedPositions: totals.simulatedPositions,
        })
      : null,
  ].filter((v): v is string => v !== null);
  return parts.length
    ? t('positions-v0-not-included', { v0: parts.join(joinSep()) })
    : undefined;
}

export function unattributedNote(
  stats: PositionHistoryStats | undefined,
): string | null {
  if (!stats || stats.unattributed === 0) return null;
  return t('positions-unattributed-more-positions-not-in-win-rate', {
    unattributed: stats.unattributed,
  });
}

export { grossLeverage, type LeverageBasis } from './portfolio-leverage';

export type {
  PortfolioPositionRow,
  PositionCloseRow,
  PositionHistoryRow,
  PositionHistoryStats,
};
