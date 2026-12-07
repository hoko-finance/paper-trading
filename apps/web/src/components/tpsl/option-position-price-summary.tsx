import type { OptionPanelPosition } from '@hoko/schemas';
import { Cell } from '@/components/activity-layout';
import { useOptionWholeContracts } from '@/hooks/use-option-market';
import { t } from '@/i18n';
import { fmtMarkPx, fmtPx } from '@/lib/option-format';
import { optionPositionQtyText } from '@/lib/option-position-close';

function useOptionSizeText(p: OptionPanelPosition): string {
  return optionPositionQtyText(
    p,
    undefined,
    useOptionWholeContracts(p.ref.exchange, p.ref.symbol),
  );
}

export function OptionPositionPriceSummary({
  position: p,
}: {
  position: OptionPanelPosition;
}) {
  const sizeText = useOptionSizeText(p);
  return (
    <div className='mt-2 mb-3 grid grid-cols-3 gap-2 rounded-md border border-input p-2.5'>
      <Cell label={t('positions-position-size')} value={sizeText} />
      <Cell label={t('perp-avg-entry-price')} value={fmtPx(p.entryPrice)} />
      <Cell label={t('positions-mark-price')} value={fmtMarkPx(p.markPrice)} />
    </div>
  );
}
