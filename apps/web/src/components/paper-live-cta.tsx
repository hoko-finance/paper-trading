import { buttonVariants, cn } from '@hoko/ui';
import { ArrowUpRight } from 'lucide-react';
import { PaperLiveOffer } from '@/edition';
import { t } from '@/i18n';
import { tNodes } from '@/i18n/trans';
import { LIVE_ORIGIN, liveBindingUrl } from '@/lib/paper-mode';

export function PaperLiveCta() {
  return (
    <div
      data-paper-live-cta=''
      className='mb-3 flex flex-col gap-3 rounded-lg border border-accent-border bg-accent px-4 py-3.5 md:mb-4 md:flex-row md:items-center'
    >
      <div className='min-w-0 flex-1 text-[13px]'>
        <span className='font-semibold text-accent-foreground'>
          {t('paper-live-cta-title')}
        </span>{' '}
        <span className='text-muted-foreground'>
          {t('paper-live-cta-desc')}
        </span>
        {PaperLiveOffer && (
          <span
            data-paper-live-offer=''
            className='font-semibold text-accent-foreground'
          >
            {t('paper-live-cta-offer-sep')}
            <PaperLiveOffer.CardLine />
          </span>
        )}
      </div>
      <LiveLink />
    </div>
  );
}

export const PAPER_LIVE_CTA_MIN_TRADES = 10;

export function PaperAnalyticsLiveCta({
  closedTrades,
}: {
  closedTrades: number;
}) {
  if (closedTrades < PAPER_LIVE_CTA_MIN_TRADES) return null;
  return (
    <section
      data-paper-analytics-live-cta=''
      className='flex flex-col gap-3 rounded-lg border border-accent-border bg-accent p-3.5 md:flex-row md:items-center'
    >
      <div className='min-w-0 flex-1 text-[13px]'>
        <div className='font-semibold text-accent-foreground'>
          {t('paper-live-cta-title')}
        </div>
        <div className='mt-0.5 text-muted-foreground'>
          {t('paper-analytics-live-cta-desc', { count: closedTrades })}
        </div>
      </div>
      <LiveLink />
    </section>
  );
}

function LiveLink() {
  return (
    <a
      href={liveBindingUrl()}
      className={cn(
        buttonVariants({ size: 'sm' }),
        'pointer-coarse:min-h-0 shrink-0 gap-1 self-start md:self-auto',
      )}
    >
      {t('paper-live-cta-action')}
      <ArrowUpRight size={14} />
    </a>
  );
}

export function PaperLoginLiveHint() {
  return (
    <p
      data-paper-login-live-hint=''
      className='mt-6 text-center text-muted-foreground text-xs'
    >
      {tNodes('paper-login-live-hint', {
        v0: (
          <a href={LIVE_ORIGIN} className='font-semibold text-primary'>
            {t('paper-go-to-terminal')}
          </a>
        ),
      })}
    </p>
  );
}
