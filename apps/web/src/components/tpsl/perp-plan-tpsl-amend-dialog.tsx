import type {
  AmendPerpPlanOrderTpslRequest,
  ExchangeId,
  PerpPlanOrder,
} from '@hoko/schemas';
import { displaySymbol } from '@hoko/schemas';
import { useState } from 'react';
import { ModalSheet } from '@/components/modal-sheet';
import { t } from '@/i18n';
import { tNodes } from '@/i18n/trans';
import { parsePerpSymbol } from '@/lib/perp-format';
import {
  useAmendPerpPlanOrderTpsl,
  usePerpInstrument,
} from '@/lib/perp-orders';
import { planTpslPatch } from '@/lib/perp-plan-tpsl-patch';
import { decimalsOf } from '@/lib/price-format';

function NumField({
  label,
  value,
  onChange,
  tone,
  unit,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  tone?: string;
  unit?: string;
}) {
  return (
    <label className='flex items-center justify-between rounded-md border border-input bg-background px-3 py-2 text-xs focus-within:border-primary'>
      <span className={tone ?? 'text-muted-foreground'}>{label}</span>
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

export function AmendPlanTpslDialog({
  order: o,
  exchange,
  initial,
  onAmended,
  onClose,
}: {
  order: PerpPlanOrder & { accountId: string };
  exchange: ExchangeId;
  initial?: { side: 'tp' | 'sl'; trigger: string };
  onAmended?: (sent: AmendPerpPlanOrderTpslRequest) => void;
  onClose: () => void;
}) {
  const { quote } = parsePerpSymbol(o.symbol);
  const amend = useAmendPerpPlanOrderTpsl();
  const instQ = usePerpInstrument(exchange, o.symbol);
  const tickSize = Number(instQ.data?.tickSize) || 0;
  const priceDp = decimalsOf(instQ.data?.tickSize);

  const [tp, setTp] = useState(
    initial?.side === 'tp' ? initial.trigger : (o.tpTriggerPrice ?? ''),
  );
  const [sl, setSl] = useState(
    initial?.side === 'sl' ? initial.trigger : (o.slTriggerPrice ?? ''),
  );
  const sourceLabel =
    o.triggerSource === 'mark'
      ? t('order-mark-price')
      : o.triggerSource === 'index'
        ? t('perp-index-price')
        : t('perp-last-price');

  const { invalid, dirty, req } = planTpslPatch({
    order: o,
    exchange,
    tp,
    sl,
    tickSize,
    priceDp,
  });

  const submit = () => {
    if (!req) return;
    amend
      .mutateAsync(req)
      .then(() => {
        onAmended?.(req);
        onClose();
      })
      .catch(() => {});
  };

  return (
    <ModalSheet
      onClose={onClose}
      closable={!amend.isPending}
      className='md:w-96'
    >
      <div className='flex flex-col gap-3 p-4 pb-[max(1rem,env(safe-area-inset-bottom))] md:pb-4'>
        <div className='font-semibold text-sm'>
          {tNodes('perp-amend-trigger-order-tp-sl-v0', {
            v0: displaySymbol(o.symbol),
          })}
        </div>
        <div className='text-[11px] text-muted-foreground leading-relaxed'>
          {t('perp-these-two-protective-legs-only-placed')}
        </div>

        <NumField
          label={
            o.tpTriggerPrice === undefined
              ? t('perp-take-profit-trigger-new')
              : t('tpsl-take-profit-trigger')
          }
          tone='text-up'
          value={tp}
          onChange={setTp}
          unit={quote}
        />
        <NumField
          label={
            o.slTriggerPrice === undefined
              ? t('perp-stop-loss-trigger-new')
              : t('tpsl-stop-loss-trigger')
          }
          tone='text-down'
          value={sl}
          onChange={setSl}
          unit={quote}
        />
        {o.tpTriggerPrice === undefined || o.slTriggerPrice === undefined ? (
          <div className='text-[11px] text-faint leading-relaxed'>
            {t('perp-empty-field-means-order-does-not', { v0: sourceLabel })}
          </div>
        ) : null}

        {tickSize > 0 ? (
          <div className='text-[11px] text-faint'>
            {tNodes('perp-tick-size-v0-v1', {
              v0: instQ.data?.tickSize,
              v1: '',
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
