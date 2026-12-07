import { cn } from '@hoko/ui';
import { Fragment } from 'react';
import { ModalSheet } from '@/components/modal-sheet';
import { t } from '@/i18n';

export interface RealizedPnlRow {
  label: string;
  value: string | number;
  display?: string;
}

export interface RealizedPnlBreakdown {
  rows: RealizedPnlRow[];
  equation: string;
}

export interface RealizedPnlParts {
  closingPnl: string;
  funding: string;
  fee: string;
}

export function realizedPnlBreakdown({
  total,
  parts,
  epsilon,
  dropZeroFunding,
}: {
  total: string | number | undefined;
  parts: RealizedPnlParts | undefined;
  epsilon: number;
  dropZeroFunding?: boolean;
}): RealizedPnlBreakdown | undefined {
  if (total === undefined || !parts) return undefined;
  const n = (v: string) => Number(v) || 0;
  const funding = n(parts.funding);
  const rest = Number(total) - (n(parts.closingPnl) + funding + n(parts.fee));
  const hideFunding = dropZeroFunding === true && funding === 0;
  return {
    rows: [
      { label: t('positions-realized-pnl'), value: total },
      { label: t('perp-closed-pnl'), value: parts.closingPnl },
      ...(hideFunding
        ? []
        : [
            {
              label: t('perp-funding'),
              value: parts.funding,
            } as RealizedPnlRow,
          ]),
      { label: t('order-fee'), value: parts.fee },
      ...(Math.abs(rest) >= epsilon
        ? [{ label: t('perp-other'), value: rest } as RealizedPnlRow]
        : []),
    ],
    equation: hideFunding
      ? t('perp-realized-pnl-closed-pnl-fees')
      : t('perp-realized-pnl-closed-pnl'),
  };
}

export function realizedRowTone(v: string | number): string {
  return Number(v) > 0 ? 'text-up' : Number(v) < 0 ? 'text-down' : '';
}

export type RealizedPnlFormat = (v: string | number) => string;

export function RealizedPnlHintBody({
  breakdown,
  format,
}: {
  breakdown: RealizedPnlBreakdown;
  format: RealizedPnlFormat;
}) {
  return (
    <span className='flex flex-col gap-2 font-sans text-[11px]'>
      <span className='grid grid-cols-[auto_auto] gap-x-6 gap-y-1'>
        {breakdown.rows.map((r) => (
          <Fragment key={r.label}>
            <span className='text-faint'>{r.label}</span>
            <span
              className={cn(
                'text-right font-mono',
                r.display === undefined
                  ? realizedRowTone(r.value)
                  : 'text-faint',
              )}
            >
              {r.display ?? format(r.value)}
            </span>
          </Fragment>
        ))}
      </span>
      <span className='border-input border-t pt-2 text-faint'>
        {breakdown.equation}
      </span>
    </span>
  );
}

export function RealizedPnlSheet({
  breakdown,
  format,
  notes,
  onClose,
}: {
  breakdown: RealizedPnlBreakdown;
  format: RealizedPnlFormat;
  notes?: readonly string[];
  onClose: () => void;
}) {
  return (
    <ModalSheet onClose={onClose} className='md:w-100'>
      <div className='flex flex-col gap-4 p-4 pb-[max(1rem,env(safe-area-inset-bottom))] md:pb-4'>
        <div className='flex flex-col gap-1'>
          <div className='font-semibold text-base'>
            {t('positions-realized-pnl')}
          </div>
          <div className='text-[11px] text-muted-foreground'>
            {breakdown.equation}
          </div>
        </div>
        <div className='flex flex-col'>
          {breakdown.rows.map((r) => (
            <div
              key={r.label}
              className='flex items-center justify-between gap-4 py-2.5 text-sm'
            >
              <span className='text-muted-foreground'>{r.label}</span>
              <span
                className={cn(
                  'font-mono',
                  r.display === undefined
                    ? realizedRowTone(r.value)
                    : 'text-faint',
                )}
              >
                {r.display ?? format(r.value)}
              </span>
            </div>
          ))}
        </div>
        {notes?.length ? (
          <div className='flex flex-col gap-1 text-[11px] text-muted-foreground'>
            {notes.map((s) => (
              <span key={s}>{s}</span>
            ))}
          </div>
        ) : null}
      </div>
    </ModalSheet>
  );
}
