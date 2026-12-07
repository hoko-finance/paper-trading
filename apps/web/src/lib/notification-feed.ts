import type { NotificationGroup, NotificationItem } from '@hoko/schemas';
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { t } from '@/i18n';
import { api, queryInit } from '@/lib/api';
import { usePageSize } from '@/stores/ui';

export type { NotificationItem };

const FEED_KEY = ['notifications', 'feed'] as const;
const UNREAD_KEY = ['notifications', 'unread'] as const;
const TELEGRAM_KEY = ['notifications', 'telegram'] as const;

const UNREAD_POLL_MS = 60_000;

export function useNotificationFeed(group?: NotificationGroup) {
  const limit = usePageSize();
  return useInfiniteQuery({
    queryKey: [...FEED_KEY, group ?? 'all', limit],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) => {
      const res = await api.notifications.$get(
        {
          query: {
            ...(pageParam ? { cursor: pageParam } : {}),
            ...(group ? { group } : {}),
            limit: String(limit),
          },
        },
        queryInit(signal),
      );
      if (!res.ok) throw new Error(t('notify-failed-load-notifications'));
      return res.json();
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
}

export function useUnreadNotificationCount() {
  return useQuery({
    queryKey: UNREAD_KEY,
    queryFn: async ({ signal }) => {
      const res = await api.notifications.$get(
        { query: {} },
        queryInit(signal),
      );
      if (!res.ok) throw new Error(t('notify-failed-load-unread-count'));
      return (await res.json()).unreadCount;
    },
    refetchInterval: UNREAD_POLL_MS,
    refetchIntervalInBackground: false,
  });
}

export function useMarkNotificationsRead() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (ids?: string[]) => {
      const res = await api.notifications.read.$post({
        json: ids ? { ids } : {},
      });
      if (!res.ok) throw new Error(t('notify-failed-mark-read'));
      return res.json();
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: FEED_KEY });
      void queryClient.invalidateQueries({ queryKey: UNREAD_KEY });
    },
  });
}

export function useTelegramStatus(options: { pollMs?: number } = {}) {
  return useQuery({
    queryKey: TELEGRAM_KEY,
    queryFn: async ({ signal }) => {
      const res = await api.notifications.telegram.$get(
        undefined,
        queryInit(signal),
      );
      if (!res.ok)
        throw new Error(t('notify-failed-load-telegram-connection-status'));
      return res.json();
    },
    ...(options.pollMs ? { refetchInterval: options.pollMs } : {}),
  });
}

function useInvalidateTelegram() {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: TELEGRAM_KEY });
  };
}

export function useTelegramLinkCode() {
  return useMutation({
    mutationFn: async () => {
      const res = await api.notifications.telegram['link-code'].$post();
      if (res.status === 503)
        throw new Error(t('notify-server-has-no-telegram-bot-configured'));
      if (!res.ok)
        throw new Error(t('notify-failed-get-link-please-try-again'));
      return res.json();
    },
  });
}

export function useSetTelegramBindingEnabled() {
  const invalidate = useInvalidateTelegram();
  return useMutation({
    mutationFn: async (input: { id: string; enabled: boolean }) => {
      const res = await api.notifications.telegram[':id'].$patch({
        param: { id: input.id },
        json: { enabled: input.enabled },
      });
      if (!res.ok)
        throw new Error(t('notify-update-failed-please-try-again-shortly'));
      return res.json();
    },
    onSettled: invalidate,
  });
}

export function useDeleteTelegramBinding() {
  const invalidate = useInvalidateTelegram();
  return useMutation({
    mutationFn: async (id: string) => {
      const res = await api.notifications.telegram[':id'].$delete({
        param: { id },
      });
      if (!res.ok)
        throw new Error(t('notify-failed-unlink-please-try-again-shortly'));
      return res.json();
    },
    onSettled: invalidate,
  });
}

export function useSendTestNotification() {
  return useMutation({
    mutationFn: async () => {
      const res = await api.notifications.test.$post();
      const status: number = res.status;
      if (status === 429)
        throw new Error(t('notify-too-many-attempts-try-again-minute'));
      if (!res.ok)
        throw new Error(t('notify-send-failed-please-try-again-shortly'));
      return res.json();
    },
  });
}
