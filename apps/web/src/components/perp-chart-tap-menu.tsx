import { cn } from '@hoko/ui';
import type { ReactNode } from 'react';
import type { MessageKey } from '@/i18n';
import { t } from '@/i18n';
import type { PriceLevel } from '@/lib/chart-overlays';
import type { TapMenuItem } from '@/lib/vela/tap-menu';
import { ModalSheet } from './modal-sheet';
import { TpslPnlRows } from './perp-chart-tpsl-pnl';

const LABEL: Record<TapMenuItem, MessageKey> = {
  'close-all': 'perp-chart-menu-close-all',
  reverse: 'perp-chart-menu-reverse',
  'add-tp': 'perp-chart-menu-add-tp',
  'add-sl': 'perp-chart-menu-add-sl',
  'split-tp': 'perp-chart-menu-split-tp',
  'edit-tpsl': 'perp-chart-menu-edit-tpsl',
  'cancel-tpsl': 'perp-chart-menu-cancel-tpsl',
  'amend-plan': 'perp-chart-menu-amend-plan',
  'cancel-plan': 'perp-chart-menu-cancel-plan',
};

const DESTRUCTIVE: ReadonlySet<TapMenuItem> = new Set([
  'close-all',
  'cancel-tpsl',
  'cancel-plan',
]);

export function ChartTapMenu({
  title,
  items,
  level,
  info,
  tick,
  onPick,
  onClose,
}: {
  title: string;
  items: readonly TapMenuItem[];
  level?: PriceLevel | undefined;
  info?: ReactNode;
  tick: string | undefined;
  onPick: (item: TapMenuItem) => void;
  onClose: () => void;
}) {
  return (
    <ModalSheet onClose={onClose} dismissible className='md:w-100'>
      <div className='flex flex-col gap-3 p-4 pb-[max(1rem,env(safe-area-inset-bottom))] md:pb-4'>
        <div className='break-words pr-8 font-mono font-semibold text-sm'>
          {title}
        </div>
        {level?.est ? (
          <div className='rounded-md border border-border p-2.5 text-[11px]'>
            <TpslPnlRows level={level} tick={tick} />
          </div>
        ) : null}
        {info ? (
          <div className='max-h-[45dvh] overflow-y-auto rounded-md border border-border p-2.5 text-[11px]'>
            {info}
          </div>
        ) : null}
        {items.length ? (
          <div className='grid grid-cols-2 gap-2.5'>
            {items.map((it, i) => (
              <button
                key={it}
                type='button'
                onClick={() => onPick(it)}
                className={cn(
                  'rounded-lg border py-2.5 font-semibold text-sm',
                  DESTRUCTIVE.has(it)
                    ? 'border-destructive/60 text-destructive hover:bg-destructive/10'
                    : 'border-input hover:bg-secondary/60',
                  items.length % 2 === 1 &&
                    i === items.length - 1 &&
                    'col-span-2',
                )}
              >
                {t(LABEL[it])}
              </button>
            ))}
          </div>
        ) : null}
      </div>
    </ModalSheet>
  );
}
