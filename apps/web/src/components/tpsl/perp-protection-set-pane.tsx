import type {
  ExchangeId,
  PerpPanelPosition,
  PerpProtectionSetRequest,
} from '@hoko/schemas';
import { canCancelAttachedPositionTpsl } from '@hoko/schemas';
import { useQueryClient } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import {
  type ProtectionSetAdapter,
  ProtectionSetPane,
  type ProtectionSetState,
} from '@/components/tpsl/protection-set-pane';
import { t } from '@/i18n';
import { useActivityTriggerOrders } from '@/lib/activity';
import { LADDER_BLOCKER_TEXT } from '@/lib/breakeven-blocker-text';
import { breakevenFloorHint } from '@/lib/breakeven-floor-hint';
import type { ProtectionLegRef } from '@/lib/chart-overlays';
import { parsePerpSymbol } from '@/lib/perp-format';
import { positionCtxOf } from '@/lib/perp-leg-drafts';
import { trackRefPrice, usePerpTrackPrices } from '@/lib/perp-market';
import {
  PerpRequestError,
  perpRejectText,
  useNativePlanUnavailable,
  usePerpPriceGrid,
  useSetPerpProtection,
} from '@/lib/perp-orders';
import {
  attachedPartnerOf,
  breakevenBlockerOf,
  breakevenOnOf,
  draftChanged,
  type ExistingLeg,
  ladderBlockerOf,
  ladderOnOf,
  liveBackstopsOf,
  type ProtectionSeed,
  previewChanges,
  protectionBackstopPlanned,
  protectionRequest,
  seedProtection,
  targetCarrierOf,
  tpFilledOf,
} from '@/lib/perp-protection-set';
import {
  limitSideProblem,
  type PositionRuleDraft,
  perpRuleSource,
  ruleComplete,
  triggerSideError,
} from '@/lib/position-tpsl-rules';
import { fmtPrice } from '@/lib/price-format';
import { labelOf } from '@/lib/trigger-source-labels';
import { planLegAmend } from '@/lib/vela/tpsl-amend';
import { BreakevenFloorNote } from './breakeven-floor-note';

export function PerpProtectionSetPane({
  position: p,
  exchange,
  tick,
  onClose,
  below,
  prefill,
  amend,
  plan,
  onApplied,
}: {
  position: PerpPanelPosition;
  exchange: ExchangeId;
  tick: string | undefined;
  onClose: () => void;
  below?: ReactNode;
  prefill?: PositionRuleDraft | undefined;
  amend?: { leg: ProtectionLegRef; trigger: string } | undefined;
  plan?:
    | ((
        seed: Pick<ProtectionSeed, 'drafts' | 'existing'>,
      ) => { drafts: PositionRuleDraft[]; removed: string[] } | undefined)
    | undefined;
  onApplied?:
    | ((req: Pick<PerpProtectionSetRequest, 'legs'>) => void)
    | undefined;
}) {
  const adapter = usePerpProtectionAdapter({
    p,
    exchange,
    tick,
    prefill,
    amend,
    plan,
  });
  return (
    <ProtectionSetPane
      adapter={adapter}
      onClose={onClose}
      below={below}
      onApplied={onApplied}
    />
  );
}

type PerpReq = ReturnType<typeof protectionRequest>;

