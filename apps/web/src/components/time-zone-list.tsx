import type { DisplayTimeZone } from '@hoko/schemas';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  cn,
} from '@hoko/ui';
import { Check } from 'lucide-react';
import { useEffect, useMemo, useRef } from 'react';
import { t } from '@/i18n';
import { resolveTimeZone } from '@/lib/display-time';
import {
  alertTimeZoneOptions,
  type TimeZoneOption,
  timeZoneOptions,
} from '@/lib/time-zone-options';
import {
  updateDisplayTimeZone,
  useDisplayTimeZoneChoice,
} from '@/stores/display-prefs';

export function TimeZoneList({
  onPicked,
  value,
  onPick,
  className,
}: {
  onPicked?: () => void;
  value?: string;
  onPick?: (zone: string) => void;
  className?: string;
}) {
  const display = useDisplayTimeZoneChoice();
  const current: DisplayTimeZone | string = onPick
    ? (value ?? display)
    : display;
  const picking = onPick !== undefined;
  const options: TimeZoneOption<string>[] = useMemo(
    () => (picking ? alertTimeZoneOptions() : timeZoneOptions()),
    [picking],
  );
  const fixed = options.slice(0, 3);
  const named = options.slice(3);
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = listRef.current?.querySelector('[data-current="true"]');
    el?.scrollIntoView({ block: 'center' });
  }, []);
  const itemValue = (o: (typeof options)[number]) => `${o.label} ${o.keywords}`;
  const currentOption = options.find((o) => o.value === current);
  const pick = (tz: string) => {
    if (onPick) onPick(resolveTimeZone(tz as DisplayTimeZone));
    else if (tz !== current) updateDisplayTimeZone(tz as DisplayTimeZone);
    onPicked?.();
  };
  const row = (o: (typeof options)[number]) => (
    <CommandItem
      key={o.value}
      value={itemValue(o)}
      data-current={o.value === current}
      onSelect={() => pick(o.value)}
      className='text-xs'
    >
      <Check
        className={cn(
          'size-3.5 shrink-0',
          o.value === current ? 'opacity-100' : 'opacity-0',
        )}
      />
      <span className='truncate'>{o.label}</span>
    </CommandItem>
  );
  return (
    <Command
      className={className}
      defaultValue={currentOption ? itemValue(currentOption) : undefined}
    >
      <CommandInput
        placeholder={t('shell-time-zone-search')}
        className='text-xs'
      />
      <CommandList ref={listRef} className='max-h-80'>
        <CommandEmpty className='py-4 text-center text-faint text-xs'>
          {t('shell-time-zone-empty')}
        </CommandEmpty>
        <CommandGroup>{fixed.map(row)}</CommandGroup>
        <CommandSeparator />
        <CommandGroup>{named.map(row)}</CommandGroup>
      </CommandList>
    </Command>
  );
}
