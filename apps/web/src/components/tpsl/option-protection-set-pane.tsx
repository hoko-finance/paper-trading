import {
  type ConditionalOrderView,
  isPremiumAxisSource,
  OPTION_LIMIT_OFFSET_PREFILL,
  type OptionPanelPosition,
  type OptionUnderlying,
  PERP_RULES_MAX_STAGES,
} from '@hoko/schemas';
import { cn } from '@hoko/ui';
import { useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useEffect, useState } from 'react';
import { ExchangeTag } from '@/components/activity-layout';
import { MODAL_HEAD, ModalSheet } from '@/components/modal-sheet';
import { BackstopName } from '@/components/tpsl/breakeven-backstop';
import { OptionPositionPriceSummary } from '@/components/tpsl/option-position-price-summary';
import {
  type ProtectionSetAdapter,
  ProtectionSetPane,
} from '@/components/tpsl/protection-set-pane';
import { useOptionCloseQtyField } from '@/hooks/use-option-close-qty-field';
import { useLiveOptionMark } from '@/hooks/use-option-market';
import { t } from '@/i18n';
import { useActivityOpenOrders, useOptionTriggerOrders } from '@/lib/activity';
import {
  backstopArmedPrice,
  backstopStateText,
} from '@/lib/breakeven-backstop';
import { BREAKEVEN_BLOCKER_TEXT } from '@/lib/breakeven-blocker-text';
import { breakevenFloorHint } from '@/lib/breakeven-floor-hint';
import { optionNewRuleInit, premiumSideRef } from '@/lib/option-custom-rules';
import { decStr, fmtPnlNum, parseOptionSymbol } from '@/lib/option-format';
import {
  crossCtx,
  type OptionExistingLeg,
  type OptionReadOnlyLeg,
  type OptionReadOnlyReason,
  optionBackstopPlanned,
  optionBreakevenBlocker,
  optionPreviewChanges,
  optionProtectionRequest,
  optionSetCtxOf,
  optionSetProblem,
  optionTakesOverOrderLegs,
  premiumCtx,
  seedOptionProtection,
  templateBoundOrders,
  withLegsRemoved,
} from '@/lib/option-protection-set';
import { useOptionRefPrices } from '@/lib/option-ref-prices';
import { OPTION_RULES_LOWER_REASON_TEXT } from '@/lib/option-rule-gate';
import type {
  PositionCtx,
  PositionRuleDraft,
  RuleSource,
} from '@/lib/position-tpsl-rules';
import { fmtPriceExact } from '@/lib/price-format';
import {
  optionProtectionErrorText,
  optionProtectionItemText,
  TpslError,
  useSetOptionProtection,
} from '@/lib/tpsl-orders';
import {
  optionSourceLabel,
  optionSourceOfTrigger,
  tpslTriggerSources,
} from '@/lib/trigger-source-labels';
import { BreakevenFloorNote } from './breakeven-floor-note';

