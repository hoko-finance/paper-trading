import { type UserLang, WATCHLIST_GROUPS_MAX } from '@hoko/schemas';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'react-toastify';
import { t } from '@/i18n';
import { api, queryInit } from '@/lib/api';
import {
  EMPTY_WATCHLIST,
  type MoveTarget,
  normalizeWatchlist,
  type Watchlist,
  withGroupOrder,
  withMove,
  withOrder,
  withoutGroup,
  withStar,
} from '@/lib/watchlist-groups';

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
    queryFn: async ({ signal }): Promise<Watchlist> => {
      const res = await api.preferences.watchlist.$get(
        undefined,
        queryInit(signal),
      );
      if (!res.ok) throw new Error(t('shell-failed-load-watchlist'));
      return normalizeWatchlist(await res.json());
    },
    staleTime: Number.POSITIVE_INFINITY,
    retry: 1,
  });
}

type WatchErrorCode =
  | 'watchlist_full'
  | 'watchlist_changed'
  | 'watchlist_groups_full'
  | 'watchlist_group_not_found'
  | 'watchlist_group_name_taken'
  | 'watchlist_group_name_reserved'
  | 'watchlist_group_name_invalid';

function watchErrorText(code: string | undefined): string {
  switch (code as WatchErrorCode | undefined) {
    case 'watchlist_full':
      return t('shell-watchlist-full-remove-few-before-adding');
    case 'watchlist_changed':
      return t('shell-watchlist-changed-elsewhere-drag-again');
    case 'watchlist_groups_full':
      return t('shell-watchlist-groups-full', { v0: WATCHLIST_GROUPS_MAX });
    case 'watchlist_group_not_found':
      return t('shell-watchlist-group-gone');
    case 'watchlist_group_name_taken':
      return t('shell-watchlist-group-name-taken');
    case 'watchlist_group_name_reserved':
    case 'watchlist_group_name_invalid':
      return t('shell-watchlist-group-name-invalid');
    default:
      return t('shell-failed-save-watchlist');
  }
}

class WatchlistWriteError extends Error {
  constructor(
    readonly code: string | undefined,
    readonly list: Watchlist | undefined,
  ) {
    super(watchErrorText(code));
  }
}

async function writeOrThrow(
  send: () => Promise<{ ok: boolean; json(): Promise<unknown> }>,
): Promise<Watchlist> {
  const res = await send();
  const body = (await res.json().catch(() => ({}))) as {
    error?: string;
    symbols?: string[];
  };
  if (!res.ok) {
    throw new WatchlistWriteError(
      body.error,
      body.error === 'watchlist_changed' && Array.isArray(body.symbols)
        ? normalizeWatchlist(body as Watchlist)
        : undefined,
    );
  }
  return normalizeWatchlist(body as Watchlist);
}

const WRITE_INIT = () => ({ init: { signal: AbortSignal.timeout(10_000) } });

function useWatchlistWrite<V>(
  send: (v: V) => Promise<{ ok: boolean; json(): Promise<unknown> }>,
  optimistic?: (w: Watchlist, v: V) => Watchlist,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (v: V) => writeOrThrow(() => send(v)),
    onMutate: async (v) => {
      if (!optimistic) return { prev: undefined };
      await queryClient.cancelQueries({ queryKey: WATCHLIST_KEY });
      const prev = queryClient.getQueryData<Watchlist>(WATCHLIST_KEY);
      queryClient.setQueryData(
        WATCHLIST_KEY,
        optimistic(prev ?? EMPTY_WATCHLIST, v),
      );
      return { prev };
    },
    onError: (e: Error, _v, ctx) => {
      if (e instanceof WatchlistWriteError && e.list) {
        queryClient.setQueryData(WATCHLIST_KEY, e.list);
      } else if (ctx?.prev) {
        queryClient.setQueryData(WATCHLIST_KEY, ctx.prev);
      }
      if (
        e instanceof WatchlistWriteError &&
        e.code === 'watchlist_group_not_found'
      ) {
        void queryClient.invalidateQueries({ queryKey: WATCHLIST_KEY });
      }
      toast.error(e.message);
    },
    onSuccess: (data) => queryClient.setQueryData(WATCHLIST_KEY, data),
  });
}

export function useTogglePerpWatch() {
  return useWatchlistWrite(
    (v: { symbol: string; starred: boolean; groupId?: string | null }) =>
      api.preferences.watchlist.$put(
        {
          json: {
            symbol: v.symbol,
            starred: v.starred,
            ...(v.groupId ? { groupId: v.groupId } : {}),
          },
        },
        WRITE_INIT(),
      ),
    (w, v) => withStar(w, v.symbol, v.starred, v.groupId ?? null),
  );
}

export function useReorderPerpWatchlist() {
  return useWatchlistWrite(
    (symbols: string[]) =>
      api.preferences.watchlist.order.$put({ json: { symbols } }, WRITE_INIT()),
    (w, symbols) => withOrder(w, symbols),
  );
}

export function useMovePerpWatch() {
  return useWatchlistWrite(
    (m: MoveTarget) =>
      api.preferences.watchlist.move.$put({ json: m }, WRITE_INIT()),
    (w, m) => withMove(w, m),
  );
}

export function useCreateWatchGroup() {
  return useWatchlistWrite((v: { name: string; symbol?: string }) =>
    api.preferences.watchlist.groups.$post({ json: v }, WRITE_INIT()),
  );
}

export function useRenameWatchGroup() {
  return useWatchlistWrite((v: { id: string; name: string }) =>
    api.preferences.watchlist.groups[':id'].$patch(
      { param: { id: v.id }, json: { name: v.name } },
      WRITE_INIT(),
    ),
  );
}

export function useDeleteWatchGroup() {
  return useWatchlistWrite(
    (id: string) =>
      api.preferences.watchlist.groups[':id'].$delete(
        { param: { id } },
        WRITE_INIT(),
      ),
    (w, id) => withoutGroup(w, id),
  );
}

export function useReorderWatchGroups() {
  return useWatchlistWrite(
    (ids: string[]) =>
      api.preferences.watchlist.groups.order.$put(
        { json: { ids } },
        WRITE_INIT(),
      ),
    (w, ids) => withGroupOrder(w, ids),
  );
}
