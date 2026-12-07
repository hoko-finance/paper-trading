import type { OptionPanelPosition } from '@hoko/schemas';
import { cn } from '@hoko/ui';
import { t } from '@/i18n';
import { truncFixed } from '@/lib/truncate';

export function OptionRatioHintBody({
  position: p,
  entryPremium,
  format,
}: {
  position: OptionPanelPosition;
  entryPremium: number;
  format: (v: string | number) => string;
}) {
  const ratio = Number(p.unrealizedPnlRatio);
  const fee = Number(p.realizedPnlParts?.fee);
  const net =
    p.side === 'long' &&
    Number.isFinite(ratio) &&
    p.unrealizedPnlRatio !== undefined &&
    Number.isFinite(fee) &&
    fee !== 0 &&
    entryPremium > 0
      ? ratio + fee / entryPremium
      : undefined;
  return (
    <span className='flex flex-col gap-2 font-sans text-[11px]'>
      <span>
        {p.side === 'long'
          ? t('option-roe-unrealized-pnl-entry-premium')
          : t('option-roe-comes-from-exchange-matches-figure')}
      </span>
      {net !== undefined && (
        <>
          <span className='grid grid-cols-[auto_auto] gap-x-6 gap-y-1 border-input border-t pt-2'>
            <span className='text-faint'>{t('perp-after-fees')}</span>
            <span
              className={cn(
                'text-right font-mono',
                net >= 0 ? 'text-up' : 'text-down',
              )}
            >
              {`${net >= 0 ? '+' : '-'}${truncFixed(Math.abs(net * 100), 2)}%`}
            </span>
            <span className='text-faint'>{t('positions-net-fees')}</span>
            <span className='text-right font-mono text-down'>
              {format(fee)}
            </span>
          </span>
          <span className='text-faint'>
            {t('perp-these-fees-actually-charged-opening-any')}
          </span>
        </>
      )}
    </span>
  );
}