export function OptionProtectionSetDialog({
  position: p,
  removeLegIds,
  onClose,
}: {
  position: OptionPanelPosition;
  removeLegIds?: readonly string[] | undefined;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const s = parseOptionSymbol(p.ref.symbol);
  return (
    <ModalSheet onClose={onClose} closable={!busy} className='md:w-115'>
      <div className={MODAL_HEAD}>
        <div className='mb-1 font-bold text-base'>{t('tpsl-tp-sl')}</div>
        <div className='flex min-w-0 flex-col gap-0.5'>
          <span className='truncate font-mono font-semibold text-[13px]'>
            {p.ref.symbol}
          </span>
          <span className='flex min-w-0 items-center gap-1.5'>
            <ExchangeTag
              exchange={p.ref.exchange}
              simulated={p.simulated}
              className=''
            />
            <span className='font-sans text-[10px] text-muted-foreground'>
              {s.kind}
            </span>
          </span>
        </div>
        <OptionPositionPriceSummary position={p} />
      </div>
      <OptionProtectionSetPane
        position={p}
        removeLegIds={removeLegIds}
        onClose={onClose}
        onBusy={setBusy}
      />
    </ModalSheet>
  );
}

type OptionReq = ReturnType<typeof optionProtectionRequest>;

export function OptionProtectionSetPane({
  position: p,
  removeLegIds,
  onClose,
  onBusy,
}: {
  position: OptionPanelPosition;
  removeLegIds?: readonly string[] | undefined;
  onClose: () => void;
  onBusy?: ((busy: boolean) => void) | undefined;
}) {
  const { adapter, frozen } = useOptionProtectionAdapter(p, removeLegIds);
  const pending = adapter.submit.isPending;
  useEffect(() => {
    onBusy?.(pending);
  }, [pending, onBusy]);
  return (
    <ProtectionSetPane
      adapter={adapter}
      onClose={onClose}
      below={
        frozen ? (
          <ReadOnlyLegs legs={frozen.readOnly} backstops={frozen.backstops} />
        ) : null
      }
    />
  );
}

interface Frozen {
  readOnly: OptionReadOnlyLeg[];
  backstops: ConditionalOrderView[];
  tpFilled: boolean;
}

function useOptionProtectionAdapter(
  p: OptionPanelPosition,
  removeLegIds?: readonly string[],
): {
  adapter: ProtectionSetAdapter<OptionExistingLeg, OptionReq>;
  frozen: Frozen | undefined;
} {
  const exchange = p.ref.exchange;
  const symbol = p.ref.symbol;
  const s = parseOptionSymbol(symbol);
  const ctx = optionSetCtxOf(p);
  const triggers = useOptionTriggerOrders();
  const open = useActivityOpenOrders('option');
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = open;
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);
  const openIds =
    open.data && !hasNextPage
      ? new Set(
          open.data.pages.flatMap((pg) => pg.orders.map((o) => o.localOrderId)),
        )
      : undefined;
  const refPricesQ = useOptionRefPrices(exchange, s.asset as OptionUnderlying);
  const liveRefOf = (src: RuleSource): number | undefined =>
    src === 'underlying'
      ? refPricesQ.data?.underlying
      : src === 'perp'
        ? refPricesQ.data?.perp
        : src === 'perp_mark'
          ? refPricesQ.data?.perp_mark
          : undefined;
  const liveMark = useLiveOptionMark(exchange, symbol, true);
  const priceDp = Math.max(4, (p.entryPrice.split('.')[1] ?? '').length);
  const closeQty = useOptionCloseQtyField({
    exchange,
    symbol,
    orders: [ctx.qty],
    store: 'base',
  });
  const submit = useSetOptionProtection();
  const queryClient = useQueryClient();
  const [frozen, setFrozen] = useState<Frozen>();

  const ctxOfIn =
    (existing: Readonly<Record<string, OptionExistingLeg>>) =>
    (r: PositionRuleDraft): PositionCtx => {
      if (isPremiumAxisSource(r.src)) return premiumCtx(ctx);
      const ex = existing[r.id];
      return crossCtx(ctx, ex ? ex.refPrice : liveRefOf(r.src));
    };
  const refPriceOf = (r: PositionRuleDraft): number | undefined =>
    isPremiumAxisSource(r.src)
      ? premiumSideRef(r.src, ctx.entry, true, liveMark)
      : liveRefOf(r.src);

  const adapter: ProtectionSetAdapter<OptionExistingLeg, OptionReq> = {
    ready:
      triggers.data !== undefined &&
      (open.isError || (open.data !== undefined && !hasNextPage)),
    loadError: triggers.isError,
    loadErrorText: t('order-failed-load-conditional-orders'),
    seed: () => {
      if (!triggers.data) return undefined;
      const seeded = seedOptionProtection({
        views: triggers.data.platformSide,
        position: p,
        ctx,
        openOrderIds: openIds,
      });
      setFrozen({
        readOnly: seeded.readOnly,
        backstops: seeded.backstops,
        tpFilled: seeded.tpFilled,
      });
      return {
        drafts: seeded.drafts,
        existing: seeded.existing,
        breakeven: seeded.breakeven,
      };
    },
    firstSeed: removeLegIds?.length
      ? (seeded) => withLegsRemoved(seeded, removeLegIds)
      : undefined,
    reload: async () => {
      await Promise.allSettled([
        queryClient.refetchQueries({ queryKey: ['option-positions'] }),
        triggers.refetch(),
        open.refetch(),
      ]);
    },
    carrierOf: () => 'platform',
    locksOf: (r, st) => {
      const ex = st.existing[r.id];
      if (!ex) {
        return r.kind === 'trailing'
          ? { basis: true, exec: true, limit: true }
          : { basis: true };
      }
      const base = { kind: true, src: true, basis: true };
      return r.kind === 'trailing'
        ? { ...base, trigger: true, exec: true, limit: true }
        : base;
    },
    noteOf: (r, st) => {
      const ex = st.existing[r.id];
      const notes: ReactNode[] = [];
      const floorNote = ex?.breakevenFloor ? (
        <BreakevenFloorNote
          floor={fmtPriceExact(ex.breakevenFloor.price)}
          user={
            ex.floorUserPrice ? fmtPriceExact(ex.floorUserPrice) : undefined
          }
        />
      ) : null;
      if (!ex?.breakevenFloor && ex?.effectiveTriggerPrice) {
        notes.push(
          t('tpsl-break-even-floor-v0', {
            v0: fmtPriceExact(ex.effectiveTriggerPrice),
          }),
        );
      }
      if (ex?.clamped) notes.push(t('tpsl-option-protection-qty-clamped'));
      if (ex?.sourceOrderId) {
        notes.push(t('tpsl-option-protection-order-leg-note'));
      }
      if (!isPremiumAxisSource(r.src)) {
        const ref = ex ? ex.refPrice : liveRefOf(r.src);
        notes.push(
          ref === undefined
            ? t('tpsl-reference-price-unavailable')
            : t('tpsl-label-reference-price', {
                label: optionSourceLabel(r.src),
                price: decStr(ref, 2),
              }),
        );
      }
      const held =
        r.kind === 'fixed'
          ? breakevenFloorHint(ex?.breakevenFloor, r.trigger, (v) =>
              fmtPriceExact(v),
            )
          : undefined;
      if (!notes.length && !held && !floorNote) return null;
      return (
        <>
          {notes.length ? (
            <div className='text-[10.5px] text-faint leading-relaxed'>
              {notes.join(' · ')}
            </div>
          ) : null}
          {floorNote}
          {held ? (
            <div className='text-[11px] text-warning leading-relaxed'>
              {held}
            </div>
          ) : null}
        </>
      );
    },
    preview: (st) =>
      optionPreviewChanges({
        ...st,
        backstops: frozen?.backstops ?? [],
        positionQty: ctx.qty,
        tpFilled: frozen?.tpFilled ?? false,
      }),
    previewNote: (_preview, st) =>
      optionTakesOverOrderLegs(st)
        ? t('tpsl-option-protection-preview-note')
        : undefined,
    problem: (st) => {
      const code = optionSetProblem({
        tpFilled: frozen?.tpFilled ?? false,
        drafts: st.drafts,
        existing: st.existing,
        breakeven: st.breakeven,
        positionQty: ctx.qty,
        ctxOf: ctxOfIn(st.existing),
        refPriceOf,
      });
      if (code === undefined) return undefined;
      if (code === 'incomplete') return t('tpsl-incomplete');
      if (code === 'wrong_side') return t('tpsl-trigger-price-wrong-side');
      if (code === 'reference_unavailable') {
        return t('tpsl-reference-price-unavailable');
      }
      return optionProtectionErrorText(code);
    },
    breakevenReason: (drafts) => {
      const blocker = optionBreakevenBlocker(
        drafts,
        ctx.qty,
        frozen?.tpFilled ?? false,
      );
      if (blocker === undefined) return undefined;
      return blocker === 'breakeven_requires_premium'
        ? OPTION_RULES_LOWER_REASON_TEXT.breakeven_requires_premium
        : BREAKEVEN_BLOCKER_TEXT[blocker];
    },
    backstopPlanned: (drafts, breakeven) =>
      optionBackstopPlanned(drafts, ctx.qty, breakeven),
    request: (st, idempotencyKey) =>
      optionProtectionRequest({
        p,
        drafts: st.drafts,
        existing: st.existing,
        removed: st.removed,
        breakeven: st.breakeven,
        idempotencyKey,
        ctxOf: ctxOfIn(st.existing),
        priceDp,
      }),
    idempotencyPrefix: 'ops',
    submit,
    isStale: (e) => e instanceof TpslError && e.code === 'protection_stale',
    itemText: optionProtectionItemText,
    normalize: (next) =>
      next.map((r) =>
        r.kind === 'trailing' && r.exec !== 'market'
          ? { ...r, exec: 'market' }
          : r,
      ),
    editor: (st) => ({
      ctx: premiumCtx(ctx),
      base: s.asset,
      quote: s.unit,
      priceDp,
      exactSummaryPrice: true,
      fmtPnl: fmtPnlNum,
      refPrice: liveMark,
      refLabel: t('tpsl-reference-price'),
      ctxOf: ctxOfIn(st.existing),
      refPriceOf,
      hidePnlOf: (r) => !isPremiumAxisSource(r.src),
      factsOf: (r) => {
        const ex = st.existing[r.id];
        if (!ex) return {};
        return {
          anchored: isPremiumAxisSource(ex.src) || ex.refPrice !== undefined,
          triggerDirection: ex.triggerDirection,
          activationPrice: ex.shownActivation,
        };
      },
      kinds: ['fixed', 'trailing'],
      addKinds: ['fixed', 'trailing'],
      maxPerSide: PERP_RULES_MAX_STAGES,
      slTrailsFromEntry: true,
      overAllocation: 'firstCome',
      limitMode: 'offsetPct',
      sources: tpslTriggerSources(),
      newRuleInit: optionNewRuleInit([...st.drafts]),
      limitPrefill: OPTION_LIMIT_OFFSET_PREFILL,
      sideHelp: SIDE_HELP,
      qtyField: closeQty.field,
      qtyAlloc: closeQty.alloc,
      footnote: t('tpsl-option-protection-footnote'),
    }),
    header: (st) => {
      const prefilled = Boolean(removeLegIds?.length) && st.removed.length > 0;
      const detaches = templateBoundOrders(p, st.existing).length > 0;
      if (!prefilled && !detaches) return null;
      return (
        <div className='mb-3 flex flex-col gap-1.5 rounded-md border border-input p-3 text-[11px] text-muted-foreground leading-relaxed'>
          {prefilled ? (
            <span>{t('tpsl-option-protection-removal-prefilled')}</span>
          ) : null}
          {detaches ? (
            <span>{t('tpsl-option-protection-detaches-template')}</span>
          ) : null}
        </div>
      );
    },
    tick: undefined,
  };
  return { adapter, frozen };
}

