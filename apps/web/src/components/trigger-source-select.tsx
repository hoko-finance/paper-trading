import {
  cn,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@hoko/ui';
import { InfoTip } from '@/components/stat-row';

export interface TriggerSourceOption<T extends string> {
  value: T;
  label: string;
  tip?: string | undefined;
}

export function TriggerSourceSelect<T extends string>({
  value,
  options,
  onChange,
  disabled,
  ariaLabel,
  className,
  triggerClassName,
  itemClassName,
  contentAlign,
}: {
  value: T;
  options: TriggerSourceOption<T>[];
  onChange: (v: T) => void;
  disabled?: boolean;
  ariaLabel?: string;
  className?: string;
  triggerClassName?: string;
  itemClassName?: string;
  contentAlign?: 'start' | 'center' | 'end';
}) {
  const tip = options.find((o) => o.value === value)?.tip;
  return (
    <span className={cn('flex items-center gap-1', className)}>
      <Select
        value={value}
        onValueChange={(v) => onChange(v as T)}
        disabled={disabled}
      >
        <SelectTrigger aria-label={ariaLabel} className={triggerClassName}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent align={contentAlign}>
          {options.map((o) => (
            <SelectItem key={o.value} value={o.value} className={itemClassName}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {tip ? <InfoTip text={tip} adjacent /> : null}
    </span>
  );
}
