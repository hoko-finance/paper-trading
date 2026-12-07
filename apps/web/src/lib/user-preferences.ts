import type { UserLang } from '@hoko/schemas';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'react-toastify';
import { t } from '@/i18n';
import { api, queryInit } from '@/lib/api';
import { withStar } from '@/lib/statusbar-watchlist';

const KEY = ['user-preferences'] as const;

export function useUserPreferences() {
  return useQuery({
    queryKey: KEY,
    queryFn: async ({ signal }) => {
      const res = await api.preferences.$get(undefined, queryInit(signal));
      if (!res.ok) throw new Error(t('shell-failed-load-account-settings'));
      return res.json();
    },
    staleTime: Number.POSITIVE_INFINITY,
    retry: 1,
  });
}

export function useSetUserLanguage() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (lang: UserLang) => {
      const res = await api.preferences.language.$put(
        { json: { lang } },
        { init: { signal: AbortSignal.timeout(10_000) } },
      );
      if (!res.ok) throw new Error(t('shell-failed-save-language-setting'));
      return res.json();
    },
    onSuccess: (data) => queryClient.setQueryData(KEY, data),
  });
}

const WATCHLIST_KEY = ['perp-watchlist'] as const;

export function usePerpWatchlist() {
  return useQuery({
    queryKey: WATCHLIST_KEY,
    queryFn: async ({ signal }) => {
      const res = await api.preferences.watchlist.$get(
        undefined,
        queryInit(signal),
      );
      if (!res.ok) throw new Error(t('shell-failed-load-watchlist'));
      return res.json();
    },
    staleTime: Number.POSITIVE_INFINITY,
    retry: 1,
  });
}

export function useTogglePerpWatch() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (v: { symbol: string; starred: boolean }) => {
      const res = await api.preferences.watchlist.$put(
        { json: { symbol: v.symbol, starred: v.starred } },
        { init: { signal: AbortSignal.timeout(10_000) } },
      );
      if (!res.ok) {
        const body = (await res.json()) as { error?: string };
        throw new Error(
          body.error === 'watchlist_full'
            ? t('shell-watchlist-full-remove-few-before-adding')
            : t('shell-failed-save-watchlist'),
        );
      }
      return res.json();
    },
    onMutate: async (v) => {
      await queryClient.cancelQueries({ queryKey: WATCHLIST_KEY });
      const prev = queryClient.getQueryData<{ symbols: string[] }>(
        WATCHLIST_KEY,
      );
      queryClient.setQueryData(WATCHLIST_KEY, {
        symbols: withStar(prev?.symbols ?? [], v.symbol, v.starred),
      });
      return { prev };
    },
    onError: (e: Error, _v, ctx) => {
      if (ctx?.prev) queryClient.setQueryData(WATCHLIST_KEY, ctx.prev);
      toast.error(e.message);
    },
    onSuccess: (data) => queryClient.setQueryData(WATCHLIST_KEY, data),
  });
}

class WatchlistChangedError extends Error {
  constructor(readonly symbols: string[]) {
    super(t('shell-watchlist-changed-elsewhere-drag-again'));
  }
}

export function useReorderPerpWatchlist() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (symbols: string[]) => {
      const res = await api.preferences.watchlist.order.$put(
        { json: { symbols } },
        { init: { signal: AbortSignal.timeout(10_000) } },
      );
      if (res.status === 409) {
        const body = await res.json();
        throw new WatchlistChangedError(body.symbols);
      }
      if (!res.ok) throw new Error(t('shell-failed-save-watchlist'));
      return res.json();
    },
    onMutate: async (symbols) => {
      await queryClient.cancelQueries({ queryKey: WATCHLIST_KEY });
      const prev = queryClient.getQueryData<{ symbols: string[] }>(
        WATCHLIST_KEY,
      );
      queryClient.setQueryData(WATCHLIST_KEY, { symbols });
      return { prev };
    },
    onError: (e: Error, _v, ctx) => {
      if (e instanceof WatchlistChangedError) {
        queryClient.setQueryData(WATCHLIST_KEY, { symbols: e.symbols });
      } else if (ctx?.prev) {
        queryClient.setQueryData(WATCHLIST_KEY, ctx.prev);
      }
      toast.error(e.message);
    },
    onSuccess: (data) => queryClient.setQueryData(WATCHLIST_KEY, data),
  });
}
