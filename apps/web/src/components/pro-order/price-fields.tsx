import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@hoko/ui';
import { t } from '@/i18n';
import { tNodes } from '@/i18n/trans';
import { FieldLabel } from './field-label';
import {
  PRICE_INPUT_RE,
  PRICE_MODE_LABEL,
  PRICE_MODES,
  type PriceMode,
} from './use-pro-order-form';

export function PriceFields({
  usesPriceOption,
  settleCcy,
  priceMode,
  onPriceModeChange,
  priceStr,
  onCustomPriceChange,
  placeholder,
  perLotUsdText,
  ivText,
  marketTtlMinutes,
  askDepth,
  takenAtTrigger,
  selectClassName,
}: {
  usesPriceOption: boolean;
  settleCcy: string;
  priceMode: PriceMode;
  onPriceModeChange: (mode: PriceMode) => void;
  priceStr: string;
  onCustomPriceChange: (v: string) => void;
  placeholder: string;
  perLotUsdText: string;
  ivText: string;
  marketTtlMinutes?: number;
  askDepth?: { availableLots: string; orderLots: string; short: boolean };
  takenAtTrigger?: boolean;
  selectClassName: string;
}) {
  if (!usesPriceOption)
    return (
      <div className='rounded-lg border border-input bg-muted/40 px-3 py-2 text-[11px] leading-relaxed'>
        <div className='flex flex-wrap items-baseline gap-x-3 gap-y-1'>
          <span className='text-muted-foreground'>{t('order-best-ask')}</span>
          <span className='font-mono font-semibold text-sm'>
            {priceStr || '—'} {settleCcy}
          </span>
          <span className='font-mono text-faint'>
            {tNodes('order-perlotusdtext-contract', { perLotUsdText })}
          </span>
          <span className='font-mono text-faint'>IV {ivText}</span>
        </div>
        {askDepth && (
          <div className='mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-1'>
            <span className='text-muted-foreground'>
              {t('order-size-best-ask')}
            </span>
            <span className='font-mono text-faint'>
              {tNodes('order-v0-contract-v1-ordered', {
                v0: askDepth.availableLots,
                v1: askDepth.orderLots,
              })}
            </span>
            {askDepth.short && (
              <span className='text-warning'>
                {t('order-partially-fill-remainder-rests')}
              </span>
            )}
          </div>
        )}
        <div className='mt-1 text-faint'>
          {tNodes('order-placed-best-market-price-available-ask', {
            v0:
              marketTtlMinutes !== undefined &&
              t('order-canceled-automatically-if-has-not-filled', {
                marketTtlMinutes,
              }),
          })}
        </div>
      </div>
    );

  return (
    <div>
      <FieldLabel
        required
        tip={
          <>
            {takenAtTrigger && (
              <p className='mb-1.5'>
                {t('order-trigger-orders-limit-price-taken-from')}
              </p>
            )}
            <p>{t('order-best-ask-best-bid-mark-price')}</p>
          </>
        }
      >
        {t('order-order-price-settleccy', { settleCcy })}
      </FieldLabel>
      <div className='flex items-center gap-2 rounded-md border border-input bg-card px-2 py-1.5 focus-within:border-primary hover:border-primary'>
        <Select
          value={priceMode}
          onValueChange={(v) => {
            const mode = v as PriceMode;
            if (mode === 'custom') onCustomPriceChange(priceStr || '');
            onPriceModeChange(mode);
          }}
        >
          <SelectTrigger
            className={`${selectClassName} font-semibold text-primary`}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {PRICE_MODES.map((m) => (
              <SelectItem key={m} value={m}>
                {t(PRICE_MODE_LABEL[m])}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <input
          type='text'
          inputMode='decimal'
          value={priceStr}
          readOnly={priceMode !== 'custom'}
          placeholder={placeholder}
          onChange={(e) => {
            if (PRICE_INPUT_RE.test(e.target.value))
              onCustomPriceChange(e.target.value);
          }}
          className='w-full bg-transparent text-right font-mono font-semibold text-sm outline-none placeholder:font-normal placeholder:font-sans placeholder:text-faint placeholder:text-xs'
        />
      </div>
      <div className='mt-1.5 flex items-center justify-between gap-3 font-mono text-[11px] text-faint'>
        <span>{tNodes('order-perlotusdtext-contract', { perLotUsdText })}</span>
        <span>IV {ivText}</span>
      </div>
      {takenAtTrigger && (
        <div className='mt-1 text-[11px] text-faint'>
          {t('order-repriced-from-market-when-fires')}
        </div>
      )}
    </div>
  );
}
