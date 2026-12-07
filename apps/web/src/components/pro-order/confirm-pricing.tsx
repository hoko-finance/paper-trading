import type { ProTimeInForce } from '@hoko/schemas';
import { t } from '@/i18n';
import {
  PRICE_MODE_LABEL,
  type PriceMode,
  priceTakenAtTrigger,
} from './use-pro-order-form';

export type ConfirmPricingForm = {
  isMarket: boolean;
  isAdvanced: boolean;
  isPlan: boolean;
  usesPriceOption: boolean;
  priceMode: PriceMode;
  timeInForce: Exclude<ProTimeInForce, 'gtc'>;
  effectiveTtlForDisplay: number | undefined;
};

function showsStalePrice(form: ConfirmPricingForm): boolean {
  return priceTakenAtTrigger(form) && form.usesPriceOption;
}

export function ConfirmPriceValue({
  form,
  priceStr,
  settleCcy,
  perLotUsdText,
}: {
  form: ConfirmPricingForm;
  priceStr: string;
  settleCcy: string;
  perLotUsdText?: string;
}) {
  const stale = showsStalePrice(form);
  return (
    <>
      {form.usesPriceOption
        ? stale
          ? t('option-limit-pricemode-now-pricestr-settleccy', {
              priceMode: t(PRICE_MODE_LABEL[form.priceMode]),
              priceStr,
              settleCcy,
            })
          : t('option-limit-pricemode-pricestr-settleccy', {
              priceMode: t(PRICE_MODE_LABEL[form.priceMode]),
              priceStr,
              settleCcy,
            })
        : t('option-market-limit-ask-pricestr-settleccy', {
            priceStr,
            settleCcy,
          })}
      {perLotUsdText !== undefined &&
        t('option-v0-contract-v1', {
          v0: perLotUsdText,
          v1: stale ? t('option-estimated-from-current-market-paren') : '',
        })}
    </>
  );
}

export function ConfirmCostCaveat({ form }: { form: ConfirmPricingForm }) {
  const label = showsStalePrice(form)
    ? t('option-estimated-from-current-market')
    : undefined;
  if (label === undefined) return null;
  return (
    <span className='ml-1 font-normal font-sans text-[11px] text-faint'>
      {label}
    </span>
  );
}

export function ConfirmExecutionNote({
  form,
  priceStr,
  settleCcy,
}: {
  form: ConfirmPricingForm;
  priceStr: string;
  settleCcy: string;
}) {
  return (
    <div className='text-[11px] text-faint leading-relaxed'>
      {form.isMarket &&
        t('option-placed-best-market-price-available-ask', {
          priceStr,
          settleCcy,
          v2:
            form.effectiveTtlForDisplay !== undefined
              ? t(
                  'option-canceled-automatically-if-unfilled-after-effectivettlfordisplay',
                  {
                    effectiveTtlForDisplay: form.effectiveTtlForDisplay,
                  },
                )
              : '',
        })}
      {form.isAdvanced &&
        form.timeInForce === 'ioc' &&
        t('option-fills-whatever-can-right-away-rest')}
      {form.isAdvanced &&
        form.timeInForce === 'fok' &&
        t('option-voided-full-unless-whole-order-fills')}
      {form.isAdvanced &&
        form.timeInForce === 'postOnly' &&
        t('option-adds-liquidity-only-if-would-fill')}
      {showsStalePrice(form) && t('option-when-fires-limit-price-taken-from')}
    </div>
  );
}
