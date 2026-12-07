import type { FillAttribution } from '@hoko/schemas';
import { cn, Tooltip, TooltipContent, TooltipTrigger } from '@hoko/ui';
import { t } from '@/i18n';

export function FillAttributionToggle({
  value,
  onChange,
  className,
}: {
  value: FillAttribution;
  onChange: (v: FillAttribution) => void;
  className?: string;
}) {
  return (
    <div className={cn('flex items-center gap-1', className)}>
      <span className='text-faint'>{t('positions-origin')}</span>
      {(
        [
          ['hoko', t('positions-hoko-only')],
          ['all', t('positions-include-exchange-side')],
        ] as const
      ).map(([k, label]) => (
        <Tooltip key={k}>
          <TooltipTrigger asChild>
            <button
              type='button'
              onClick={() => onChange(k)}
              className={cn(
                'pointer-coarse:min-h-7 rounded-md px-2 py-1',
                value === k
                  ? 'bg-secondary text-foreground'
                  : 'text-muted-foreground',
              )}
            >
              {label}
            </button>
          </TooltipTrigger>
          <TooltipContent className='max-w-64 leading-relaxed'>
            {k === 'hoko'
              ? t('positions-only-fills-from-orders-placed-through')
              : t('positions-plus-fills-made-directly-exchange-app')}
          </TooltipContent>
        </Tooltip>
      ))}
    </div>
  );
}

export function OrderHistoryScopeNote({ className }: { className?: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          className={cn(
            'cursor-help text-[11px] text-faint underline decoration-dotted underline-offset-2',
            className,
          )}
        >
          {t('order-hoko-orders-only')}
        </span>
      </TooltipTrigger>
      <TooltipContent className='max-w-72 leading-relaxed'>
        {t('order-lists-orders-placed-through-hoko-including')}
      </TooltipContent>
    </Tooltip>
  );
}