const SIDE_HELP = {
  tp: t('tpsl-tp-side-rules-help'),
  sl: t('tpsl-sl-side-rules-help'),
};

const READ_ONLY_REASON_TEXT: Record<OptionReadOnlyReason, string> = {
  pending: t('tpsl-option-protection-ro-pending'),
  triggered: t('tpsl-option-protection-ro-triggered'),
  plan_pending: t('tpsl-option-protection-ro-plan-pending'),
  source_open: t('tpsl-option-protection-ro-source-open'),
  source_unknown: t('tpsl-option-protection-ro-source-unknown'),
  qty_unknown: t('tpsl-option-protection-ro-qty-unknown'),
  shape_unsupported: t('tpsl-option-protection-ro-shape-unsupported'),
  unreadable: t('tpsl-option-protection-ro-unreadable'),
};

function legLine(v: ConditionalOrderView): string {
  const side = v.kind === 'tp' ? t('perp-take-profit') : t('perp-stop-loss');
  const kind = v.trailing ? `（${t('tpsl-trailing')}）` : '';
  const src = optionSourceOfTrigger(v.trigger);
  const where = v.trigger
    ? `${src ? optionSourceLabel(src) : v.trigger.source} ${fmtPriceExact(v.trigger.price)}`
    : '—';
  return `${side}${kind} · ${where}`;
}

