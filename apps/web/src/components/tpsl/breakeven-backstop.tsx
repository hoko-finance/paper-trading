import { cn } from '@hoko/ui';
import { Hint } from '@/components/hint';
import { t } from '@/i18n';
import {
  backstopArmedPrice,
  backstopStateText,
} from '@/lib/breakeven-backstop';
import { fmtPrice } from '@/lib/price-format';

export function BackstopName({
  className,
  nested = false,
}: {
  className?: string;
  nested?: boolean;
}) {
  return (
    <Hint
      nested={nested}
      text={t('tpsl-breakeven-backstop-hint')}
      className={className}
    >
      {t('tpsl-breakeven-backstop')}
    </Hint>
  );
}

export function BackstopInline({
  armedPriceText,
  className,
  nested = false,
}: {
  armedPriceText: string | undefined;
  className?: string;
  nested?: boolean;
}) {
  return (
    <span className={cn('inline-flex min-w-0 items-baseline gap-1', className)}>
      <BackstopName nested={nested} className='shrink-0 text-down' />
      <span
        className={cn(
          'truncate',
          armedPriceText === undefined
            ? 'font-sans text-muted-foreground'
            : 'font-mono',
        )}
      >
        {backstopStateText(armedPriceText)}
      </span>
    </span>
  );
}

export function BackstopPreviewNote({
  className,
  noStop = false,
}: {
  className?: string;
  noStop?: boolean;
}) {
  return (
    <div
      className={cn(
        'text-[10.5px] leading-relaxed',
        noStop ? 'text-warning' : 'text-faint',
        className,
      )}
    >
      {noStop
        ? t('tpsl-breakeven-no-stop-until-first-tp')
        : t('tpsl-breakeven-backstop-preview')}
    </div>
  );
}

export function BackstopLegList({
  backstops,
  tick,
}: {
  backstops:
    | readonly {
        conditionalId: string;
        effectiveTriggerPrice?: string | undefined;
      }[]
    | undefined;
  tick: string | undefined;
}) {
  if (!backstops?.length) return null;
  return (
    <div className='mt-3 overflow-hidden rounded-md border border-input'>
      {backstops.map((b) => {
        const armed = backstopArmedPrice(b.effectiveTriggerPrice);
        return (
          <div
            key={b.conditionalId}
            className='flex items-baseline justify-between gap-2 border-border/60 border-b p-3 last:border-0'
          >
            <BackstopName className='whitespace-nowrap font-semibold text-down text-xs' />
            <span
              className={cn(
                'shrink-0 whitespace-nowrap',
                armed === undefined
                  ? 'text-[11px] text-faint'
                  : 'font-mono text-[13px] text-muted-foreground',
              )}
            >
              {backstopStateText(
                armed === undefined ? undefined : fmtPrice(armed, tick),
              )}
            </span>
          </div>
        );
      })}
    </div>
  );
}
