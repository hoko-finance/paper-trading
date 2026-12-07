import type { PaperAppType } from '@hoko/api';
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { hc } from 'hono/client';
import { useMemo } from 'react';
import { apiFetch, queryInit } from '@/lib/api';
import { resolveTimeZone } from '@/lib/display-time';
import { useDisplayTimeZoneChoice } from '@/stores/display-prefs';

export const paperApi = hc<PaperAppType>('/api', { fetch: apiFetch });

export class PaperAccountLimitError extends Error {
  constructor() {
    super('account_limit');
  }
}

export const PAPER_ENSURE_KEY = ['paper-ensure'] as const;
export const PAPER_STATUS_KEY = ['paper-status'] as const;

export function usePaperEnsure() {
  return useQuery({
    queryKey: PAPER_ENSURE_KEY,
    queryFn: async ({ signal }) => {
      const res = await paperApi.paper.ensure.$post(
        undefined,
        queryInit(signal, 15_000),
      );
      const status: number = res.status;
      if (status === 409) throw new PaperAccountLimitError();
      if (!res.ok) throw new Error(`paper_ensure_${status}`);
      return res.json();
    },
    staleTime: Number.POSITIVE_INFINITY,
    retry: (count, err) =>
      !(err instanceof PaperAccountLimitError) && count < 2,
  });
}

export function usePaperStatus() {
  return useQuery({
    queryKey: PAPER_STATUS_KEY,
    queryFn: async ({ signal }) => {
      const res = await paperApi.paper.status.$get(
        undefined,
        queryInit(signal),
      );
      if (!res.ok) throw new Error(`paper_status_${res.status}`);
      return res.json();
    },
    refetchInterval: 15_000,
  });
}

export type PaperStatus = NonNullable<
  ReturnType<typeof usePaperStatus>['data']
>;

export function usePaperReset() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      const res = await paperApi.paper.reset.$post();
      if (!res.ok) throw new Error(`paper_reset_${res.status}`);
      return res.json();
    },
    onSuccess: (data) => {
      queryClient.setQueryData(PAPER_STATUS_KEY, data.status);
      void queryClient.invalidateQueries({
        predicate: (q) => q.queryKey[0] !== PAPER_ENSURE_KEY[0],
      });
    },
  });
}

export const PAPER_ANALYTICS_KEY = 'paper-analytics';

export function usePaperAnalytics(epoch: number | undefined) {
  const tz = resolveTimeZone(useDisplayTimeZoneChoice());
  return useQuery({
    queryKey: [PAPER_ANALYTICS_KEY, epoch ?? 'current', tz] as const,
    queryFn: async ({ signal }) => {
      const res = await paperApi.paper.analytics.$get(
        {
          query: epoch === undefined ? { tz } : { epoch: String(epoch), tz },
        },
        queryInit(signal),
      );
      if (!res.ok) throw new Error(`paper_analytics_${res.status}`);
      return res.json();
    },
    staleTime: epoch === undefined ? 30_000 : Number.POSITIVE_INFINITY,
    placeholderData: keepPreviousData,
  });
}

export type PaperAnalyticsResponse = NonNullable<
  ReturnType<typeof usePaperAnalytics>['data']
>;

const NO_BOUNDARIES: readonly number[] = [];

export function usePaperResetBoundaries(): readonly number[] {
  const q = usePaperAnalytics(undefined);
  const epochs = q.data?.epochs;
  return useMemo(
    () =>
      epochs
        ? epochs.flatMap((e) => (e.endedAt === null ? [] : [e.endedAt]))
        : NO_BOUNDARIES,
    [epochs],
  );
}

export function useNoResetBoundaries(): readonly number[] {
  return NO_BOUNDARIES;
}
