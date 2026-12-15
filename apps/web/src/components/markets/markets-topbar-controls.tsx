import { cn } from '@hoko/ui';
import { ArrowDownUp, ChevronDown, Search } from 'lucide-react';
import { ActionHint } from '@/components/hint';
import { t } from '@/i18n';

const CONTROL_BOX = 'h-7 pointer-coarse:min-h-7 rounded-md border px-2 text-xs';

export function MarketsSymbolButton({
  ticker,
  venueLabel,
  onClick,
}: {
  ticker: string;
  venueLabel: string;
  onClick: () => void;
}) {
  return (
    <ActionHint text={t('markets-active-window-hint')}>
      <button
        type='button'
        onClick={onClick}
        aria-label={t('markets-search-trigger')}
        className={cn(
          CONTROL_BOX,
          'flex min-w-40 shrink-0 items-center gap-1.5 border-border text-foreground hover:bg-accent',
        )}
      >
        <Search className='size-3.5 shrink-0 text-muted-foreground' />
        <span className='font-mono font-semibold text-[13px]'>{ticker}</span>
        <span className='text-muted-foreground'>{venueLabel}</span>
        <ChevronDown className='ml-auto size-3.5 shrink-0 text-muted-foreground' />
      </button>
    </ActionHint>
  );
}

export function MarketsTradeButton({
  label,
  onClick,
}: {
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type='button'
      onClick={onClick}
      className={cn(
        CONTROL_BOX,
        'flex shrink-0 items-center gap-1 border-border text-foreground hover:bg-accent',
      )}
    >
      <ArrowDownUp className='size-3.5' />
      {label}
    </button>
  );
}
