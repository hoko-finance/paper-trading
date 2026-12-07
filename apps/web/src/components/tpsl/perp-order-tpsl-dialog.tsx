import type { ActivityOrder, ExchangeId } from '@hoko/schemas';
import { displaySymbol } from '@hoko/schemas';
import { useState } from 'react';
import { DisabledHint } from '@/components/hint';
import { MODAL_BODY, ModalSheet } from '@/components/modal-sheet';
import { PositionTpslEditor } from '@/components/tpsl/position-tpsl-editor';
import { t } from '@/i18n';
import { tNodes } from '@/i18n/trans';
import { fmtSize, parsePerpSymbol } from '@/lib/perp-format';
import {
  orderTpslCtx,
  orderTpslDirty,
  orderTpslLegsKey,
  orderTpslLiveLegs,
  orderTpslPatches,
  orderTpslPlatformCarrier,
  orderTpslProblems,
  orderTpslRequest,
  orderTpslSeedRules,
} from '@/lib/perp-order-tpsl-patch';
import { useAmendPerpOrderTpsl, usePerpPriceGrid } from '@/lib/perp-orders';
import {
  type PositionCtx,
  type PositionRuleDraft,
  triggerSideError,
} from '@/lib/position-tpsl-rules';
import { fmtPrice } from '@/lib/price-format';

