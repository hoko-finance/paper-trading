import {
  cn,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@hoko/ui';
import { ArrowDownUp } from 'lucide-react';

const CONTROL_BOX = 'h-7 pointer-coarse:min-h-7 rounded-md border px-2 text-xs';

export function MarketsExchangeSelect<T extends string>({
  value,
  options,
  labelOf,
  onChange,
  ariaLabel,
}: {
  value: T;
  options: readonly T[];
  labelOf: (v: T) => string;
  onChange: (v: string) => void;
  ariaLabel: string;
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger
        aria-label={ariaLabel}
        className={cn(CONTROL_BOX, 'w-27 gap-1 py-0')}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((ex) => (
          <SelectItem key={ex} value={ex} className='text-xs'>
            {labelOf(ex)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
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