function ReadOnlyLegs({
  legs,
  backstops,
}: {
  legs: readonly OptionReadOnlyLeg[];
  backstops: readonly ConditionalOrderView[];
}) {
  if (!legs.length && !backstops.length) return null;
  return (
    <div className='mt-3 rounded-md border border-input'>
      <div className='px-2.5 pt-2 text-[11px] text-muted-foreground'>
        {t('tpsl-option-protection-read-only-title')}
      </div>
      {legs.map((l, i) => (
        <div
          key={l.id}
          className={cn(
            'flex flex-col gap-0.5 p-2.5 text-xs',
            i ? 'border-border border-t' : '',
          )}
        >
          <span className='font-mono text-[11px]'>{legLine(l.view)}</span>
          <span className='text-[10.5px] text-faint'>
            {READ_ONLY_REASON_TEXT[l.reason]}
          </span>
        </div>
      ))}
      {backstops.map((b, i) => {
        const armed = backstopArmedPrice(b.trigger?.price);
        return (
          <div
            key={b.id}
            className={cn(
              'flex items-baseline justify-between gap-2 p-2.5 text-xs',
              i || legs.length ? 'border-border border-t' : '',
            )}
          >
            <BackstopName className='font-semibold text-down' />
            <span
              className={cn(
                'text-[11px]',
                armed === undefined ? 'text-faint' : 'font-mono',
              )}
            >
              {backstopStateText(
                armed === undefined
                  ? undefined
                  : t('tpsl-trigger-triggerprice', {
                      triggerPrice: fmtPriceExact(armed),
                    }),
              )}
            </span>
          </div>
        );
      })}
    </div>
  );
}
