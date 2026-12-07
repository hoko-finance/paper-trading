import { cn, Popover, PopoverContent, PopoverTrigger } from '@hoko/ui';
import { useEffect, useState } from 'react';
import { InfoTip } from '@/components/stat-row';
import { StatusBarClock } from '@/components/status-bar-clock';
import { StatusBarLinks } from '@/components/status-bar-links';
import { StatusBarMonitor } from '@/components/status-bar-monitor';
import { StatusBarVersion } from '@/components/status-bar-version';
import { StatusBarWatchlist } from '@/components/status-bar-watchlist';
import { marketWs } from '@/hooks/use-market-ws';
import { t } from '@/i18n';
import { exchangeName } from '@/lib/exchanges';
import {
  type ConnectionTone,
  fmtElapsed,
  groupFeeds,
  lastPushText,
  marketConnectionView,
  STALE_AFTER_MS,
} from '@/lib/market-connection';
import { BRAND } from '@/lib/product-brand';
import { useMarketStore } from '@/stores/market';

export function StatusBar() {
  return (
    <footer
      data-app-statusbar=''
      className='fixed inset-x-0 bottom-0 z-30 hidden h-(--statusbar-h) border-border border-t bg-background pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] text-[11px] text-muted-foreground md:block [&_button:not(:disabled):not(.cursor-help)]:cursor-pointer'
    >
      <div className='mx-auto flex h-full max-w-360 items-center gap-3 px-6'>
        <div className='flex shrink-0 items-center gap-1'>
          <MarketFeedStatus />
          <PaperModeTag />
        </div>
        <div className='flex h-full min-w-0 flex-1 items-center'>
          <StatusBarWatchlist />
        </div>
        <div className='flex shrink-0 items-center gap-1'>
          <StatusBarMonitor />
          <StatusBarVersion />
          <StatusBarClock />
          <StatusBarLinks />
        </div>
      </div>
    </footer>
  );
}

export function PaperModeTag({ paper = BRAND.paper }: { paper?: boolean }) {
  if (!paper) return null;
  return (
    <span className='whitespace-nowrap text-muted-foreground'>
      {t('paper-statusbar-mode')}
    </span>
  );
}

const DOT: Record<ConnectionTone, string> = {
  up: 'bg-success',
  warning: 'bg-warning',
  down: 'bg-destructive',
};

const TEXT: Record<ConnectionTone, string> = {
  up: 'text-muted-foreground',
  warning: 'text-warning',
  down: 'text-destructive',
};

function useNowTick(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  return now;
}

function MarketFeedStatus() {
  const status = useMarketStore((s) => s.wsStatus);
  const now = useNowTick();
  const { wsDownSince, wsConnectedAt, lastPushAt, channelAt } =
    useMarketStore.getState();
  const channels = marketWs.marketChannels();
  const view = marketConnectionView({
    status,
    downSince: wsDownSince,
    connectedAt: wsConnectedAt,
    lastPushAt,
    subscribed: channels.length,
    now,
  });
  const feeds = groupFeeds(channels, channelAt);
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type='button'
          aria-label={`${t('shell-feed-market-data')}: ${view.label}${view.detail ? ` · ${view.detail}` : ''}`}
          className='flex h-5 items-center gap-1.5 rounded px-1.5 transition-colors hover:bg-accent hover:text-foreground'
        >
          <span
            className={cn('size-1.5 shrink-0 rounded-full', DOT[view.tone])}
          />
          <span className={cn('whitespace-nowrap', TEXT[view.tone])}>
            {view.label}
          </span>
          {view.detail && (
            <span className='whitespace-nowrap text-muted-foreground'>
              · {view.detail}
            </span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent
        side='top'
        align='start'
        collisionPadding={12}
        className='w-72 p-3 text-xs'
      >
        <div className='mb-2 flex items-center gap-1 font-medium'>
          {t('shell-feed-market-data')}
          <InfoTip
            adjacent
            text={
              <span className='block max-w-60'>
                {t('shell-feed-fallback-polling-hint')}
              </span>
            }
          />
        </div>
        <div className='flex items-start gap-2'>
          <span className='text-muted-foreground'>
            {t('shell-feed-connection')}
          </span>
          <span className='ml-auto flex flex-col items-end gap-0.5'>
            <span className='flex items-center gap-1.5'>
              <span className={cn('size-1.5 rounded-full', DOT[view.tone])} />
              <span className={TEXT[view.tone]}>{view.label}</span>
            </span>
            <span className='text-muted-foreground'>
              {lastPushText(lastPushAt, now)}
            </span>
          </span>
        </div>
        <div className='mt-2.5 border-border border-t pt-2.5'>
          <div className='mb-1.5 text-muted-foreground'>
            {t('shell-feed-page-feeds')}
          </div>
          {feeds.length === 0 ? (
            <div className='text-faint'>
              {t('shell-feed-page-has-no-live-feeds')}
            </div>
          ) : (
            <div className='flex flex-col gap-1'>
              {feeds.map((f) => (
                <div
                  key={`${f.exchange}:${f.env}`}
                  className='flex items-center gap-2'
                >
                  <span className='font-medium'>
                    {exchangeName(f.exchange)}
                  </span>
                  {f.env === 'demo' && (
                    <span className='text-warning'>{t('shell-demo')}</span>
                  )}
                  <span
                    className={cn(
                      'ml-auto whitespace-nowrap font-mono',
                      f.lastAt === undefined || now - f.lastAt > STALE_AFTER_MS
                        ? 'text-warning'
                        : 'text-muted-foreground',
                    )}
                  >
                    {f.lastAt === undefined
                      ? t('shell-feed-no-updates-yet')
                      : t('shell-feed-ago', {
                          dur: fmtElapsed(now - f.lastAt),
                        })}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
