import { cn, Tooltip, TooltipContent, TooltipTrigger } from '@hoko/ui';
import type { ReactNode } from 'react';

export function Hint({
  text,
  className,
  side,
  nested = false,
  children,
}: {
  text: ReactNode;
  className?: string;
  side?: 'top' | 'bottom' | 'left' | 'right';
  nested?: boolean;
  children: ReactNode;
}) {
  if (text == null || text === '')
    return <span className={className}>{children}</span>;
  const stop = (e: { stopPropagation: () => void }) => {
    e.stopPropagation();
  };
  const triggerClass = cn(
    'tap-area cursor-help [text-align:inherit]',
    className,
  );
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {nested ? (
          // biome-ignore lint/a11y/useSemanticElements: the host is already a <button> and can't contain a second one; see file header
          // biome-ignore lint/a11y/useKeyWithClickEvents: the keyboard path is the host itself; see file header
          <span
            role='button'
            tabIndex={-1}
            onPointerDown={stop}
            onClick={stop}
            className={triggerClass}
          >
            {children}
          </span>
        ) : (
          <button type='button' onClick={stop} className={triggerClass}>
            {children}
          </button>
        )}
      </TooltipTrigger>
      <TooltipContent side={side} className='max-w-64 leading-relaxed'>
        {text}
      </TooltipContent>
    </Tooltip>
  );
}

export function ActionHint({
  text,
  side,
  children,
}: {
  text: ReactNode;
  side?: 'top' | 'bottom' | 'left' | 'right';
  children: ReactNode;
}) {
  if (text == null || text === '') return <>{children}</>;
  return (
    <Tooltip tapToOpen={false}>
      <TooltipTrigger
        asChild
        onFocus={(e) => {
          if (!e.currentTarget.matches(':focus-visible')) e.preventDefault();
        }}
      >
        {children}
      </TooltipTrigger>
      <TooltipContent side={side} className='max-w-64 leading-relaxed'>
        {text}
      </TooltipContent>
    </Tooltip>
  );
}

export function DisabledHint({
  text,
  className,
  children,
}: {
  text?: string | undefined;
  className?: string;
  children: ReactNode;
}) {
  if (!text) return <>{children}</>;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          className={cn('inline-flex [&>*]:pointer-events-none', className)}
        >
          {children}
        </span>
      </TooltipTrigger>
      <TooltipContent className='max-w-64 leading-relaxed'>
        {text}
      </TooltipContent>
    </Tooltip>
  );
}

export function HoverHint({
  text,
  side,
  children,
}: {
  text: ReactNode;
  side?: 'top' | 'bottom' | 'left' | 'right';
  children: ReactNode;
}) {
  if (text == null || text === '') return <>{children}</>;
  return (
    <Tooltip tapToOpen={false}>
      <TooltipTrigger asChild onFocus={(e) => e.preventDefault()}>
        {children}
      </TooltipTrigger>
      <TooltipContent side={side} className='max-w-64 leading-relaxed'>
        {text}
      </TooltipContent>
    </Tooltip>
  );
}