function usePerpProtectionAdapter({
  p,
  exchange,
  tick,
  prefill,
  amend,
  plan,
}: {
  p: PerpPanelPosition;
  exchange: ExchangeId;
  tick: string | undefined;
  prefill: PositionRuleDraft | undefined;
  amend: { leg: ProtectionLegRef; trigger: string } | undefined;
  plan:
    | ((
        seed: Pick<ProtectionSeed, 'drafts' | 'existing'>,
      ) => { drafts: PositionRuleDraft[]; removed: string[] } | undefined)
    | undefined;
}): ProtectionSetAdapter<ExistingLeg, PerpReq> {
  const symbol = p.ref.symbol;
  const { base, quote } = parsePerpSymbol(symbol);
  const { priceDp, qtyDp, lotSize } = usePerpPriceGrid(exchange, symbol, tick);
  const qtyGrid = { qtyDp, lotSize };
  const ctx = positionCtxOf(p);
  const mark = Number(p.markPrice);
  const trackPrices = usePerpTrackPrices({
    exchange,
    simulated: p.simulated,
    symbol,
    fallbackMark: mark,
  });
  const refOf = (d: PositionRuleDraft) =>
    trackRefPrice(trackPrices, perpRuleSource(d.src));
  const triggers = useActivityTriggerOrders('perp');
  const nativeUnavailable = useNativePlanUnavailable(
    exchange,
    symbol,
    p.marginMode,
    p.accountId,
  );
  const submit = useSetPerpProtection();
  const queryClient = useQueryClient();
  const cancelBlocked = !canCancelAttachedPositionTpsl(exchange);

  const backstops = liveBackstopsOf(p, triggers.data);
  const tpFilled = tpFilledOf(p, triggers.data);
  const backstopLive = backstops.length > 0;
  const target = (st: ProtectionSetState<ExistingLeg>) =>
    targetCarrierOf({
      drafts: st.drafts,
      existing: st.existing,
      breakeven: st.breakeven,
      nativeUnavailable,
      backstopLive,
    });

  return {
    ready: triggers.data !== undefined,
    loadError: triggers.isError,
    loadErrorText: t('tpsl-couldnt-read-protection-legs-from-exchange'),
    seed: () => {
      const s = seedProtection(p, triggers.data, ctx);
      if (s.missing.length) {
        void triggers.refetch();
        return undefined;
      }
      return {
        drafts: s.drafts,
        existing: s.existing,
        breakeven: breakevenOnOf(p, triggers.data),
        ladder: ladderOnOf(p, triggers.data),
      };
    },
    ...(prefill !== undefined || amend !== undefined || plan !== undefined
      ? {
          firstSeed: (s: Pick<ProtectionSeed, 'drafts' | 'existing'>) => {
            let first = s.drafts;
            if (amend) {
              const amended = planLegAmend({
                seed: s,
                leg: amend.leg,
                trigger: amend.trigger,
                ctx,
              });
              if (amended.kind === 'ok') first = amended.drafts;
            }
            let gone: string[] = [];
            const planned = plan ? plan(s) : undefined;
            if (planned) {
              first = planned.drafts;
              gone = planned.removed;
            }
            return {
              drafts: prefill ? [...first, prefill] : first,
              removed: gone,
            };
          },
        }
      : {}),
    reload: async () => {
      await Promise.allSettled([
        queryClient.refetchQueries({ queryKey: ['perp-positions'] }),
        triggers.refetch(),
      ]);
    },
    partnerOf: (existing, id) => attachedPartnerOf(existing, id, exchange),
    carrierOf: (r, st) => {
      const ex = st.existing[r.id];
      if (ex) return ex.carrier;
      return target(st) === 'platform' ? 'platform' : 'plan';
    },
    locksOf: (r, st) => {
      const ex = st.existing[r.id];
      if (!ex) {
        return r.kind === 'trailing' ? { exec: true, limit: true } : {};
      }
      if (ex.carrier === 'exchange') {
        return {
          kind: true,
          qty: true,
          ...(cancelBlocked ? { remove: true } : {}),
        };
      }
      if (ex.carrier === 'plan') return { kind: true };
      return r.kind === 'trailing'
        ? { kind: true, trigger: true, exec: true, limit: true }
        : { kind: true };
    },
    noteOf: (r, st) => {
      const ex = st.existing[r.id];
      if (!ex) return null;
      const notes: string[] = [];
      const fmt = (v: string) => fmtPrice(v, tick);
      const floorNote = ex.breakevenFloor ? (
        <BreakevenFloorNote
          floor={fmt(ex.breakevenFloor.price)}
          user={ex.floorUserPrice ? fmt(ex.floorUserPrice) : undefined}
        />
      ) : null;
      if (!ex.breakevenFloor && ex.effectiveTriggerPrice) {
        notes.push(
          t('tpsl-break-even-floor-v0', {
            v0: fmt(ex.effectiveTriggerPrice),
          }),
        );
      }
      if (attachedPartnerOf(st.existing, r.id, exchange)) {
        notes.push(t('tpsl-attached-pair-goes-together'));
      }
      const held =
        r.kind === 'fixed'
          ? breakevenFloorHint(ex.breakevenFloor, r.trigger, fmt)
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
      previewChanges({
        drafts: st.drafts,
        existing: st.existing,
        removed: st.removed,
        breakeven: st.breakeven,
        nativeUnavailable,
        backstops,
        tpFilled,
        ctx,
        grid: qtyGrid,
        refPrice: mark > 0 ? mark : undefined,
        priceTick: Number(tick) > 0 ? Number(tick) : undefined,
      }),
    previewNote: (preview) =>
      preview.migrated.length || preview.target === 'platform'
        ? t('tpsl-preview-platform-note')
        : undefined,
    problem: (st) => {
      const touched = st.drafts.filter((d) => {
        const ex = st.existing[d.id];
        return !ex || draftChanged(ex.seed, d, ctx, qtyGrid);
      });
      const incomplete = touched.some(
        (d) =>
          !ruleComplete(
            d.kind === 'trailing' && d.side === 'sl' ? { ...d, pct: '0' } : d,
          ),
      );
      if (incomplete) return t('tpsl-incomplete');
      const wrongSide = touched.some((d) =>
        Boolean(triggerSideError(ctx, d, refOf(d))),
      );
      if (wrongSide) return t('tpsl-trigger-price-wrong-side');
      for (const d of st.drafts) {
        const limit = limitSideProblem(ctx, d);
        if (limit) return limit;
      }
      return undefined;
    },
    ladderReason: (drafts) => {
      const blocker = ladderBlockerOf(drafts, ctx, qtyGrid, tpFilled);
      return blocker ? LADDER_BLOCKER_TEXT[blocker] : undefined;
    },
    breakevenReason: (drafts) => {
      const blocker = breakevenBlockerOf(drafts, ctx, qtyGrid, tpFilled);
      return blocker === 'no_take_profit'
        ? t('tpsl-breakeven-needs-take-profit')
        : blocker === 'tp_closes_all'
          ? t('tpsl-breakeven-tp-closes-all')
          : undefined;
    },
    backstopPlanned: (drafts, breakeven) =>
      protectionBackstopPlanned(drafts, ctx, qtyGrid, breakeven),
    request: (st, idempotencyKey) =>
      protectionRequest({
        p,
        drafts: st.drafts,
        existing: st.existing,
        removed: st.removed,
        breakeven: st.breakeven,
        ladder: st.ladder === true,
        tpFilled,
        idempotencyKey,
        ctx,
        grid: { qtyDp, lotSize, priceDp },
      }),
    idempotencyPrefix: 'ps',
    submit,
    isStale: (e) =>
      e instanceof PerpRequestError && e.code === 'protection_stale',
    itemText: (i) => perpRejectText(i.error, exchange),
    editor: () => ({
      ctx,
      base,
      quote,
      priceDp,
      refPrice: mark > 0 ? mark : undefined,
      refPriceOf: refOf,
      refLabelOf: (d: PositionRuleDraft) =>
        labelOf({ source: perpRuleSource(d.src) }),
      sources: ['last', 'mark', 'index'],
      execs: ['market', 'limit'],
      allowQtyPct: true,
      slTrailsFromEntry: true,
      overAllocation: 'firstCome',
      footnote: t('tpsl-protection-set-footnote'),
    }),
    header: () =>
      p.tpsl === undefined ? (
        <div className='mb-3 rounded-md border border-input p-3 text-[11px] text-faint leading-relaxed'>
          {t('tpsl-exchange-legs-unreadable-list-incomplete')}
        </div>
      ) : null,
    tick,
  };
}
