import type {
  ExchangeId,
  PerpPanelPosition,
  PerpProtectionSetRequest,
} from '@hoko/schemas';
import { displaySymbol } from '@hoko/schemas';
import { cn } from '@hoko/ui';
import type { ComponentProps } from 'react';
import { useState } from 'react';
import { MODAL_HEAD, ModalSheet } from '@/components/modal-sheet';
import { BackstopLegList } from '@/components/tpsl/breakeven-backstop';
import { PerpProtectionSetPane } from '@/components/tpsl/perp-protection-set-pane';
import { t } from '@/i18n';
import { useCancelTriggerOrder } from '@/lib/activity-actions';
import type { ProtectionLegRef } from '@/lib/chart-overlays';
import { fmtSize, parsePerpSymbol } from '@/lib/perp-format';
import type { PositionRuleDraft } from '@/lib/position-tpsl-rules';
import { fmtPrice } from '@/lib/price-format';

export function PositionTpslSummary({
  position: p,
  tick,
}: {
  position: PerpPanelPosition;
  tick: string | undefined;
}) {
  const { base } = parsePerpSymbol(p.ref.symbol);
  return (
    <div className='mb-3 font-mono text-[11px] text-muted-foreground'>
      {displaySymbol(p.ref.symbol)} ·{' '}
      {p.side === 'long' ? t('positions-long') : t('positions-short')}
      {p.marginMode === 'isolated' ? t('perp-isolated') : t('perp-cross')} ·{' '}
      {fmtSize(p.quantity)} {base}
      {p.markPrice
        ? t('tpsl-mark-v0', { v0: fmtPrice(p.markPrice, tick) })
        : ''}
      {p.entryPrice
        ? t('tpsl-entry-v0', { v0: fmtPrice(p.entryPrice, tick) })
        : ''}
    </div>
  );
}

export function PerpPositionTpslDialog({
  position: p,
  exchange,
  tick,
  onClose,
  prefill,
  amend,
  plan,
  onApplied,
}: {
  position: PerpPanelPosition;
  exchange: ExchangeId;
  tick: string | undefined;
  onGoConditional?: (() => void) | undefined;
  onClose: () => void;
  prefill?: PositionRuleDraft | undefined;
  amend?: { leg: ProtectionLegRef; trigger: string } | undefined;
  plan?: ComponentProps<typeof PerpProtectionSetPane>['plan'];
  onApplied?:
    | ((req: Pick<PerpProtectionSetRequest, 'legs'>) => void)
    | undefined;
}) {
  const cancelTrigger = useCancelTriggerOrder();

  const header = (
    <>
      <div className='mb-1 font-bold text-base'>{t('tpsl-tp-sl')}</div>
      <PositionTpslSummary position={p} tick={tick} />
    </>
  );

  return (
    <ModalSheet onClose={onClose} className='md:w-115'>
      <div className={MODAL_HEAD}>{header}</div>
      <PerpProtectionSetPane
        prefill={prefill}
        amend={amend}
        plan={plan}
        onApplied={onApplied}
        position={p}
        exchange={exchange}
        tick={tick}
        onClose={onClose}
        below={
          <>
            <BackstopLegList backstops={p.platformBackstops} tick={tick} />
            <AwaitingLegs
              legs={p.platformTpslAwaiting ?? []}
              tick={tick}
              pending={cancelTrigger.isPending}
              onCancel={(id) => cancelTrigger.cancelPlatformSide(id)}
            />
          </>
        }
      />
    </ModalSheet>
  );
}

function AwaitingLegs({
  legs,
  tick,
  pending,
  onCancel,
}: {
  legs: NonNullable<PerpPanelPosition['platformTpslAwaiting']>;
  tick: string | undefined;
  pending: boolean;
  onCancel: (conditionalId: string) => void;
}) {
  const [confirming, setConfirming] = useState<string | undefined>(undefined);
  if (legs.length === 0) return null;
  const waitingFor = (a: (typeof legs)[number]['awaiting']): string => {
    const side = a.side
      ? a.side === 'buy'
        ? t('order-buy')
        : t('order-sell')
      : '';
    if (a.kind === 'order') {
      return t('tpsl-takes-effect-once-order-side-price', {
        side,
        price: a.price ? fmtPrice(a.price, tick) : t('order-market'),
        qty: fmtSize(a.quantity),
      });
    }
    return t('tpsl-takes-effect-once-trigger-order-cond', {
      cond: a.triggerPrice
        ? `${a.triggerDirection === 'fallsTo' ? '≤' : a.triggerDirection === 'risesTo' ? '≥' : ''}${fmtPrice(a.triggerPrice, tick)} `
        : '',
      side,
    });
  };
  return (
    <div className='mt-3'>
      <div className='mb-1 font-semibold text-[11px] text-muted-foreground'>
        {t('tpsl-awaiting-entry-fill-count', { count: legs.length })}
      </div>
      <div className='mb-2 text-[10px] text-faint leading-relaxed'>
        {t('tpsl-these-tp-sl-legs-belong-orders')}
      </div>
      <div className='overflow-hidden rounded-md border border-input border-dashed'>
        {legs.map((l) => (
          <div
            key={l.conditionalId}
            className='border-border/60 border-b p-3 last:border-0'
          >
            <div className='flex items-baseline justify-between gap-2'>
              <span className='flex min-w-0 flex-wrap items-baseline gap-1.5'>
                <span
                  className={cn(
                    'whitespace-nowrap font-semibold text-xs opacity-70',
                    l.leg === 'takeProfit' ? 'text-up' : 'text-down',
                  )}
                >
                  {l.leg === 'takeProfit'
                    ? t('perp-take-profit')
                    : t('perp-stop-loss')}
                </span>
                {l.trailing ? (
                  <span className='whitespace-nowrap text-[10px] text-muted-foreground'>
                    {t('tpsl-trailing')}
                  </span>
                ) : null}
              </span>
              <span className='shrink-0 whitespace-nowrap font-mono text-[13px] text-muted-foreground'>
                {fmtPrice(l.triggerPrice, tick)}
              </span>
            </div>
            <div className='mt-1 text-[10px] text-faint'>
              {waitingFor(l.awaiting)}
            </div>
            {confirming === l.conditionalId ? (
              <div className='mt-2 flex gap-2'>
                <button
                  type='button'
                  onClick={() => setConfirming(undefined)}
                  className='tap-h flex-1 rounded-md border border-input text-[11px]'
                >
                  {t('positions-keep')}
                </button>
                <button
                  type='button'
                  disabled={pending}
                  onClick={() => {
                    setConfirming(undefined);
                    onCancel(l.conditionalId);
                  }}
                  className='tap-h flex-1 rounded-md bg-destructive text-[11px] text-white disabled:opacity-60'
                >
                  {pending ? t('positions-canceling') : t('tpsl-cancel')}
                </button>
              </div>
            ) : (
              <div className='-my-1 mt-1 flex justify-end text-[11px] [&_button]:inline-flex [&_button]:min-h-10 [&_button]:items-center'>
                <button
                  type='button'
                  disabled={pending}
                  onClick={() => setConfirming(l.conditionalId)}
                  className='text-destructive hover:brightness-110 disabled:opacity-40'
                >
                  {t('positions-cancel')}
                </button>
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
