import { enUS, zhCN } from 'date-fns/locale';
import { ChevronDown } from 'lucide-react';
import type { ComponentProps } from 'react';
import { DayPicker } from 'react-day-picker';
import { cn } from '../lib/utils';

function Chevron({
  orientation = 'left',
  className,
}: {
  orientation?: 'up' | 'down' | 'left' | 'right';
  className?: string;
}) {
  const rot = {
    down: '',
    up: 'rotate-180',
    left: 'rotate-90',
    right: '-rotate-90',
  }[orientation];
  return <ChevronDown size={16} className={cn(rot, className)} />;
}

export function Calendar({
  className,
  classNames,
  showOutsideDays = true,
  uiLang = 'zh',
  ...props
}: ComponentProps<typeof DayPicker> & {
  uiLang?: 'zh' | 'en';
}) {
  return (
    <DayPicker
      locale={uiLang === 'en' ? enUS : zhCN}
      showOutsideDays={showOutsideDays}
      className={cn('select-none', className)}
      classNames={{
        root: 'relative',
        months: 'flex flex-col',
        month: 'space-y-2',
        month_caption: 'flex h-8 items-center justify-center',
        caption_label: 'text-[13px] font-semibold text-foreground',
        nav: 'absolute inset-x-0 top-0 flex h-8 items-center justify-between px-0.5',
        button_previous:
          'inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-secondary hover:text-primary disabled:pointer-events-none disabled:opacity-30',
        button_next:
          'inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-secondary hover:text-primary disabled:pointer-events-none disabled:opacity-30',
        month_grid: 'w-full border-collapse',
        weekdays: 'flex',
        weekday: 'w-9 text-[11px] font-normal text-muted-foreground',
        week: 'mt-1 flex w-full',
        day: 'h-9 w-9 p-0 text-center text-[13px]',
        day_button:
          'inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-md font-mono text-foreground hover:bg-secondary hover:text-primary focus:ring-1 focus:ring-ring/50 focus:outline-none',
        today: '[&>button]:border [&>button]:border-primary/40',
        selected:
          '[&>button]:bg-primary [&>button]:font-semibold [&>button]:text-primary-foreground [&>button]:hover:bg-primary [&>button]:hover:text-primary-foreground',
        range_middle:
          '[&>button]:bg-primary/15! [&>button]:font-normal! [&>button]:text-foreground! [&>button]:hover:bg-primary/25!',
        outside: 'text-faint/60',
        disabled:
          '[&>button]:cursor-not-allowed [&>button]:text-faint/40 [&>button]:hover:bg-transparent [&>button]:hover:text-faint/40',
        hidden: 'invisible',
        ...classNames,
      }}
      components={{ Chevron }}
      {...props}
    />
  );
}
