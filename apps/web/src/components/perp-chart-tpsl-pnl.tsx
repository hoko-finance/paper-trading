import { cn } from '@hoko/ui';
import { type ReactNode, useState } from 'react';
import { createPortal } from 'react-dom';
import { t } from '@/i18n';
import type { PriceLevel } from '@/lib/chart-overlays';
import { ladderPreviewText } from '@/lib/ladder-preview';
import { fmtSignedUsd } from '@/lib/perp-format';
import { fmtPrice } from '@/lib/price-format';
import { truncFixed } from '@/lib/truncate';
import type { LabelAnchor } from '@/lib/vela/perp-vela-chart';

export function useChartTpslPnl(
  protection: readonly PriceLevel[],
  tick: string | undefined,
): {
  hover: (key: string | undefined, anchor?: LabelAnchor) => void;
  popover: ReactNode;
} {
  const [shown, setShown] = useState<{
    key: string;
    anchor: LabelAnchor;
  } | null>(null);
  const level = shown
    ? protection.find((l) => l.key === shown.key && l.est)
    : undefined;

  const has = (key: string) => protection.some((l) => l.key === key && l.est);
  const hover = (key: string | undefined, anchor?: LabelAnchor) =>
    setShown((s) => {
      if (!key || !anchor || !has(key)) return s === null ? s : null;
      return s?.key === key ? s : { key, anchor };
    });

  const popover =
    shown && level?.est
      ? createPortal(
          <TpslPnlCard level={level} anchor={shown.anchor} tick={tick} />,
          document.body,
        )
      : null;
  return { hover, popover };
}

function TpslPnlCard({
  level,
  anchor,
  tick,
}: {
  level: PriceLevel;
  anchor: LabelAnchor;
  tick: string | undefined;
}) {
  if (!level.est) return null;
  return (
    <PriceTagPopover anchor={anchor}>
      <TpslPnlRows level={level} tick={tick} />
    </PriceTagPopover>
  );
}

export function PriceTagPopover({
  anchor,
  children,
}: {
  anchor: LabelAnchor;
  children: ReactNode;
}) {
  const below = anchor.top < 140;
  return (
    <div
      role='tooltip'
      className='pointer-events-none fixed z-50 w-64 rounded-md border border-border bg-popover p-2.5 text-[11px] text-popover-foreground shadow-lg'
      style={{
        right: Math.max(8, window.innerWidth - anchor.right),
        ...(below
          ? { top: anchor.bottom + 6 }
          : { bottom: window.innerHeight - anchor.top + 6 }),
      }}
    >
      {children}
    </div>
  );
}

export function EstRow({
  label,
  value,
  strong = false,
  tone = false,
}: {
  label: string;
  value: number;
  strong?: boolean;
  tone?: boolean;
}) {
  return (
    <div className='flex items-baseline justify-between gap-6'>
      <span className='text-muted-foreground'>{label}</span>
      <span
        className={cn(
          'font-mono',
          strong && 'font-semibold',
          tone && (value > 0 ? 'text-up' : value < 0 ? 'text-down' : ''),
        )}
      >
        {fmtSignedUsd(value)}
      </span>
    </div>
  );
}

export function feeRateText(rate: number): string {
  return `${truncFixed(rate * 100, 3)}%`;
}

export function TpslPnlRows({
  level,
  tick,
}: {
  level: PriceLevel;
  tick: string | undefined;
}) {
  const est = level.est;
  if (!est) return null;
  const rate = feeRateText(est.feeRate);
  return (
    <>
      <div className='mb-1.5 font-medium'>
        {t('perp-chart-tpsl-pnl-title', {
          price: fmtPrice(level.price, tick),
        })}
      </div>
      <div className='flex flex-col gap-1'>
        <EstRow label={t('perp-chart-tpsl-pnl-gross')} value={est.gross} tone />
        <EstRow
          label={t('perp-chart-tpsl-pnl-fee', { rate })}
          value={-est.fee}
        />
        <EstRow
          label={t('perp-chart-tpsl-pnl-net')}
          value={est.net}
          strong
          tone
        />
      </div>
      <div className='mt-1.5 text-[10px] text-faint leading-snug'>
        {est.feeDefault ? `${t('perp-chart-tpsl-pnl-default-fee')} ` : ''}
        {t('perp-chart-tpsl-pnl-slippage')}
      </div>
      {level.ladderNext ? (
        <div className='mt-1.5 border-border border-t pt-1.5 text-warning leading-snug'>
          {ladderPreviewText(level.ladderNext, tick)}
        </div>
      ) : null}
    </>
  );
}
