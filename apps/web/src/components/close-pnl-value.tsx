import type { PositionCloseRow } from '@hoko/schemas';
import { useState } from 'react';
import { Hint } from '@/components/hint';
import {
  type RealizedPnlBreakdown,
  RealizedPnlHintBody,
  RealizedPnlSheet,
  realizedPnlBreakdown,
} from '@/components/realized-pnl';
import { t } from '@/i18n';
import { fmtCcyAmount, fmtSignedUsd, fmtUsd } from '@/lib/perp-format';

export function closePnlNote(r: PositionCloseRow): string | undefined {
  if (r.realizedPnlUsd === undefined) return undefined;
  if (!r.pnlCcy || r.realizedPnlCcy === undefined || !r.pnlUsdRate) {
    return undefined;
  }
  return t(
    r.closeKind === 'settlement'
      ? 'positions-converted-index-price-settlement-v0-original'
      : 'positions-converted-index-price-close-v0-original',
    {
      v0: fmtUsd(r.pnlUsdRate),
      v1: fmtCcyAmount(r.realizedPnlCcy, r.pnlCcy, { min: 4, max: 8 }),
    },
  );
}

export const REVIEW_PNL_DP = 5;

export const fmtBreakdownUsd = (v: string | number) =>
  fmtCcyAmount(v, 'USD', { min: 4, max: 8 });

export function closePnlBreakdown(
  r: PositionCloseRow,
): RealizedPnlBreakdown | undefined {
  if (r.realizedPnlUsd === undefined || r.feeUsd === undefined) {
    return undefined;
  }
  const fee = Number(r.feeUsd);
  return realizedPnlBreakdown({
    total: r.realizedPnlUsd,
    parts: {
      closingPnl: String(Number(r.realizedPnlUsd) + fee),
      fee: String(-fee),
      funding: '0',
    },
    epsilon: 0.00005,
    dropZeroFunding: true,
  });
}

export function ClosePnlValue({
  r,
  sheet = false,
}: {
  r: PositionCloseRow;
  sheet?: boolean;
}) {
  const [open, setOpen] = useState(false);
  if (r.realizedPnlUsd === undefined) return <>{t('positions-unattributed')}</>;
  const note = closePnlNote(r);
  const value = `${note ? '≈' : ''}${fmtSignedUsd(r.realizedPnlUsd, REVIEW_PNL_DP)}`;
  const breakdown = closePnlBreakdown(r);
  if (!breakdown) return note ? <Hint text={note}>{value}</Hint> : value;
  const fundingNote =
    r.marketType === 'perp'
      ? t('positions-funding-counted-on-position')
      : undefined;
  const notes = [fundingNote, note].filter((s): s is string => Boolean(s));
  const body = (
    <RealizedPnlHintBody breakdown={breakdown} format={fmtBreakdownUsd} />
  );
  if (sheet) {
    return (
      <>
        <button
          type='button'
          className='tap-area underline decoration-faint decoration-dotted underline-offset-4'
          onClick={() => setOpen(true)}
        >
          {value}
        </button>
        {open && (
          <RealizedPnlSheet
            breakdown={breakdown}
            format={fmtBreakdownUsd}
            notes={notes}
            onClose={() => setOpen(false)}
          />
        )}
      </>
    );
  }
  return (
    <Hint
      className='underline decoration-faint decoration-dotted underline-offset-4'
      text={
        notes.length ? (
          <span className='flex flex-col gap-2'>
            {body}
            {notes.map((s) => (
              <span key={s} className='font-sans text-[11px] text-faint'>
                {s}
              </span>
            ))}
          </span>
        ) : (
          body
        )
      }
    >
      {value}
    </Hint>
  );
}
