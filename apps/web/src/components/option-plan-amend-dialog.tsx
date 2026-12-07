import type {
  ConditionalAmendRequest,
  ConditionalOrderView,
  ConditionalTrigger,
  ExchangeId,
  OptionUnderlying,
} from '@hoko/schemas';
import { isPremiumAxisSource } from '@hoko/schemas';
import {
  DateTimePicker,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@hoko/ui';
import { useState } from 'react';
import { DisabledHint } from '@/components/hint';
import { MODAL_BODY, ModalSheet } from '@/components/modal-sheet';
import {
  normDecimal,
  PLAN_PRICE_MODES,
  PRICE_INPUT_RE,
  PRICE_MODE_LABEL,
  type PriceMode,
} from '@/components/pro-order/use-pro-order-form';
import { t } from '@/i18n';
import { triggerSourceLabel } from '@/lib/conditional-rows';
import {
  displayTzLabel,
  fmtInputValue,
  parseInputValue,
} from '@/lib/display-time';
import { fmtPx } from '@/lib/option-format';
import { useOptionRefPrices } from '@/lib/option-ref-prices';
import { useAmendConditional } from '@/lib/tpsl-orders';

export function OptionPlanAmendDialog({
  leg,
  onClose,
}: {
  leg: ConditionalOrderView;
  onClose: () => void;
}) {
  if (leg.kind === 'timed_close') {
    return <TimedCloseAmendDialog leg={leg} onClose={onClose} />;
  }
  return <EntryAmendDialog leg={leg} onClose={onClose} />;
}

export function isAmendablePlanLeg(l: ConditionalOrderView): boolean {
  return (
    (l.kind === 'entry' || l.kind === 'timed_close') &&
    (l.status === 'pending' || l.status === 'active') &&
    l.revision !== undefined
  );
}

const QTY_RE = PRICE_INPUT_RE;

export function entryRefPrice(
  trigger: Pick<ConditionalTrigger, 'source' | 'basis'> | undefined,
  prices:
    | { underlying?: number; perp?: number; perp_mark?: number }
    | undefined,
): number | undefined {
  if (!trigger || !prices) return undefined;
  switch (trigger.source) {
    case 'spot':
    case 'underlying':
      return prices.underlying;
    case 'perp':
      return trigger.basis === 'mark' ? prices.perp_mark : prices.perp;
    default:
      return undefined;
  }
}

export function entryDirectionPreview(
  price: string,
  ref: number | undefined,
): 'risesTo' | 'fallsTo' | undefined {
  const p = Number(price);
  if (!(p > 0) || ref === undefined || !(ref > 0)) return undefined;
  return p >= ref ? 'risesTo' : 'fallsTo';
}

export function entryAmendPatch(
  seed: EntrySeed,
  draft: EntrySeed,
  revision: number,
): ConditionalAmendRequest | undefined {
  const order: NonNullable<ConditionalAmendRequest['order']> = {};
  const priceChanged =
    draft.price !== '' && Number(draft.price) !== Number(seed.price);
  if (!seed.marketExec) {
    if (draft.mode !== seed.mode) order.priceOption = draft.mode;
    if (
      draft.mode === 'custom' &&
      draft.custom !== '' &&
      (draft.mode !== seed.mode || Number(draft.custom) !== Number(seed.custom))
    ) {
      order.customPrice = normDecimal(draft.custom);
    }
  }
  if (draft.qty !== '' && Number(draft.qty) !== Number(seed.qty)) {
    order.quantity = normDecimal(draft.qty);
  }
  const hasOrder = Object.keys(order).length > 0;
  if (!priceChanged && !hasOrder) return undefined;
  return {
    expectedRevision: revision,
    ...(priceChanged ? { triggerPrice: normDecimal(draft.price) } : {}),
    ...(hasOrder ? { order } : {}),
  };
}

export interface EntrySeed {
  price: string;
  mode: PriceMode;
  custom: string;
  qty: string;
  marketExec: boolean;
}

export function entrySeedOf(leg: ConditionalOrderView): EntrySeed {
  return {
    price: leg.trigger?.price ? normDecimal(leg.trigger.price) : '',
    mode: leg.entryOrder?.priceOption ?? 'ask',
    custom: leg.entryOrder?.customPrice
      ? normDecimal(leg.entryOrder.customPrice)
      : '',
    qty: leg.quantity ? normDecimal(leg.quantity) : '',
    marketExec: leg.entryOrder?.execution === 'taker_limit',
  };
}

const INPUT_CLS =
  'mt-1 w-full rounded-md border border-input bg-card px-2 py-2 font-mono text-sm outline-none focus:border-primary';

function EntryAmendDialog({
  leg,
  onClose,
}: {
  leg: ConditionalOrderView;
  onClose: () => void;
}) {
  const amend = useAmendConditional();
  const [seed] = useState(() => entrySeedOf(leg));
  const [revision] = useState(leg.revision);
  const [draft, setDraft] = useState(seed);
  const [failed, setFailed] = useState<string>();
  const set = (next: Partial<EntrySeed>) => {
    setFailed(undefined);
    setDraft((d) => ({ ...d, ...next }));
  };
  const refPricesQ = useOptionRefPrices(
    leg.exchange as ExchangeId,
    underlyingOfSymbol(leg.symbol),
    leg.trigger !== undefined && !isPremiumAxisSource(leg.trigger.source),
    leg.simulated,
  );
  const ref = entryRefPrice(leg.trigger, refPricesQ.data);
  const preview = entryDirectionPreview(draft.price, ref);

  const modes: readonly PriceMode[] =
    seed.mode === 'custom' ? [...PLAN_PRICE_MODES, 'custom'] : PLAN_PRICE_MODES;
  const premiumAxis = leg.trigger
    ? isPremiumAxisSource(leg.trigger.source)
    : false;

  const invalid = !(Number(draft.price) > 0)
    ? t('option-plan-amend-enter-trigger-price')
    : !(Number(draft.qty) > 0)
      ? t('perp-invalid-order-size-please-enter')
      : draft.mode === 'custom' && !(Number(draft.custom) > 0)
        ? t('option-enter-valid-custom-order-price')
        : undefined;
  const patch =
    revision !== undefined ? entryAmendPatch(seed, draft, revision) : undefined;
  const disabledReason =
    revision === undefined
      ? t('tpsl-close-reopen')
      : (invalid ?? (patch ? undefined : t('perp-nothing-changed')));

  const submit = () => {
    if (!patch || invalid || amend.isPending) return;
    setFailed(undefined);
    amend
      .mutateAsync({ conditionalOrderId: leg.id, patch })
      .then(onClose, (e: Error) => setFailed(e.message));
  };

  return (
    <ModalSheet
      onClose={onClose}
      closable={!amend.isPending}
      className='md:w-100'
    >
      <div className={MODAL_BODY}>
        <div className='mb-1 font-bold text-base'>
          {t('option-amend-plan-order')}
        </div>
        <div className='mb-3 font-mono text-[11px] text-muted-foreground'>
          {leg.symbol}
        </div>

        <div className='flex flex-col gap-3'>
          <label className='block'>
            <span className='text-[11px] text-muted-foreground'>
              {t('positions-trigger-price')}
              {leg.trigger ? ` · ${triggerSourceLabel(leg.trigger)}` : ''}
              {premiumAxis ? '' : ' (USD)'}
            </span>
            <input
              type='text'
              inputMode='decimal'
              aria-label={t('positions-trigger-price')}
              value={draft.price}
              onChange={(e) => {
                if (PRICE_INPUT_RE.test(e.target.value)) {
                  set({ price: e.target.value });
                }
              }}
              className={INPUT_CLS}
            />
            {preview && ref !== undefined ? (
              <span className='mt-1 block text-[11px] text-foreground leading-relaxed'>
                {t(
                  preview === 'risesTo'
                    ? 'option-plan-amend-fires-rising'
                    : 'option-plan-amend-fires-falling',
                  {
                    ref: fmtPx(String(ref)),
                    price: fmtPx(draft.price),
                  },
                )}
              </span>
            ) : null}
            <span className='mt-1 block text-[11px] text-faint leading-relaxed'>
              {t('option-plan-amend-direction-note')}
            </span>
          </label>

          <div>
            <span className='text-[11px] text-muted-foreground'>
              {t('order-execution-price')}
            </span>
            {seed.marketExec ? (
              <div className='mt-1 text-sm'>
                {t('order-market')}
                <span className='mt-1 block text-[11px] text-faint leading-relaxed'>
                  {t('option-plan-amend-market-price-fixed')}
                </span>
              </div>
            ) : (
              <div className='mt-1 flex gap-2'>
                <Select
                  value={draft.mode}
                  onValueChange={(v) => set({ mode: v as PriceMode })}
                >
                  <SelectTrigger
                    className='h-9 flex-1'
                    aria-label={t('order-execution-price')}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {modes.map((m) => (
                      <SelectItem key={m} value={m}>
                        {t(PRICE_MODE_LABEL[m])}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {draft.mode === 'custom' ? (
                  <input
                    type='text'
                    inputMode='decimal'
                    aria-label={t('order-custom')}
                    value={draft.custom}
                    onChange={(e) => {
                      if (PRICE_INPUT_RE.test(e.target.value)) {
                        set({ custom: e.target.value });
                      }
                    }}
                    className='h-9 w-28 rounded-md border border-input bg-card px-2 font-mono text-sm outline-none focus:border-primary'
                  />
                ) : null}
              </div>
            )}
          </div>

          <label className='block'>
            <span className='text-[11px] text-muted-foreground'>
              {t('option-plan-amend-quantity-contracts')}
            </span>
            <input
              type='text'
              inputMode='decimal'
              aria-label={t('option-plan-amend-quantity-contracts')}
              value={draft.qty}
              onChange={(e) => {
                if (QTY_RE.test(e.target.value)) set({ qty: e.target.value });
              }}
              className={INPUT_CLS}
            />
          </label>
        </div>

        {failed ? (
          <div className='mt-3 text-[11px] text-destructive leading-relaxed'>
            {failed}
          </div>
        ) : null}
        <AmendButtons
          pending={amend.isPending}
          disabledReason={amend.isPending ? undefined : disabledReason}
          onCancel={onClose}
          onSubmit={submit}
        />
      </div>
    </ModalSheet>
  );
}

function underlyingOfSymbol(symbol: string): OptionUnderlying {
  const head = symbol.split('-')[0] ?? '';
  return (head.split('_')[0] ?? 'BTC') as OptionUnderlying;
}

function TimedCloseAmendDialog({
  leg,
  onClose,
}: {
  leg: ConditionalOrderView;
  onClose: () => void;
}) {
  const amend = useAmendConditional();
  const [revision] = useState(leg.revision);
  const [seed] = useState(() =>
    leg.triggerAt !== undefined ? fmtInputValue(leg.triggerAt) : '',
  );
  const [value, setValue] = useState(seed);
  const [failed, setFailed] = useState<string>();
  const min = fmtInputValue(Date.now());
  const max =
    leg.expiresAt !== undefined ? fmtInputValue(leg.expiresAt) : undefined;
  const nextTs = value ? parseInputValue(value) : undefined;
  const changed = nextTs !== undefined && value !== seed;
  const disabledReason =
    revision === undefined
      ? t('tpsl-close-reopen')
      : changed
        ? undefined
        : t('perp-nothing-changed');

  const submit = () => {
    if (revision === undefined || !changed || nextTs === undefined) return;
    if (amend.isPending) return;
    amend
      .mutateAsync({
        conditionalOrderId: leg.id,
        patch: { expectedRevision: revision, triggerAt: nextTs },
      })
      .then(onClose, (e: Error) => setFailed(e.message));
  };

  return (
    <ModalSheet
      onClose={onClose}
      closable={!amend.isPending}
      className='md:w-100'
    >
      <div className={MODAL_BODY}>
        <div className='mb-1 font-bold text-base'>
          {t('option-amend-scheduled-close')}
        </div>
        <div className='mb-3 font-mono text-[11px] text-muted-foreground'>
          {leg.symbol}
        </div>
        <DateTimePicker
          value={value}
          onChange={setValue}
          min={min}
          {...(max ? { max } : {})}
          placeholder={t('option-pick-close-time')}
          className='h-12'
        />
        <div className='mt-1.5 text-[11px] text-faint leading-relaxed'>
          {t('option-plan-amend-close-time-note', { v0: displayTzLabel() })}
        </div>
        {failed ? (
          <div className='mt-3 text-[11px] text-destructive leading-relaxed'>
            {failed}
          </div>
        ) : null}

        <AmendButtons
          pending={amend.isPending}
          disabledReason={amend.isPending ? undefined : disabledReason}
          onCancel={onClose}
          onSubmit={submit}
        />
      </div>
    </ModalSheet>
  );
}

function AmendButtons({
  pending,
  disabledReason,
  onCancel,
  onSubmit,
}: {
  pending: boolean;
  disabledReason: string | undefined;
  onCancel: () => void;
  onSubmit: () => void;
}) {
  return (
    <div className='mt-4 flex gap-2.5'>
      <button
        type='button'
        onClick={onCancel}
        disabled={pending}
        className='basis-24 rounded-lg border border-input py-2.5 text-muted-foreground text-sm disabled:opacity-60'
      >
        {t('order-cancel')}
      </button>
      <DisabledHint text={disabledReason} className='flex-1'>
        <button
          type='button'
          onClick={onSubmit}
          disabled={pending || disabledReason !== undefined}
          className='w-full flex-1 rounded-lg bg-primary py-2.5 font-bold text-primary-foreground text-sm hover:brightness-108 disabled:opacity-60'
        >
          {pending ? t('auth-submitting') : t('tpsl-save-changes')}
        </button>
      </DisabledHint>
    </div>
  );
}
