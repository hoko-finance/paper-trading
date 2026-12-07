import type { EntryTriggerSource } from '@hoko/schemas';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@hoko/ui';
import { TriggerSourceSelect } from '@/components/trigger-source-select';
import { t } from '@/i18n';
import { tNodes } from '@/i18n/trans';
import { planTriggerSources } from '@/lib/trigger-source-labels';
import { PLAN_PRICE_MODES, type PlanPriceMode } from './use-pro-order-form';

export const TRIGGER_SOURCES = planTriggerSources();
const SOURCE_OPTIONS = TRIGGER_SOURCES.map((s) => ({
  value: s.id,
  label: s.label,
  tip: s.tip,
}));

const PLAN_PRICE_LABEL: Record<PlanPriceMode, () => string> = {
  ask: () => t('order-best-ask-price'),
  bid: () => t('order-best-bid-price'),
  mark: () => t('order-mark-price'),
};
export const planPriceLabel = (m: PlanPriceMode): string =>
  PLAN_PRICE_LABEL[m]();

const PLAN_PRICE_NOTE: Record<PlanPriceMode, () => string> = {
  ask: () => t('order-places-limit-order-best-ask-when'),
  bid: () => t('order-places-limit-order-best-bid-when'),
  mark: () => t('order-places-limit-order-options-mark-price'),
};

export function PlanTriggerFields({
  source,
  onSourceChange,
  price,
  onPriceChange,
  priceMode,
  onPriceModeChange,
  priceUnitLabel,
  placeholder,
  inputClassName,
  boxClassName,
  selectClassName,
}: {
  source: EntryTriggerSource;
  onSourceChange: (v: EntryTriggerSource) => void;
  price: string;
  onPriceChange: (v: string) => void;
  priceMode: PlanPriceMode;
  onPriceModeChange: (v: PlanPriceMode) => void;
  priceUnitLabel: string;
  placeholder: string;
  inputClassName: string;
  boxClassName: string;
  selectClassName: string;
}) {
  return (
    <div className='grid gap-4 md:grid-cols-2 lg:grid-cols-1'>
      <div>
        <div className='mb-1.5 text-[11px] text-muted-foreground'>
          {tNodes('order-trigger-condition-priceunitlabel', { priceUnitLabel })}
        </div>
        <div className={boxClassName}>
          <TriggerSourceSelect
            value={source}
            options={SOURCE_OPTIONS}
            onChange={onSourceChange}
            ariaLabel={t('tpsl-trigger-price-source')}
            triggerClassName={`${selectClassName} font-semibold text-primary`}
          />
          <input
            type='text'
            inputMode='decimal'
            value={price}
            placeholder={placeholder}
            onChange={(e) => onPriceChange(e.target.value)}
            className={inputClassName}
          />
        </div>
      </div>

      <div>
        <div className='mb-1.5 text-[11px] text-muted-foreground'>
          {t('order-execution-price')}
        </div>
        <Select
          value={priceMode}
          onValueChange={(v) => onPriceModeChange(v as PlanPriceMode)}
        >
          <SelectTrigger className='h-12 w-full'>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {PLAN_PRICE_MODES.map((m) => (
              <SelectItem key={m} value={m}>
                {PLAN_PRICE_LABEL[m]()}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className='mt-1.5 text-[11px] text-faint leading-relaxed'>
          {PLAN_PRICE_NOTE[priceMode]()}
        </div>
      </div>
    </div>
  );
}
