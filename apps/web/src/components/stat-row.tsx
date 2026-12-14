import { cn, Tooltip, TooltipContent, TooltipTrigger } from '@hoko/ui';
import { CircleAlert, CircleHelp, Info } from 'lucide-react';
import type { ReactNode } from 'react';
import { t } from '@/i18n';

export function InfoTip({
  text,
  adjacent,
  icon = 'info',
  nested = false,
  className,
}: {
  text: ReactNode;
  icon?: 'info' | 'help' | 'warning';
  adjacent?: boolean;
  nested?: boolean;
  className?: string;
}) {
  const triggerClass = cn(
    icon === 'warning'
      ? 'text-warning hover:text-warning/80'
      : 'text-faint hover:text-foreground',
    adjacent ? 'tap-h flex shrink-0 items-center px-1' : 'tap-area',
    nested && 'inline-flex cursor-help align-middle',
    className,
  );
  const glyph =
    icon === 'help' ? (
      <CircleHelp size={11} />
    ) : icon === 'warning' ? (
      <CircleAlert size={13} />
    ) : (
      <Info size={11} />
    );
  const label = t(icon === 'warning' ? 'order-caveat' : 'order-about-field');
  const stop = (e: { stopPropagation: () => void }) => {
    e.stopPropagation();
  };
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {nested ? (
          // biome-ignore lint/a11y/useSemanticElements: the host is already a <button> and can't contain a second one; see Hint in hint.tsx
          // biome-ignore lint/a11y/useKeyWithClickEvents: the keyboard path is the host itself; see Hint in hint.tsx
          <span
            role='button'
            tabIndex={-1}
            aria-label={label}
            onPointerDown={stop}
            onPointerUp={stop}
            onClick={stop}
            className={triggerClass}
          >
            {glyph}
          </span>
        ) : (
          <button type='button' aria-label={label} className={triggerClass}>
            {glyph}
          </button>
        )}
      </TooltipTrigger>
      <TooltipContent side='top' className='max-w-60'>
        {text}
      </TooltipContent>
    </Tooltip>
  );
}

export function Row({
  label,
  value,
  tone,
  tip,
}: {
  label: string;
  value: ReactNode;
  tone?: 'warning' | 'up' | 'down' | 'muted';
  tip?: string;
}) {
  const valueClass =
    tone === 'warning'
      ? 'text-warning'
      : tone === 'up'
        ? 'text-up'
        : tone === 'down'
          ? 'text-down'
          : tone === 'muted'
            ? 'text-muted-foreground'
            : 'text-foreground';
  return (
    <div className='flex items-center justify-between gap-2'>
      <span className='flex items-center gap-1 truncate text-muted-foreground'>
        {label}
        {tip ? <InfoTip text={tip} /> : null}
      </span>
      <span className={cn('shrink-0 font-mono', valueClass)}>{value}</span>
    </div>
  );
}
