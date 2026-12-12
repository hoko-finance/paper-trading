import type { CandlePriceType } from '@hoko/schemas';
import { cn } from '@hoko/ui';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'react-toastify';
import { ConfirmDetail } from '@/components/confirm-detail';
import { ModalSheet } from '@/components/modal-sheet';
import { PerpTradeSettingsDialog } from '@/components/perp-trade-settings';
import { t } from '@/i18n';
import { tNodes } from '@/i18n/trans';
import { useNeedsConfirm } from '@/lib/confirm-prefs';
import { exchangeName } from '@/lib/exchanges';
import { decStr, fmtSize } from '@/lib/perp-format';
import {
  lossLegsBlockText,
  lossPickLegs,
  lossPickPlan,
  lossPickRows,
} from '@/lib/perp-loss-sizing';
import {
  isDeterministicPerpReject,
  perpPlanLossLegsCarrier,
  perpPlanTriggerSourceLabel,
  planPlaceErrorText,
  usePerpIdempotencyKey,
  usePlacePerpOrder,
  usePlacePerpPlanOrder,
} from '@/lib/perp-orders';
import { toastPerpPlaced } from '@/lib/perp-place-toast';
import { fmtPrice } from '@/lib/price-format';
import { useCreatePerpAdhocTemplate } from '@/lib/tpsl-templates';
import { tradeAccountLabel } from '@/lib/trade-account';
import { tradeEnvLabel } from '@/lib/trade-env-label';
import { useDraftRisk, useSlippagePct } from '@/lib/trade-prefs';
import {
  type DraftRiskSizing,
  draftMargin,
  draftRiskBlock,
  draftRiskState,
  marginText,
} from '@/lib/vela/draft-risk';
import {
  type DraftTpsl,
  draftTpslSignature,
  draftTpslTemplate,
  hasDraftTpsl,
} from '@/lib/vela/draft-tpsl';
import {
  isStopKind,
  type PickOrder,
  pickOrderLabelKey,
  stopLimitCapped,
  stopLimitPrice,
  stopTriggerDirection,
} from '@/lib/vela/pick-orders';
import type { QuickTradeForm } from '@/lib/vela/quick-trade-bridge';
import {
  usePickLossAmount,
  usePickLossUnit,
  usePickQuickQty,
} from '@/lib/vela/quick-trade-qty';
import { useQuickTradeSizing } from '@/lib/vela/quick-trade-sizing';

export interface ChartPick {
  order: PickOrder;
  price: string;
  touch?: boolean;
  confirmed?: boolean;
  tpsl?: DraftTpsl;
  risk?: DraftRiskSizing;
  popoverShown?: boolean;
  source?: 'position';
}

const AUTO_SUBMIT_WAIT_MS = 3_000;

