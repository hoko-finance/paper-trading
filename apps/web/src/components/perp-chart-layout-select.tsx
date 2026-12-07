import { cn, Popover, PopoverContent, PopoverTrigger, Switch } from '@hoko/ui';
import { useId, useState } from 'react';
import { ChartLayoutIcon } from '@/components/chart-layout-icon';
import { ActionHint } from '@/components/hint';
import { InfoTip } from '@/components/stat-row';
import { t } from '@/i18n';
import {
  CHART_GRIDS,
  type ChartGrid,
  type ChartGridDef,
} from '@/lib/vela/chart-grids';
import type { LayoutSync } from '@/lib/vela/chart-layout-sync';

const ROWS: readonly [number, readonly ChartGridDef[]][] = [
  1, 2, 3, 4, 5, 6,
].map((n) => [n, CHART_GRIDS.filter((g) => g.names.length === n)]);

export function ChartLayoutSelect({
  value,
  onChange,
  sync,
  onSyncChange,
}: {
  value: ChartGrid;
  onChange: (v: ChartGrid) => void;
  sync: LayoutSync;
  onSyncChange: (v: LayoutSync) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <ActionHint text={t('perp-chart-layout-hint')}>
        <PopoverTrigger asChild>
          <button
            type='button'
            aria-label={t('perp-chart-layout')}
            className='flex shrink-0 items-center rounded p-0.5 text-muted-foreground hover:text-foreground data-[state=open]:text-foreground'
          >
            <ChartLayoutIcon grid={value} className='size-3' />
          </button>
        </PopoverTrigger>
      </ActionHint>
      <PopoverContent align='end' className='w-auto p-2'>
        <ChartLayoutGrid
          value={value}
          onPick={(g) => {
            setOpen(false);
            if (g !== value) onChange(g);
          }}
        />
        <ChartLayoutSyncSection value={sync} onChange={onSyncChange} />
      </PopoverContent>
    </Popover>
  );
}

export function ChartLayoutGrid({
  value,
  onPick,
}: {
  value: ChartGrid;
  onPick: (v: ChartGrid) => void;
}) {
  return (
    <div className='flex flex-col gap-1'>
      {ROWS.map(([n, grids]) => (
        <div key={n} className='flex items-center gap-1'>
          <span className='w-3 shrink-0 text-center text-[11px] text-muted-foreground tabular-nums'>
            {n}
          </span>
          {grids.map((g) => (
            <button
              key={g.id}
              type='button'
              aria-label={t(g.label)}
              aria-pressed={g.id === value}
              onClick={() => onPick(g.id)}
              className={cn(
                'rounded p-1 text-muted-foreground hover:bg-secondary/60 hover:text-foreground',
                g.id === value && 'bg-secondary text-foreground',
              )}
            >
              <ChartLayoutIcon grid={g.id} className='size-5' />
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}

const SYNC_ROWS = [
  {
    key: 'crosshair',
    label: 'perp-chart-layout-sync-crosshair',
    help: 'perp-chart-layout-sync-crosshair-hint',
  },
  {
    key: 'dateRange',
    label: 'perp-chart-layout-sync-date-range',
    help: 'perp-chart-layout-sync-date-range-hint',
  },
] as const;

export function ChartLayoutSyncSection({
  value,
  onChange,
}: {
  value: LayoutSync;
  onChange: (v: LayoutSync) => void;
}) {
  const id = useId();
  return (
    <div className='mt-2 border-border border-t pt-2'>
      <div className='px-1 pb-1 font-medium text-[11px] text-muted-foreground uppercase tracking-wide'>
        {t('perp-chart-layout-sync')}
      </div>
      {SYNC_ROWS.map((row) => (
        <div
          key={row.key}
          className='flex items-center justify-between gap-4 px-1 py-1'
        >
          <div className='flex min-w-0 items-center gap-0.5'>
            <label htmlFor={`${id}-${row.key}`} className='min-w-0 text-xs'>
              {t(row.label)}
            </label>
            <InfoTip text={t(row.help)} adjacent />
          </div>
          <Switch
            id={`${id}-${row.key}`}
            size='sm'
            checked={value[row.key]}
            onCheckedChange={(on) => onChange({ ...value, [row.key]: on })}
          />
        </div>
      ))}
    </div>
  );
}