export function PerpOrderTpslDialog({
  order,
  exchange,
  tick,
  leverage,
  focusSide,
  initialTrigger,
  removeSide,
  onApplied,
  onClose,
}: {
  order: ActivityOrder;
  exchange: ExchangeId;
  tick: string | undefined;
  leverage?: number | undefined;
  focusSide?: 'tp' | 'sl' | undefined;
  initialTrigger?: string | undefined;
  removeSide?: 'tp' | 'sl' | undefined;
  onApplied?: () => void;
  onClose: () => void;
}) {
  const symbol = order.ref.symbol;
  const { base } = parsePerpSymbol(symbol);
  const { priceDp, snapPx } = usePerpPriceGrid(exchange, symbol, tick);
  const amend = useAmendPerpOrderTpsl();
  const ctx: PositionCtx = orderTpslCtx(order, leverage);
  const entry = ctx.entry;
  const platformCarrier = orderTpslPlatformCarrier(order);
  const liveLegs = orderTpslLiveLegs(order);
  const [seed] = useState(() => liveLegs);
  const [rules, setRules] = useState<PositionRuleDraft[]>(() =>
    orderTpslSeedRules(seed, ctx, {
      focusSide,
      trigger: initialTrigger,
      removeSide,
      shiftLimit: true,
    }),
  );
  const stale = orderTpslLegsKey(liveLegs) !== orderTpslLegsKey(seed);

  const removing =
    removeSide === undefined
      ? undefined
      : seed.find(
          (l) => l.leg === (removeSide === 'tp' ? 'takeProfit' : 'stopLoss'),
        );

  const grid = { snapPx, priceDp };
  const patches = orderTpslPatches(rules, seed, grid);
  const problems = orderTpslProblems(rules, seed, ctx, grid);
  const dirty = orderTpslDirty(patches);
  const canSubmit =
    dirty && problems.length === 0 && !stale && !amend.isPending;
  const disabledReason = problems.length
    ? (problems[0] ?? t('tpsl-check-rules'))
    : stale
      ? t('tpsl-close-reopen')
      : !dirty
        ? t('perp-nothing-changed')
        : undefined;

  const submit = () => {
    if (!canSubmit) return;
    amend.mutate(orderTpslRequest(order, exchange, patches), {
      onSuccess: () => {
        onApplied?.();
        onClose();
      },
    });
  };

  return (
    <ModalSheet
      onClose={onClose}
      closable={!amend.isPending}
      className='md:w-125'
    >
      <div className={MODAL_BODY}>
        <div className='mb-1 font-bold text-base'>{t('tpsl-edit-tp-sl')}</div>
        <div className='mb-3 text-[12px] text-muted-foreground'>
          {t('tpsl-edits-protection-attached-order-takes-effect')}
        </div>
        {removing ? (
          <div className='mb-3 rounded-md border border-warning/40 px-3 py-2 text-[12px] text-warning'>
            {t(
              removeSide === 'tp'
                ? 'tpsl-order-remove-tp-v0'
                : 'tpsl-order-remove-sl-v0',
              { v0: fmtPrice(removing.triggerPrice, tick) },
            )}
          </div>
        ) : null}
        <div className='mb-4 flex flex-col gap-1.5'>
          <div className='font-semibold text-[13px]'>
            {displaySymbol(symbol)} ·{' '}
            {order.side === 'buy' ? t('order-buy') : t('order-sell')}
            {(order.leverage ?? leverage)
              ? ` · ${order.leverage ?? leverage}x`
              : ''}
          </div>
          {(
            [
              [
                t('tpsl-order-price'),
                order.price ? fmtPrice(order.price, tick) : t('order-market'),
              ],
              [t('perp-order-size-col'), `${fmtSize(order.quantity)} ${base}`],
              [
                t('perp-filled-done'),
                `${fmtSize(order.filledQuantity)} ${base}`,
              ],
            ] as const
          ).map(([k, v]) => (
            <div key={k} className='flex items-baseline justify-between gap-3'>
              <span className='text-[11.5px] text-muted-foreground'>{k}</span>
              <span className='font-mono text-[11.5px]'>{v}</span>
            </div>
          ))}
        </div>

        {order.reduceOnly ? (
          <div className='rounded-md border border-input p-3 text-[11px] text-faint leading-relaxed'>
            {t('tpsl-reduce-only-orders-cannot-carry-tp')}
          </div>
        ) : platformCarrier ? (
          <div className='rounded-md border border-input p-3 text-[11px] text-faint leading-relaxed'>
            {t('tpsl-orders-tp-sl-monitored-hoko-ladder')}
          </div>
        ) : !(entry > 0) ? (
          <div className='rounded-md border border-input p-3 text-[11px] text-faint leading-relaxed'>
            {t('tpsl-market-order-has-no-order-price')}
          </div>
        ) : (
          <PositionTpslEditor
            rules={rules}
            ctx={ctx}
            base={base}
            quote='USDT'
            priceDp={priceDp}
            refPrice={entry}
            refLabel={t('order-order-price')}
            carrierOf={() => 'exchange'}
            locksOf={() => ({ kind: true, qty: true })}
            kinds={['fixed']}
            addKinds={['fixed']}
            maxPerSide={1}
            onChange={(next) =>
              setRules(
                next.map((r) => (r.qty ? r : { ...r, qty: String(ctx.qty) })),
              )
            }
            noteOf={(r) => {
              const err = triggerSideError(ctx, r, entry);
              return err ? null : (
                <div className='text-[10.5px] text-faint'>
                  {tNodes('tpsl-triggers-anchored-v0-v1-legs-only', {
                    v0: <b>{t('order-order-price')}</b>,
                    v1: fmtPrice(String(entry), tick),
                  })}
                </div>
              );
            }}
            footnote={false}
          />
        )}

        {stale ? (
          <div className='mt-2 text-[10.5px] text-warning leading-relaxed'>
            {t('tpsl-orders-protection-just-changed-elsewhere-close')}
          </div>
        ) : null}
        <div className='mt-3.5 flex gap-2.5'>
          <button
            type='button'
            onClick={onClose}
            disabled={amend.isPending}
            className='basis-24 rounded-lg border border-input py-2.5 text-muted-foreground text-sm disabled:opacity-60'
          >
            {t('order-cancel')}
          </button>
          <DisabledHint
            text={amend.isPending ? undefined : disabledReason}
            className='flex-1'
          >
            <button
              type='button'
              onClick={submit}
              disabled={!canSubmit}
              className='w-full rounded-lg bg-primary py-2.5 font-bold text-primary-foreground text-sm hover:brightness-108 disabled:opacity-60'
            >
              {amend.isPending
                ? t('auth-submitting')
                : problems.length
                  ? (problems[0] ?? t('tpsl-check-rules'))
                  : stale
                    ? t('tpsl-close-reopen')
                    : dirty
                      ? t('tpsl-confirm')
                      : t('perp-nothing-changed')}
            </button>
          </DisabledHint>
        </div>
      </div>
    </ModalSheet>
  );
}
