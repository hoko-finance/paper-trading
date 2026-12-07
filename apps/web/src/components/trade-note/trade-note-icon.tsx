import { cn, Tooltip, TooltipContent, TooltipTrigger } from '@hoko/ui';
import { NotebookPen, NotebookText } from 'lucide-react';
import type { ComponentProps } from 'react';
import { t } from '@/i18n';

export interface TradeNoteIconProps
  extends Omit<ComponentProps<'button'>, 'children'> {
  hasNote?: boolean;
  size?: number;
  label?: string;
}

export function TradeNoteIcon({
  hasNote = true,
  size = 13,
  className,
  onClick,
  type = 'button',
  label: labelProp,
  ...props
}: TradeNoteIconProps) {
  const label =
    labelProp ??
    (hasNote ? t('trade-note-view-note') : t('trade-note-add-note'));
  const Icon = hasNote ? NotebookText : NotebookPen;
  return (
    <Tooltip tapToOpen={false}>
      <TooltipTrigger asChild>
        <button
          type={type}
          aria-label={label}
          {...props}
          onClick={(e) => {
            e.stopPropagation();
            onClick?.(e);
          }}
          className={cn(
            'tap-area inline-flex shrink-0 items-center justify-center rounded align-middle transition-colors hover:text-foreground',
            hasNote ? 'text-primary' : 'text-faint',
            className,
          )}
        >
          <Icon size={size} aria-hidden />
        </button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}
