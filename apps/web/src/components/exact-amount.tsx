import { cn, Tooltip, TooltipContent, TooltipTrigger } from '@hoko/ui';

export function ExactAmount({
  display,
  exact,
  className,
}: {
  display: string;
  exact: string;
  className?: string;
}) {
  if (display === exact) return <span className={className}>{display}</span>;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type='button'
          className={cn(
            'cursor-help underline decoration-current/40 decoration-dotted underline-offset-4',
            className,
          )}
        >
          {display}
        </button>
      </TooltipTrigger>
      <TooltipContent side='top' className='font-mono'>
        {exact}
      </TooltipContent>
    </Tooltip>
  );
}
