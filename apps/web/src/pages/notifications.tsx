import type { NotificationCategory, NotificationGroup } from '@hoko/schemas';
import { Button } from '@hoko/ui';
import { Check, Loader2 } from 'lucide-react';
import { useState } from 'react';
import { NotificationSettingsPanel } from '@/components/notification-settings';
import { PageSizeSelect } from '@/components/page-size-select';
import { t } from '@/i18n';
import { tNodes } from '@/i18n/trans';
import { fmtMonthDay } from '@/lib/display-time';
import {
  type NotificationItem,
  useMarkNotificationsRead,
  useNotificationFeed,
} from '@/lib/notification-feed';

const FILTERS = [
  { label: t('misc-all'), group: undefined },
  { label: t('exchange-trade'), group: 'trade' },
  { label: t('misc-copy-trade-nav'), group: 'copy' },
  { label: t('misc-system'), group: 'system' },
] as const satisfies readonly {
  label: string;
  group: NotificationGroup | undefined;
}[];

const DOT_CLASS: Record<NotificationCategory, string> = {
  fill: 'bg-success',
  tpsl: 'bg-success',
  expiry: 'bg-warning',
  liq: 'bg-destructive',
  copy: 'bg-destructive',
  market: 'bg-faint',
  commission: 'bg-faint',
  account: 'bg-warning',
  price: 'bg-primary',
};

function relativeTime(iso: string): string {
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) return '';
  const diff = Date.now() - then;
  if (diff < 60_000) return t('misc-just-now');
  if (diff < 3_600_000)
    return t('misc-v0-min-ago', { v0: Math.floor(diff / 60_000) });
  if (diff < 86_400_000)
    return t('misc-v0-h-ago', { v0: Math.floor(diff / 3_600_000) });
  if (diff < 2 * 86_400_000) return t('misc-yesterday');
  if (diff < 7 * 86_400_000)
    return t('misc-v0-ago', { v0: Math.floor(diff / 86_400_000) });
  return fmtMonthDay(then);
}

function NotificationRow({
  item,
  last,
  onRead,
}: {
  item: NotificationItem;
  last: boolean;
  onRead: (item: NotificationItem) => void;
}) {
  const read = item.readAt !== null;
  const inner = (
    <>
      <span
        className={`mt-1.25 h-2 w-2 flex-none rounded-full ${
          read ? 'bg-faint' : DOT_CLASS[item.category]
        }`}
      />
      <div className='min-w-0 flex-1'>
        <div
          className={`font-semibold text-[13px] ${read ? 'text-muted-foreground' : ''}`}
        >
          {item.title}
        </div>
        {item.body ? (
          <div
            className={`mt-0.75 whitespace-pre-line text-[11px] ${
              read ? 'text-faint' : 'text-muted-foreground'
            }`}
          >
            {item.body}
          </div>
        ) : null}
      </div>
      <span className='flex-none font-mono text-[11px] text-faint'>
        {relativeTime(item.createdAt)}
      </span>
    </>
  );
  const className = `flex w-full gap-3 px-1 py-3.25 text-left hover:bg-secondary/50 ${
    last ? '' : 'border-b border-input'
  }`;
  return read ? (
    <div className={className}>{inner}</div>
  ) : (
    <button
      type='button'
      className={`${className} cursor-pointer`}
      onClick={() => onRead(item)}
    >
      {inner}
    </button>
  );
}

export function NotificationsPage() {
  const [filterIndex, setFilterIndex] = useState(0);
  const filter = FILTERS[filterIndex] ?? FILTERS[0];

  const feed = useNotificationFeed(filter.group);
  const markRead = useMarkNotificationsRead();
  const items = feed.data?.pages.flatMap((p) => p.items) ?? [];
  const unread = feed.data?.pages[0]?.unreadCount ?? 0;

  const readNotification = (item: NotificationItem) => {
    if (!item.readAt) markRead.mutate([item.id]);
  };

  return (
    <div className='mx-auto max-w-360 px-4 py-4 md:px-6 md:py-6'>
      <div className='grid grid-cols-1 gap-4 md:grid-cols-[1fr_420px]'>
        <section className='rounded-lg border border-input bg-card p-4.5'>
          <div className='mb-3.5 flex flex-col gap-2 text-[12px] md:flex-row md:flex-wrap md:items-center'>
            <div className='flex flex-wrap items-center gap-1.5'>
              {FILTERS.map((f, i) => (
                <button
                  key={f.label}
                  type='button'
                  onClick={() => setFilterIndex(i)}
                  className={`tap-h cursor-pointer rounded-md border px-3 py-1.5 hover:brightness-108 ${
                    filterIndex === i
                      ? 'border-accent-border bg-accent text-accent-foreground'
                      : 'border-input text-muted-foreground'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
            <span className='flex items-center gap-2 md:ml-auto'>
              {unread > 0 ? (
                <span className='font-mono text-[11px] text-primary'>
                  {tNodes('misc-unread-unread', { unread })}
                </span>
              ) : null}
              <Button
                size='sm'
                variant='ghost'
                className='h-7 px-2.5 text-[11px]'
                disabled={unread === 0 || markRead.isPending}
                onClick={() => markRead.mutate(undefined)}
              >
                {tNodes('misc-v0-mark-all-read', { v0: <Check size={12} /> })}
              </Button>
              <PageSizeSelect />
            </span>
          </div>

          <div>
            {feed.isPending ? (
              <div className='flex justify-center py-8 text-faint'>
                <Loader2 size={16} className='animate-spin' />
              </div>
            ) : feed.isError ? (
              <div className='py-8 text-center text-[12px] text-destructive'>
                {tNodes('misc-failed-load-notifications-v0', {
                  v0: (
                    <button
                      type='button'
                      className='ml-2 cursor-pointer text-primary hover:underline'
                      onClick={() => void feed.refetch()}
                    >
                      {t('shell-retry')}
                    </button>
                  ),
                })}
              </div>
            ) : items.length === 0 ? (
              <div className='py-8 text-center text-[12px] text-faint'>
                {t('misc-no-notifications')}
              </div>
            ) : (
              items.map((item, i) => (
                <NotificationRow
                  key={item.id}
                  item={item}
                  last={i === items.length - 1}
                  onRead={readNotification}
                />
              ))
            )}
          </div>

          {feed.hasNextPage ? (
            <div className='mt-3 flex justify-center'>
              <Button
                size='sm'
                variant='outline'
                className='h-7 px-3 text-[11px]'
                disabled={feed.isFetchingNextPage}
                onClick={() => void feed.fetchNextPage()}
              >
                {tNodes('misc-v0-load-more', {
                  v0: feed.isFetchingNextPage ? (
                    <Loader2 size={12} className='animate-spin' />
                  ) : null,
                })}
              </Button>
            </div>
          ) : null}
        </section>

        <section className='hidden rounded-lg border border-input bg-card p-4.5 md:block'>
          <div className='mb-3 font-semibold text-[13px]'>
            {t('shell-notification-settings')}
          </div>
          <NotificationSettingsPanel />
        </section>
      </div>
    </div>
  );
}
