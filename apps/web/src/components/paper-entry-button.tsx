import type { ExchangeId } from '@hoko/schemas';
import {
  buttonVariants,
  cn,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@hoko/ui';
import { FlaskConical } from 'lucide-react';
import { t } from '@/i18n';
import { PAPER_ORIGIN, perpsUrl } from '@/lib/paper-mode';

export function PaperEntryButton({
  exchange,
  symbol,
}: {
  exchange: ExchangeId | undefined;
  symbol: string;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <a
          href={perpsUrl(PAPER_ORIGIN, { exchange, symbol })}
          aria-label={t('paper-entry')}
          className={cn(
            buttonVariants({ variant: 'outline', size: 'sm' }),
            'h-auto pointer-coarse:min-h-0 gap-1 px-1.5 py-0.75 font-semibold text-[11px] md:px-2.5 md:py-1 md:text-xs',
          )}
        >
          <FlaskConical
            aria-hidden
            data-paper-entry-icon=''
            className='size-3.5 sm:hidden'
          />
          <span className='max-sm:hidden'>{t('paper-entry')}</span>
        </a>
      </TooltipTrigger>
      <TooltipContent side='bottom' className='max-w-64'>
        {t('paper-entry-hint')}
      </TooltipContent>
    </Tooltip>
  );
}