export function ChartPickOrder({
  exchange,
  symbol,
  pick,
  priceType,
  popoverShown,
  onClose,
}: {
  exchange: QuickTradeForm['exchange'];
  symbol: string;
  pick: ChartPick;
  priceType: CandlePriceType;
  popoverShown: boolean;
  onClose: () => void;
}) {
  const { order, price } = pick;
  const { side, kind } = order;
  const px = Number(price);
  const shown = pick.popoverShown ?? popoverShown;
  const qty = usePickQuickQty(symbol, shown);
  const sizing = useQuickTradeSizing({
    exchange,
    symbol,
    qty,
    order:
      kind === 'limit'
        ? { kind: 'limit', price: px }
        : { kind: 'stop', trigger: px },
    minFallback: true,
  });
  const {
    form,
    inst,
    base,
    quote,
    simulated,
    account,
    accountId,
    lastPrice,
    leverage,
    marginMode,
    qtyUnit,
    qtyDp,
    qtyFor,
    usesMin,
  } = sizing;
  const slippagePct = useSlippagePct();
  const band = inst?.perp?.priceBand;
  const limitPrice =
    kind === 'stop-limit'
      ? stopLimitPrice(side, px, slippagePct, inst?.tickSize, band)
      : undefined;
  const capped =
    kind === 'stop-limit' &&
    stopLimitCapped(side, px, slippagePct, inst?.tickSize, band);
  const lev = side === 'buy' ? leverage.long : leverage.short;
  const riskPrefs = useDraftRisk();
  const fromPosition = pick.source === 'position';
  const riskState =
    (riskPrefs.enabled || pick.risk?.lossUnit === true) &&
    (pick.confirmed === true || fromPosition) &&
    inst
      ? draftRiskState({
          side,
          anchor: px,
          tpsl: pick.tpsl,
          sizing: pick.risk,
          leverage: lev,
          grid: { lotSize: sizing.lotSize, qtyDp },
          feeRate: sizing.lossFeeRate,
        })
      : undefined;
  const riskQty = riskState?.qty;
  const pickLoss = usePickLossAmount(symbol, shown);
  const lossLegsOn =
    usePickLossUnit(shown) && pick.confirmed !== true && !fromPosition;
  const lossLed = lossLegsOn && pickLoss !== undefined;
  const lossOrder = {
    side,
    kind,
    price: px,
    ...(limitPrice ? { limitPrice: Number(limitPrice) } : {}),
    ...(form?.markPrice ? { markPrice: form.markPrice } : {}),
    leverage: lev,
    stopPct: sizing.stopPct,
    rewardRisk: riskPrefs.rewardRisk,
  };
  const lossPick = lossLed
    ? lossPickPlan({
        ...lossOrder,
        loss: pickLoss,
        lotSize: sizing.lotSize,
        qtyDp,
        feeRate: sizing.lossFeeRate,
      })
    : undefined;
  const lossLegs =
    lossPick ?? (lossLegsOn ? lossPickLegs(lossOrder) : undefined);
  const lossBlock = ((): string | undefined => {
    if (!lossLegsOn) return undefined;
    if (!lossLegs)
      return (
        lossLegsBlockText({
          side,
          stopPct: sizing.stopPct,
          leverage: lev,
          rewardRisk: riskPrefs.rewardRisk,
        }) ?? t('perp-loss-no-leverage')
      );
    if (!lossPick) return undefined;
    const q = lossPick.quantity;
    if (!(q > 0) || (sizing.minSize > 0 && q < sizing.minSize * (1 - 1e-9)))
      return t('perp-below-min-order-size', {
        v0: fmtSize(sizing.minSize),
        base,
      });
    const cap = sizing.maxFor(side);
    if (cap > 0 && q > cap * (1 + 1e-9))
      return t('perp-exceeds-available-margin-most-v0-base', {
        v0: fmtSize(cap),
        base,
      });
    return undefined;
  })();
  const block =
    sizing.commonBlock ??
    (lossLegsOn && !(kind === 'stop-limit' && inst && !limitPrice)
      ? lossBlock
      : undefined) ??
    (riskState
      ? draftRiskBlock({
          state: riskState,
          marginMode,
          minSize: sizing.minSize,
          maxQty: sizing.maxFor(side),
          base,
        })
      : undefined) ??
    (riskQty !== undefined || lossLed ? undefined : sizing.sizeBlock(side)) ??
    (kind === 'stop-limit' && inst && !limitPrice
      ? t('perp-chart-pick-no-limit-price')
      : undefined);
  const loading =
    !form?.leverageSynced ||
    !inst ||
    !sizing.accountReady ||
    ((!usesMin || riskQty !== undefined || lossLed) && !sizing.maxOpenReady);
  const quickOrderConfirm = useNeedsConfirm('quick-order');
  const needsConfirm =
    pick.confirmed !== true &&
    (quickOrderConfirm || pick.touch === true || fromPosition);
  const place = usePlacePerpOrder();
  const placePlan = usePlacePerpPlanOrder();
  const createTpsl = useCreatePerpAdhocTemplate();
  const pending =
    place.isPending || placePlan.isPending || createTpsl.isPending;
  const tpsl = hasDraftTpsl(pick.tpsl) ? pick.tpsl : undefined;
  const triggerSource = priceType;
  const direction = stopTriggerDirection(side);

  const idem = usePerpIdempotencyKey([
    'chart-pick',
    exchange,
    accountId,
    symbol,
    qty,
    qtyUnit,
    marginMode,
    leverage,
    `${kind}:${side}:${price}:${limitPrice ?? ''}:${triggerSource}`,
    draftTpslSignature(tpsl),
    riskQty ?? '',
    lossLegsOn
      ? `${pickLoss ?? 'tier'}:${sizing.stopPct}:${riskPrefs.rewardRisk}:${lossPick?.quantity ?? ''}`
      : '',
  ]);

  const submitted = useRef(false);
  const submit = async () => {
    if (submitted.current || block || !form) return;
    submitted.current = true;
    const quantity = decStr(
      riskQty !== undefined
        ? Number(riskQty)
        : lossPick
          ? lossPick.quantity
          : qtyFor(side),
      qtyDp || 8,
    );
    let lossTemplateId: string | undefined;
    if (lossLegs) {
      try {
        lossTemplateId = (await createTpsl.mutateAsync(lossLegs.create)).id;
      } catch (e) {
        toast.error(
          t('perp-loss-tpsl-failed', { v0: String((e as Error).message) }),
        );
        onClose();
        return;
      }
    }
    try {
      const templateId =
        lossTemplateId ??
        (tpsl
          ? (
              await createTpsl.mutateAsync(
                draftTpslTemplate(order, tpsl, px, Number(inst?.tickSize) || 0),
              )
            ).id
          : undefined);
      if (kind === 'limit') {
        const r = await place.mutateAsync({
          idempotencyKey: `${idem.key}-${side}`,
          exchange,
          accountId,
          symbol,
          side,
          type: 'limit',
          price,
          quantity,
          marginMode,
          leverage: lev,
          ...(templateId ? { templateId } : {}),
        });
        toastPerpPlaced(r, { side, reducing: false, base });
      } else {
        const r = await placePlan.mutateAsync({
          idempotencyKey: `${idem.key}-${side}`,
          exchange,
          accountId,
          symbol,
          side,
          quantity,
          triggerPrice: price,
          triggerSource,
          triggerDirection: direction,
          ...(kind === 'stop-limit' && limitPrice
            ? { execution: 'limit' as const, price: limitPrice }
            : { execution: 'market' as const }),
          marginMode,
          leverage: lev,
          ...(templateId ? { templateId } : {}),
        });
        toast.success(
          t('perp-trigger-order-placed-when-v0-reaches', {
            v0: perpPlanTriggerSourceLabel(triggerSource),
            v1: fmtPrice(Number(r.triggerPrice), inst?.tickSize),
            v2: side === 'buy' ? t('order-buy') : t('order-sell'),
            v3: fmtSize(r.quantity),
            base,
            v5: r.tpsl?.attached.length
              ? t('perp-tp-sl-attached-once-fills')
              : '',
          }),
        );
      }
      if (riskQty !== undefined && pick.risk && !pick.risk.lossUnit)
        toast.info(
          t('perp-chart-draft-risk-sized-v0-v1', {
            v0: `${fmtSize(riskQty)} ${base}`,
            v1: `${pick.risk.lossAmount} ${quote}`,
          }),
        );
      idem.reset();
    } catch (e) {
      toast.error(
        isStopKind(kind) ? planPlaceErrorText(e) : String((e as Error).message),
      );
      if (isDeterministicPerpReject(e as Error)) idem.reset();
    }
    onClose();
  };

  const [waitedOut, setWaitedOut] = useState(false);
  const [presetsOpen, setPresetsOpen] = useState(false);
  useEffect(() => {
    if (needsConfirm) return;
    const id = setTimeout(() => setWaitedOut(true), AUTO_SUBMIT_WAIT_MS);
    return () => clearTimeout(id);
  }, [needsConfirm]);
  const autoSubmit = !needsConfirm && !loading && !block;
  // biome-ignore lint/correctness/useExhaustiveDependencies: submit reads the latest render; the trigger is "ready to go"
  useEffect(() => {
    if (autoSubmit) void submit();
  }, [autoSubmit]);
  const refused = pick.confirmed === true && (loading ? waitedOut : !!block);
  // biome-ignore lint/correctness/useExhaustiveDependencies: fires once when it can't go out; the text reads the latest render
  useEffect(() => {
    if (!refused || submitted.current) return;
    toast.error(block ?? t('perp-chart-draft-not-ready'));
    onClose();
  }, [refused]);
  if (pick.confirmed === true) return null;
  if (!needsConfirm && (autoSubmit || (loading && !waitedOut))) return null;

  const label = t(pickOrderLabelKey(order));
  const sideText = side === 'buy' ? t('perp-open-long') : t('perp-open-short');
  const fillsNow =
    kind === 'limit' &&
    lastPrice > 0 &&
    (side === 'buy' ? px > lastPrice : px < lastPrice);
  const env = tradeEnvLabel(simulated);
  const q =
    riskQty !== undefined
      ? Number(riskQty)
      : lossPick
        ? lossPick.quantity
        : qtyFor(side);
  const showMin = usesMin && !lossLed && riskQty === undefined;
  const platformLegs =
    lossLegsOn &&
    isStopKind(kind) &&
    perpPlanLossLegsCarrier(exchange) === 'platform';
  const margin = draftMargin(q, px, lev);
  const rows: [string, string][] = [
    [
      t('perp-quick-row-account'),
      `${exchangeName(exchange)}${account ? ` · ${tradeAccountLabel(account)}` : ''} · ${env}`,
    ],
    [t('order-contract'), symbol],
    [t('order-side'), sideText],
    [t('perp-quick-row-type'), label],
    [
      t('order-quantity'),
      lossLed || (fromPosition && pick.risk)
        ? t('perp-chart-pick-loss-size-v0-v1', {
            v0: `${q > 0 ? fmtSize(q) : '—'} ${base}`,
            v1: `${lossLed ? pickLoss : Number(pick.risk?.lossAmount.toFixed(2))} ${quote}`,
          })
        : `${q > 0 ? fmtSize(q) : '—'} ${base}${usesMin ? ` (${t('perp-chart-pick-min-size')})` : ''}`,
    ],
    [
      t('perp-quick-row-margin'),
      `${marginMode === 'cross' ? t('positions-cross') : t('positions-isolated')} · ${lev}x${margin === undefined ? '' : ` · ${marginText(margin, quote)}`}`,
    ],
    kind === 'limit'
      ? [t('order-order-price'), `${fmtPrice(px, inst?.tickSize)} ${quote}`]
      : [
          t('perp-chart-pick-row-trigger'),
          `${perpPlanTriggerSourceLabel(triggerSource)} ${direction === 'risesTo' ? '≥' : '≤'} ${fmtPrice(px, inst?.tickSize)} ${quote}`,
        ],
    ...(lossLegs
      ? lossPickRows(lossLegs, riskPrefs.rewardRisk, inst?.tickSize)
      : []),
    ...(fromPosition && tpsl
      ? ([
          ...(tpsl.tp ?? []).map(
            (x) =>
              [
                t('perp-chart-position-order-row-tp'),
                `${fmtPrice(Number(x.price), inst?.tickSize)} ${quote}`,
              ] satisfies [string, string],
          ),
          ...(tpsl.sl !== undefined
            ? [
                [
                  t('perp-chart-position-order-row-sl'),
                  `${fmtPrice(Number(tpsl.sl), inst?.tickSize)} ${quote}`,
                ] satisfies [string, string],
              ]
            : []),
        ] satisfies [string, string][])
      : []),
    ...(kind === 'stop-limit'
      ? [
          [
            t('perp-chart-pick-row-limit'),
            limitPrice
              ? `${fmtPrice(Number(limitPrice), inst?.tickSize)} ${quote} (${
                  capped && band
                    ? t('perp-chart-pick-slippage-v0-capped-at-v1', {
                        v0: `${slippagePct}%`,
                        v1: `${Number((band[side] * 100).toFixed(4))}%`,
                      })
                    : t('perp-chart-pick-slippage-v0', {
                        v0: `${slippagePct}%`,
                      })
                })`
              : '—',
          ] satisfies [string, string],
        ]
      : []),
  ];
  const hint =
    kind === 'stop'
      ? t('perp-chart-pick-stop-hint')
      : kind === 'stop-limit'
        ? tNodes('perp-chart-pick-stop-limit-hint', {
            link: (
              <button
                type='button'
                onClick={() => setPresetsOpen(true)}
                className='text-primary hover:underline'
              >
                {t('perp-chart-pick-settings-presets')}
              </button>
            ),
          })
        : fillsNow
          ? side === 'buy'
            ? t('perp-chart-limit-fills-now-buy')
            : t('perp-chart-limit-fills-now-sell')
          : undefined;

  return (
    <>
      <ModalSheet onClose={onClose} className='md:w-100'>
        <div className='flex flex-col gap-3 p-4'>
          <div className='font-semibold text-sm'>
            {t('perp-chart-pick-confirm-v0', { v0: label })}
          </div>
          {hint || showMin || lossLegsOn || fromPosition ? (
            <div className='flex flex-col gap-1 text-[11px] text-muted-foreground'>
              {fromPosition ? (
                <div>{t('perp-chart-position-order-hint')}</div>
              ) : null}
              {hint ? (
                <div className={cn(fillsNow && 'text-warning')}>{hint}</div>
              ) : null}
              {showMin ? <div>{t('perp-chart-pick-min-size-hint')}</div> : null}
              {lossLegsOn ? (
                <div>
                  {lossLed
                    ? t('perp-chart-pick-loss-hint')
                    : t('perp-chart-pick-loss-legs-hint')}
                </div>
              ) : null}
              {platformLegs ? (
                <div className='text-warning'>
                  {t('perp-chart-pick-loss-platform-tpsl')}
                </div>
              ) : null}
            </div>
          ) : null}
          <ConfirmDetail rows={rows} />
          {block && !loading ? (
            <div className='text-[11px] text-destructive'>{block}</div>
          ) : null}
          <div className='flex gap-2.5'>
            <button
              type='button'
              onClick={onClose}
              className='basis-24 rounded-lg border border-input py-2.5 text-muted-foreground text-sm'
            >
              {t('order-cancel')}
            </button>
            <button
              type='button'
              disabled={Boolean(block) || pending || loading}
              onClick={() => void submit()}
              className={cn(
                'flex-1 rounded-lg py-2.5 font-bold text-sm text-white hover:brightness-110 disabled:opacity-60',
                side === 'buy' ? 'bg-up' : 'bg-down',
              )}
            >
              {label}
            </button>
          </div>
        </div>
      </ModalSheet>
      {presetsOpen ? (
        <PerpTradeSettingsDialog
          initialTab='presets'
          onClose={() => setPresetsOpen(false)}
        />
      ) : null}
    </>
  );
}
