import { Tooltip, TooltipContent, TooltipTrigger } from '@hoko/ui';
import { Info } from 'lucide-react';
import { t } from '@/i18n';

export function FieldLabel({
  children,
  required,
  tip,
}: {
  children: React.ReactNode;
  required?: boolean;
  tip?: React.ReactNode;
}) {
  return (
    <div className='mb-1.5 flex items-center gap-1 text-muted-foreground text-xs'>
      {children}
      {required && <span className='text-destructive'>*</span>}
      {tip && (
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type='button'
              aria-label={t('order-about-field')}
              className='tap-area text-faint hover:text-foreground'
            >
              <Info size={12} />
            </button>
          </TooltipTrigger>
          <TooltipContent className='max-w-64'>{tip}</TooltipContent>
        </Tooltip>
      )}
    </div>
  );
}
