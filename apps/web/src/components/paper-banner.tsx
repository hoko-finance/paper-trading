import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
  Button,
  buttonVariants,
  cn,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@hoko/ui';
import type { ReactElement } from 'react';
import { toast } from 'react-toastify';
import { PaperLiveOffer } from '@/edition';
import { t } from '@/i18n';
import { usePaperReset, usePaperStatus } from '@/lib/paper-api';
import { LIVE_ORIGIN, perpsUrl } from '@/lib/paper-mode';
import { fmtCcyAmount, fmtUsd } from '@/lib/perp-format';
import { usePerpExchange } from '@/lib/perp-orders';
import { usePerpSymbolBridge } from '@/lib/perp-symbol-bridge';

export function PaperBanner() {
  const status = usePaperStatus();
  const exchange = usePerpExchange();
  const symbol = usePerpSymbolBridge((b) => b.symbol) ?? undefined;
  const s = status.data;
  return (
    <div
      data-paper-banner=''
      className='h-(--paper-banner-h) border-warning/40 border-t bg-warning/10 text-xs'
    >
      <div className='mx-auto flex h-full max-w-360 items-center gap-x-3 overflow-hidden whitespace-nowrap px-4 md:gap-x-4 md:px-6'>
        <span className='shrink-0 rounded-md border border-warning/50 px-1.5 py-0.5 font-semibold text-[11px] text-warning'>
          <span className='md:hidden'>{t('paper-badge-short')}</span>
          <span className='hidden md:inline'>{t('paper-badge')}</span>
        </span>
        <span className='flex min-w-0 items-center gap-1.5'>
          <span className='hidden text-muted-foreground sm:inline'>
            {t('paper-balance')}
          </span>
          <span className='truncate font-mono font-semibold'>
            {s ? fmtUsd(s.balance) : '—'}
          </span>
        </span>
        <span className='hidden items-center gap-1.5 md:flex'>
          <span className='text-muted-foreground'>{t('paper-equity')}</span>
          <span className='font-mono'>{s ? fmtUsd(s.equity) : '—'}</span>
        </span>
        {s ? (
          <span className='hidden text-muted-foreground md:inline'>
            {t('paper-epoch', { epoch: s.epoch })}
          </span>
        ) : null}
        <span className='ml-auto flex shrink-0 items-center gap-1 md:gap-2'>
          <ResetButton
            initial={
              s === undefined
                ? undefined
                : [
                    fmtUsd(s.initialBalance),
                    ...(s.coins ?? []).map((c) =>
                      fmtCcyAmount(c.initial, c.currency, { min: 0, max: 8 }),
                    ),
                  ].join(' + ')
            }
          />
          <BackToLiveTip>
            <a
              href={perpsUrl(LIVE_ORIGIN, { exchange, symbol })}
              className={cn(
                buttonVariants({ variant: 'ghost', size: 'sm' }),
                'h-7 pointer-coarse:min-h-0 px-2 text-primary',
              )}
            >
              {t('paper-back-to-live')}
            </a>
          </BackToLiveTip>
        </span>
      </div>
    </div>
  );
}

function BackToLiveTip({ children }: { children: ReactElement }) {
  if (!PaperLiveOffer) return children;
  const { TipText } = PaperLiveOffer;
  return (
    <Tooltip tapToOpen={false}>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side='bottom' className='max-w-64'>
        <TipText />
      </TooltipContent>
    </Tooltip>
  );
}

function ResetButton({ initial }: { initial: string | undefined }) {
  const reset = usePaperReset();
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button
          variant='outline'
          size='sm'
          disabled={reset.isPending}
          className='h-7 pointer-coarse:min-h-0 px-2.5'
        >
          {t('paper-reset')}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('paper-reset-title')}</AlertDialogTitle>
          <AlertDialogDescription>
            {t('paper-reset-desc', {
              initial: initial ?? '—',
            })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('paper-reset-cancel')}</AlertDialogCancel>
          <AlertDialogAction
            className='bg-destructive text-destructive-foreground hover:bg-destructive/90'
            onClick={() =>
              reset.mutate(undefined, {
                onSuccess: (data) =>
                  toast.success(
                    t('paper-reset-done', { epoch: data.status.epoch }),
                  ),
                onError: () => toast.error(t('paper-reset-failed')),
              })
            }
          >
            {t('paper-reset-confirm')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
