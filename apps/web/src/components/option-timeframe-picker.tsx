import {
  type ChartInterval,
  chartIntervalMs,
  type ExchangeId,
  type OptionCandlePriceType,
  optionCandleIntervals,
} from '@hoko/schemas';
import { cn } from '@hoko/ui';
import { Check, ChevronDown, Pencil } from 'lucide-react';
import { useState } from 'react';
import { t } from '@/i18n';
import { useOptionPinnedTimeframes, useUiStore } from '@/stores/ui';
import { MODAL_BODY, ModalSheet } from './modal-sheet';
import { timeframeLabel } from './perp-timeframe-picker';

export function optionChartIntervals(
  exchange: ExchangeId,
  basis: OptionCandlePriceType,
): ChartInterval[] {
  return optionCandleIntervals(exchange, basis).filter((i) => i !== '3M');
}

export function resolveOptionInterval(
  stored: string,
  list: readonly ChartInterval[],
): ChartInterval {
  const hit = list.find((i) => i === stored);
  if (hit) return hit;
  const want =
    stored in chartIntervalMs
      ? chartIntervalMs[stored as ChartInterval]
      : chartIntervalMs['1H'];
  let best: ChartInterval | undefined;
  for (const i of list) if (chartIntervalMs[i] <= want) best = i;
  return best ?? list[0] ?? '1H';
}

export function OptionTimeframePicker({
  value,
  onChange,
  intervals,
}: {
  value: ChartInterval;
  onChange: (tf: ChartInterval) => void;
  intervals: readonly ChartInterval[];
}) {
  const storedPins = useOptionPinnedTimeframes();
  const shownPins = storedPins.filter((tf) => intervals.includes(tf));
  const pinned = shownPins.length ? shownPins : intervals.slice(0, 4);
  const setPinned = useUiStore((s) => s.setOptionPinnedTimeframes);
  const [sheet, setSheet] = useState(false);
  const [editing, setEditing] = useState(false);
  const offRow = !pinned.includes(value);

  const close = () => {
    setSheet(false);
    setEditing(false);
  };
  const pick = (tf: ChartInterval) => {
    onChange(tf);
    close();
  };
  const togglePin = (tf: ChartInterval) => {
    const on = pinned.includes(tf);
    if (on && pinned.length === 1) return;
    const base = shownPins.length ? storedPins : [...storedPins, ...pinned];
    const next = on ? base.filter((x) => x !== tf) : [...base, tf];
    setPinned([...new Set(next)]);
  };

  const flat = (active: boolean) =>
    cn(
      'tap-h shrink-0 whitespace-nowrap rounded-full px-2.5 py-1 text-[13px]',
      active
        ? 'bg-secondary font-semibold text-foreground'
        : 'text-muted-foreground hover:text-foreground',
    );
  const cell = (active: boolean) =>
    cn(
      'tap-h flex items-center justify-center gap-1 rounded-md border py-2 text-sm',
      active
        ? 'border-foreground font-semibold text-foreground'
        : 'border-transparent bg-secondary text-muted-foreground',
    );

  return (
    <>
      <div className='flex min-w-0 items-center gap-0.5'>
        {pinned.map((tf) => (
          <button
            key={tf}
            type='button'
            aria-pressed={value === tf}
            onClick={() => onChange(tf)}
            className={flat(value === tf)}
          >
            {timeframeLabel(tf)}
          </button>
        ))}
        <button
          type='button'
          aria-haspopup='dialog'
          aria-expanded={sheet}
          onClick={() => setSheet(true)}
          className={cn(flat(offRow), 'flex items-center gap-0.5')}
        >
          {offRow ? timeframeLabel(value) : t('option-tf-more')}
          <ChevronDown size={12} />
        </button>
      </div>
      {sheet && (
        <ModalSheet onClose={close} className='md:w-105'>
          <div className={MODAL_BODY}>
            <h3 className='font-semibold text-base'>{t('option-tf-pinned')}</h3>
            <div className='mt-3 grid grid-cols-4 gap-2'>
              {pinned.map((tf) => (
                <button
                  key={tf}
                  type='button'
                  onClick={() => pick(tf)}
                  className={cell(value === tf)}
                >
                  {timeframeLabel(tf)}
                </button>
              ))}
            </div>
            <div className='mt-5 flex items-center justify-between'>
              <h3 className='font-semibold text-base'>{t('option-tf-all')}</h3>
              <button
                type='button'
                onClick={() => setEditing((v) => !v)}
                className='tap-h flex items-center gap-1 text-muted-foreground text-sm hover:text-foreground'
              >
                {editing ? (
                  t('option-tf-done')
                ) : (
                  <>
                    {t('option-tf-edit')}
                    <Pencil size={14} />
                  </>
                )}
              </button>
            </div>
            {editing && (
              <p className='mt-1 text-faint text-xs'>
                {t('option-tf-edit-hint')}
              </p>
            )}
            <div className='mt-3 grid grid-cols-4 gap-2'>
              {intervals.map((tf) => {
                const on = pinned.includes(tf);
                return editing ? (
                  <button
                    key={tf}
                    type='button'
                    aria-pressed={on}
                    onClick={() => togglePin(tf)}
                    className={cell(on)}
                  >
                    {on && <Check size={14} />}
                    {timeframeLabel(tf)}
                  </button>
                ) : (
                  <button
                    key={tf}
                    type='button'
                    onClick={() => pick(tf)}
                    className={cell(value === tf)}
                  >
                    {timeframeLabel(tf)}
                  </button>
                );
              })}
            </div>
          </div>
        </ModalSheet>
      )}
    </>
  );
}
