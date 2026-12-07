import type { ExchangeId, PerpPlanOrder } from '@hoko/schemas';
import { displaySymbol } from '@hoko/schemas';
import { useState } from 'react';
import { ModalSheet } from '@/components/modal-sheet';
import { t } from '@/i18n';
import { tNodes } from '@/i18n/trans';
import { snapToStep } from '@/lib/grid';
import {
  decStr,
  parsePerpSymbol,
  planTriggerPriceStr,
} from '@/lib/perp-format';
import { useAmendPerpPlanOrder, usePerpInstrument } from '@/lib/perp-orders';
import { decimalsOf } from '@/lib/price-format';

function NumField({
  label,
  value,
  onChange,
  unit,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  unit?: string;
}) {
  return (
    <label className='flex items-center justify-between rounded-md border border-input bg-background px-3 py-2 text-xs focus-within:border-primary'>
      <span className='text-muted-foreground'>{label}</span>
      <span className='flex items-center gap-1 font-mono'>
        <input
          inputMode='decimal'
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className='w-28 bg-transparent text-right outline-none'
        />
        {unit ? <span className='text-faint'>{unit}</span> : null}
      </span>
    </label>
  );
}

export function AmendPlanOrderDialog({
  order: o,
  exchange,
  initialTrigger,
  initialPrice,
  onAmended,
  onClose,
}: {
  order: PerpPlanOrder & { accountId: string };
  exchange: ExchangeId;
  initialTrigger?: string;
  initialPrice?: string;
  onAmended?: (sent: { triggerPrice?: string }) => void;
  onClose: () => void;
}) {
  const { base } = parsePerpSymbol(o.symbol);
  const amend = useAmendPerpPlanOrder();
  const instQ = usePerpInstrument(exchange, o.symbol);
  const tickSize = Number(instQ.data?.tickSize) || 0;
  const lotSize = Number(instQ.data?.lotSize) || 0;
  const priceDp = decimalsOf(instQ.data?.tickSize);
  const qtyDp = decimalsOf(instQ.data?.lotSize);
  const isLimit = o.execution === 'limit';

  const [trigger, setTrigger] = useState(initialTrigger ?? o.triggerPrice);
  const [price, setPrice] = useState(initialPrice ?? o.price ?? '');
  const [qty, setQty] = useState(o.quantity);

  const snapPx = (v: string) => {
    const n = Number(v);
    return n > 0 && tickSize > 0 ? snapToStep(n, tickSize, priceDp) : n;
  };
  const triggerNum = Number(trigger);
  const snappedPrice = snapPx(price);
  const qtyNum = Number(qty);
  const snappedQty =
    qtyNum > 0 && lotSize > 0 ? snapToStep(qtyNum, lotSize, qtyDp) : qtyNum;

  const changedTrigger =
    triggerNum > 0 && triggerNum !== Number(o.triggerPrice);
  const changedPrice =
    isLimit && snappedPrice > 0 && snappedPrice !== Number(o.price ?? 0);
  const changedQty = snappedQty > 0 && snappedQty !== Number(o.quantity);
  const invalid = !changedTrigger && !changedPrice && !changedQty;
  const dirty =
    trigger !== o.triggerPrice ||
    price !== (o.price ?? '') ||
    qty !== o.quantity;

  const submit = () => {
    if (invalid) return;
    amend.mutate(
      {
        exchange,
        accountId: o.accountId,
        symbol: o.symbol,
        planOrderId: o.planOrderId,
        ...(changedTrigger
          ? { triggerPrice: planTriggerPriceStr(trigger, priceDp) }
          : {}),
        ...(changedPrice ? { price: decStr(snappedPrice, priceDp || 8) } : {}),
        ...(changedQty ? { quantity: decStr(snappedQty, qtyDp || 8) } : {}),
      },
      {
        onSuccess: () => {
          onAmended?.(
            changedTrigger
              ? { triggerPrice: planTriggerPriceStr(trigger, priceDp) }
              : {},
          );
          onClose();
        },
      },
    );
  };

  return (
    <ModalSheet
      onClose={onClose}
      closable={!amend.isPending}
      className='md:w-96'
    >
      <div className='flex flex-col gap-3 p-4 pb-[max(1rem,env(safe-area-inset-bottom))] md:pb-4'>
        <div className='font-semibold text-sm'>
          {tNodes('perp-amend-trigger-order-v0', {
            v0: displaySymbol(o.symbol),
          })}
        </div>
        <div className='text-[11px] text-muted-foreground leading-relaxed'>
          {tNodes('perp-amends-same-order-id-does-not', {
            v0: <b>{t('perp-new-trigger-price-relative-current-price')}</b>,
            v1: o.reduceOnly
              ? t('perp-reduce-only-protective-order-keeps-resting')
              : null,
          })}
        </div>

        <NumField
          label={t('positions-trigger-price')}
          value={trigger}
          onChange={setTrigger}
        />
        {isLimit ? (
          <NumField
            label={t('perp-order-price-after-trigger')}
            value={price}
            onChange={setPrice}
          />
        ) : (
          <div className='text-[11px] text-faint'>
            {t('perp-executes-market-after-trigger-so-there')}
          </div>
        )}
        <NumField
          label={t('order-quantity')}
          value={qty}
          onChange={setQty}
          unit={base}
        />

        {tickSize > 0 || lotSize > 0 ? (
          <div className='text-[11px] text-faint'>
            {tNodes('perp-tick-size-v0-v1', {
              v0: instQ.data?.tickSize,
              v1:
                lotSize > 0
                  ? t('perp-size-step-lotsize-base', {
                      lotSize: instQ.data?.lotSize,
                      base,
                    })
                  : '',
            })}
          </div>
        ) : null}
        {invalid && dirty ? (
          <div className='text-[11px] text-warning leading-relaxed'>
            {t('perp-once-snapped-contracts-steps-everything-matches')}
          </div>
        ) : null}

        <button
          type='button'
          onClick={submit}
          disabled={invalid || amend.isPending}
          className='disabled:disabled-skin rounded-md bg-primary py-2.5 font-bold text-[13px] text-primary-foreground transition-[filter] hover:brightness-110'
        >
          {amend.isPending
            ? t('auth-submitting')
            : invalid
              ? dirty
                ? t('perp-same-current-order')
                : t('perp-nothing-changed')
              : t('tpsl-amend')}
        </button>
      </div>
    </ModalSheet>
  );
}
