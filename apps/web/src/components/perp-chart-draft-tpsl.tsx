import { useCallback, useMemo, useState } from 'react';
import { toast } from 'react-toastify';
import { t } from '@/i18n';
import { fmtSize } from '@/lib/perp-format';
import { decimalsOf } from '@/lib/price-format';
import { useDraftRisk } from '@/lib/trade-prefs';
import {
  beyondLiqText,
  type DraftRiskSizing,
  draftMargin,
  draftRiskBlock,
  draftRiskRewardText,
  draftRiskState,
  exceedsMaxOpen,
  isFirstDraftLeg,
  marginShortText,
  marginText,
  overMarginBand,
  pairedDraftLeg,
  riskSizedQty,
  riskSizeText,
  riskZone,
  withOverBand,
} from '@/lib/vela/draft-risk';
import {
  DRAFT_SPLIT_BUTTON,
  DRAFT_SPLIT_PREVIEW_KEY,
  type DraftLegRef,
  type DraftTpsl,
  type DraftTpTier,
  draftLegDroppedText,
  draftLegKey,
  draftLegLine,
  draftLegOfButton,
  draftLegOfKey,
  draftLegRefusal,
  draftLegText,
  draftLegZone,
  draftTierSplit,
  draftTotalSteps,
  draftTpslButtons,
  mergeDraftTiers,
  mergedRatio,
  pruneDraftTpsl,
  ratioOfSteps,
  splitDraftTier,
  tierPlusSteps,
  withDraftLeg,
} from '@/lib/vela/draft-tpsl';
import type { OrderLineDraw } from '@/lib/vela/order-layer';
import { snapPriceToTick } from '@/lib/vela/order-lines';
import type { DragLeg } from '@/lib/vela/tpsl-drag';
import { type SplitGrid, tpSplitRatioOf } from '@/lib/vela/tpsl-split';
import {
  type SplitDrop,
  splitDropTarget,
  splitSnapTolerance,
} from '@/lib/vela/tpsl-split-drag';
import { usePerpTpSplitPct } from '@/stores/ui';
import type { ChartPick } from './perp-chart-pick-order';

const NO_BUTTONS: NonNullable<OrderLineDraw['buttons']> = [];
const NO_LINES: OrderLineDraw[] = [];
const PAIR_PREVIEW_KEY = 'draft:drag-pair';
const WHO = 'draft';

const tierLevel = (x: DraftTpTier) => ({
  key: draftLegKey({ leg: 'tp', id: x.id }),
  kind: 'tp' as const,
  who: WHO,
  price: Number(x.price),
  id: x.id,
});
type TierLevel = ReturnType<typeof tierLevel>;

type Drag =
  | { kind: 'fresh'; leg: DragLeg; price: number }
  | {
      kind: 'move';
      ref: DraftLegRef;
      price: number;
      drop: SplitDrop<TierLevel>;
    }
  | { kind: 'split'; id: number; price: number; drop: SplitDrop<TierLevel> };

export function useChartDraftTpsl({
  draft,
  setDraft,
  dragPrice,
  tick,
  qty,
  grid,
  always,
  compact,
  risk,
}: {
  draft: ChartPick | undefined;
  setDraft: (
    next: (cur: ChartPick | undefined) => ChartPick | undefined,
  ) => void;
  dragPrice: number | undefined;
  tick: string | undefined;
  qty: number | undefined;
  grid: SplitGrid | undefined;
  always: boolean;
  compact: boolean;
  risk: {
    leverage: number;
    marginMode: 'cross' | 'isolated';
    maxQty: number;
    available: number;
    base: string;
    quote: string;
    feeRate?: number | undefined;
  };
}) {
  const [drag, setDrag] = useState<Drag | null>(null);
  const [hoveredLeg, setHoveredLeg] = useState<DragLeg>();
  const [hoveredTier, setHoveredTier] = useState<number>();
  const [hoveredSplit, setHoveredSplit] = useState<number>();
  const splitPct = usePerpTpSplitPct();
  const ratio = tpSplitRatioOf(splitPct);

  const editable = draft !== undefined && draft.confirmed !== true;
  const anchor = dragPrice ?? Number(draft?.price);
  const tpsl = draft?.tpsl;
  const tiers = tpsl?.tp;
  const prefs = useDraftRisk();
  const sizing = draft?.risk;
  const riskOn = (prefs.enabled || sizing?.lossUnit === true) && editable;
  const side = draft?.order.side ?? 'buy';
  const riskState = useMemo(
    () =>
      riskOn
        ? draftRiskState({
            side,
            anchor,
            tpsl,
            sizing,
            leverage: risk.leverage,
            grid,
            feeRate: risk.feeRate,
          })
        : undefined,
    [riskOn, side, anchor, tpsl, sizing, risk.leverage, grid, risk.feeRate],
  );
  const riskQty = riskState?.qty;
  const sizeQty = riskQty !== undefined ? Number(riskQty) || undefined : qty;
  const total = grid ? draftTotalSteps(sizeQty, grid) : 0;

  const order = draft?.order;
  const confirmed = draft?.confirmed === true;
  const buttons = useMemo(
    () =>
      editable && drag === null && dragPrice === undefined
        ? draftTpslButtons(tpsl)
        : NO_BUTTONS,
    [editable, drag, dragPrice, tpsl],
  );
  const bandLoss =
    sizing?.lossAmount ??
    (riskOn && prefs.mode === 'amount' && isFirstDraftLeg(tpsl)
      ? prefs.lossAmount
      : undefined);
  const lotSize = grid?.lotSize ?? 0;
  const overBand = useMemo(
    () =>
      riskOn && bandLoss !== undefined
        ? overMarginBand({
            side,
            anchor,
            lossAmount: bandLoss,
            maxQty: risk.maxQty,
            lotSize,
            feeRate: risk.feeRate,
          })
        : undefined,
    [riskOn, bandLoss, side, anchor, risk.maxQty, lotSize, risk.feeRate],
  );
  const zone = useMemo(
    () =>
      order && editable && drag === null && hoveredLeg !== undefined
        ? hoveredLeg === 'sl'
          ? withOverBand(draftLegZone(order, 'sl', anchor), overBand)
          : draftLegZone(order, hoveredLeg, anchor)
        : undefined,
    [order, editable, drag, hoveredLeg, anchor, overBand],
  );

  const canSplit = (id: number) =>
    grid !== undefined &&
    draftTierSplit(tiers ?? [], id, ratio, total, grid) !== undefined;

  const pairOf = useCallback(
    (
      cur: DraftTpsl | undefined,
      leg: DragLeg,
      price: number,
    ): { leg: DragLeg; price: number } | undefined =>
      riskOn && isFirstDraftLeg(cur)
        ? pairedDraftLeg({
            prefs,
            side,
            leg,
            price,
            anchor,
            leverage: risk.leverage,
            tick,
          })
        : undefined,
    [riskOn, prefs, side, anchor, risk.leverage, tick],
  );
  const sizeLabel = useCallback(
    (q: string): string => {
      const margin = draftMargin(q, anchor, risk.leverage);
      if (exceedsMaxOpen(q, risk.maxQty))
        return marginShortText({
          margin,
          available: risk.available,
          maxQty: risk.maxQty,
          names: risk,
        });
      const size = t('perp-chart-draft-risk-size-label-v0', {
        v0: `${q || '0'} ${risk.base}`,
      });
      return margin === undefined
        ? size
        : `${size}  ${marginText(margin, risk.quote)}`;
    },
    [risk, anchor],
  );
  const slSuffix = useCallback(
    (px: number, sized: boolean): string => {
      if (!riskOn) return '';
      let out = '';
      if (sized && sizing && grid) {
        const q = riskSizedQty({
          side,
          lossAmount: sizing.lossAmount,
          anchor,
          sl: px,
          grid,
          feeRate: risk.feeRate,
        });
        out += `  ${sizeLabel(q)}`;
      }
      const liq = riskState?.liquidation;
      if (liq !== undefined && (side === 'buy' ? px <= liq : px >= liq))
        out += `  ${beyondLiqText(liq, tick, risk.marginMode)}`;
      return out;
    },
    [
      riskOn,
      sizing,
      grid,
      side,
      anchor,
      sizeLabel,
      risk.marginMode,
      riskState,
      tick,
      risk.feeRate,
    ],
  );

  const lines = useMemo(() => {
    if (!order) return NO_LINES;
    const out: OrderLineDraw[] = [];
    const phase = confirmed ? 'placing' : 'idle';
    const opts = compact ? { compact: true } : {};
    const split =
      drag?.kind === 'split' && grid
        ? draftTierSplit(tiers ?? [], drag.id, ratio, total, grid)
        : undefined;
    const into =
      drag && drag.kind !== 'fresh' && drag.drop.kind === 'merge'
        ? drag.drop.into.id
        : undefined;
    const tierById = (id: number) => tiers?.find((x) => x.id === id);
    for (const x of tiers ?? []) {
      const ref = { leg: 'tp', id: x.id } as const;
      const moving =
        drag?.kind === 'move' && drag.ref.leg === 'tp' && drag.ref.id === x.id;
      if (moving) {
        const target = drag.drop.kind === 'merge' ? drag.drop.into : undefined;
        const merged = target ? tierById(target.id) : undefined;
        out.push(
          draftLegLine({
            order,
            ref,
            leg: 'tp',
            price: target ? target.price : drag.price,
            anchor,
            tick,
            phase: 'dragging',
            ratio: x.ratio,
            ...opts,
            ...(merged && target
              ? {
                  label: t('perp-chart-split-merge-into', {
                    v0: draftLegText(order, 'tp', target.price, anchor, tick, {
                      ratio: mergedRatio(merged, x.ratio),
                      ...opts,
                    }),
                  }),
                  highlighted: true,
                }
              : { zone: draftLegZone(order, 'tp', anchor) }),
          }),
        );
        continue;
      }
      const forking = drag?.kind === 'split' && drag.id === x.id;
      const showSplit =
        phase === 'idle' &&
        drag === null &&
        dragPrice === undefined &&
        (always || hoveredTier === x.id) &&
        grid !== undefined &&
        draftTierSplit(tiers ?? [], x.id, ratio, total, grid) !== undefined;
      out.push(
        draftLegLine({
          order,
          ref,
          leg: 'tp',
          price: Number(x.price),
          anchor,
          tick,
          phase: forking ? 'dragging' : phase,
          ratio: forking && split ? ratioOfSteps(split.rest, total) : x.ratio,
          ...opts,
          highlighted: into === x.id,
          ...(showSplit
            ? {
                buttons: [
                  { id: DRAFT_SPLIT_BUTTON, text: '+TP', tone: 'up' as const },
                ],
              }
            : {}),
          ...(hoveredSplit === x.id && drag === null
            ? { zone: draftLegZone(order, 'tp', anchor) }
            : {}),
        }),
      );
    }
    if (tpsl?.sl !== undefined) {
      const moving = drag?.kind === 'move' && drag.ref.leg === 'sl';
      const px = moving ? drag.price : Number(tpsl.sl);
      const extra = slSuffix(px, moving);
      out.push(
        draftLegLine({
          order,
          ref: { leg: 'sl' },
          leg: 'sl',
          price: px,
          anchor,
          tick,
          phase: moving ? 'dragging' : phase,
          ...opts,
          ...(moving
            ? {
                zone: withOverBand(draftLegZone(order, 'sl', anchor), overBand),
              }
            : {}),
          ...(extra
            ? {
                label: `${draftLegText(order, 'sl', px, anchor, tick, opts)}${extra}`,
              }
            : {}),
        }),
      );
    }
    const pair =
      drag?.kind === 'fresh' ? pairOf(tpsl, drag.leg, drag.price) : undefined;
    if (drag?.kind === 'fresh' && !pair) {
      const extra =
        drag.leg === 'sl' ? slSuffix(drag.price, sizing !== undefined) : '';
      out.push(
        draftLegLine({
          order,
          leg: drag.leg,
          price: drag.price,
          anchor,
          tick,
          phase: 'dragging',
          ...opts,
          zone:
            drag.leg === 'sl'
              ? withOverBand(draftLegZone(order, 'sl', anchor), overBand)
              : draftLegZone(order, drag.leg, anchor),
          ...(extra
            ? {
                label: `${draftLegText(order, drag.leg, drag.price, anchor, tick, opts)}${extra}`,
              }
            : {}),
        }),
      );
    } else if (drag?.kind === 'fresh' && pair) {
      const tpPx = drag.leg === 'tp' ? drag.price : pair.price;
      const slPx = drag.leg === 'sl' ? drag.price : pair.price;
      const rr = draftRiskRewardText(side, anchor, tpPx, slPx);
      const q =
        prefs.mode === 'amount' && grid
          ? riskSizedQty({
              side,
              lossAmount: prefs.lossAmount,
              anchor,
              sl: slPx,
              grid,
              feeRate: risk.feeRate,
            })
          : undefined;
      const sizeNote = q === undefined ? '' : `  ${sizeLabel(q)}`;
      const liq = riskState?.liquidation;
      const liqNote =
        liq !== undefined && (side === 'buy' ? slPx <= liq : slPx >= liq)
          ? `  ${beyondLiqText(liq, tick, risk.marginMode)}`
          : '';
      const both = [
        { leg: drag.leg, px: drag.price, key: undefined },
        { leg: pair.leg, px: pair.price, key: PAIR_PREVIEW_KEY },
      ];
      for (const { leg, px, key } of both)
        out.push(
          draftLegLine({
            order,
            leg,
            price: px,
            anchor,
            tick,
            phase: 'dragging',
            ...opts,
            ...(key ? { key } : {}),
            zone:
              leg === 'sl'
                ? withOverBand(riskZone(leg, px, anchor), overBand)
                : riskZone(leg, px, anchor),
            label: `${draftLegText(order, leg, px, anchor, tick, opts)}${
              leg === 'tp' ? (rr ? `  ${rr}` : '') : `${sizeNote}${liqNote}`
            }`,
          }),
        );
    }
    if (drag?.kind === 'split' && split) {
      const forked = ratioOfSteps(split.forked, total);
      const target = drag.drop.kind === 'merge' ? drag.drop.into : undefined;
      const merged = target ? tierById(target.id) : undefined;
      out.push(
        draftLegLine({
          order,
          leg: 'tp',
          key: DRAFT_SPLIT_PREVIEW_KEY,
          price: target ? target.price : drag.price,
          anchor,
          tick,
          phase: 'dragging',
          ratio: forked,
          ...opts,
          ...(merged && target
            ? {
                label: t('perp-chart-split-merge-into', {
                  v0: draftLegText(order, 'tp', target.price, anchor, tick, {
                    ratio: tierPlusSteps(merged, split.forked, total),
                    ...opts,
                  }),
                }),
                highlighted: true,
              }
            : drag.drop.kind === 'self'
              ? {}
              : { zone: draftLegZone(order, 'tp', anchor) }),
        }),
      );
    }
    return out;
  }, [
    order,
    confirmed,
    tpsl,
    tiers,
    drag,
    anchor,
    tick,
    compact,
    always,
    hoveredTier,
    hoveredSplit,
    dragPrice,
    grid,
    total,
    ratio,
    pairOf,
    slSuffix,
    side,
    prefs,
    riskState,
    sizeLabel,
    risk.marginMode,
    overBand,
    sizing,
    risk.feeRate,
  ]);

  const snap = (raw: number) =>
    Number.isFinite(raw) ? snapPriceToTick(raw, tick) : undefined;
  const fmt = (px: number) => px.toFixed(decimalsOf(tick));
  const update = (
    next: (cur: ChartPick) => ChartPick['tpsl'] | 'keep',
    stamp?: (cur: ChartPick) => DraftRiskSizing | undefined,
  ): void =>
    setDraft((cur) => {
      if (!cur || cur.confirmed === true) return cur;
      const tp = next(cur);
      if (tp === 'keep') return cur;
      const fresh = stamp?.(cur);
      const { tpsl: _old, risk: oldRisk, ...rest } = cur;
      const keep = tp ? (fresh ?? oldRisk) : undefined;
      return {
        ...rest,
        ...(tp ? { tpsl: tp } : {}),
        ...(keep ? { risk: keep } : {}),
      };
    });
  const dropOf = (fromKey: string, price: number, perPx?: number) =>
    splitDropTarget(
      (tiers ?? []).map(tierLevel),
      { key: fromKey, who: WHO },
      price,
      splitSnapTolerance(tick, perPx),
    );
  const refused = (leg: DragLeg, px: number) => {
    if (!draft) return true;
    const why = draftLegRefusal(draft.order, leg, px, Number(draft.price));
    if (why) toast.warning(why);
    return why !== undefined;
  };
  const marginRefused = (
    sl: number,
    lossAmount: number | undefined,
    anchorPx = Number(draft?.price),
  ) => {
    if (!draft || lossAmount === undefined || !grid) return false;
    const q = riskSizedQty({
      side,
      lossAmount,
      anchor: anchorPx,
      sl,
      grid,
      feeRate: risk.feeRate,
    });
    if (!exceedsMaxOpen(q, risk.maxQty)) return false;
    toast.warning(
      t('perp-chart-draft-margin-short-drop-v0', {
        v0: marginShortText({
          margin: draftMargin(q, anchorPx, risk.leverage),
          available: risk.available,
          maxQty: risk.maxQty,
          names: risk,
        }),
      }),
    );
    return true;
  };
  const place = (
    ref: DraftLegRef | { leg: 'tp'; id?: undefined },
    raw: number,
  ) => {
    const px = snap(raw);
    if (!draft || px === undefined || refused(ref.leg, px)) return;
    if (ref.leg === 'sl' && riskOn && marginRefused(px, draft.risk?.lossAmount))
      return;
    update((cur) => withDraftLeg(cur.tpsl, ref, fmt(px)));
  };
  const freshRef = (leg: DragLeg) =>
    leg === 'sl' ? ({ leg: 'sl' } as const) : ({ leg: 'tp' } as const);
  const placeFresh = (leg: DragLeg, raw: number) => {
    const px = snap(raw);
    if (!draft || px === undefined || refused(leg, px)) return;
    const partner = pairOf(draft.tpsl, leg, px);
    const slPx =
      leg === 'sl' ? px : partner?.leg === 'sl' ? partner.price : undefined;
    const amount =
      partner && prefs.mode === 'amount'
        ? prefs.lossAmount
        : leg === 'sl'
          ? draft.risk?.lossAmount
          : undefined;
    if (riskOn && slPx !== undefined && marginRefused(slPx, amount)) return;
    update(
      (cur) => {
        const next = withDraftLeg(cur.tpsl, freshRef(leg), fmt(px));
        const pair = pairOf(cur.tpsl, leg, px);
        return pair
          ? withDraftLeg(next, freshRef(pair.leg), fmt(pair.price))
          : next;
      },
      (cur) =>
        prefs.mode === 'amount' && pairOf(cur.tpsl, leg, px)
          ? { lossAmount: prefs.lossAmount }
          : undefined,
    );
  };

  return {
    buttons,
    zone,
    lines,
    dragging: drag !== null,
    riskQty,
    sizeText:
      riskQty !== undefined && sizing
        ? sizing.lossUnit
          ? t('perp-chart-pick-loss-size-v0-v1', {
              v0: `${Number(riskQty) > 0 ? fmtSize(riskQty) : '0'} ${risk.base}`,
              v1: `${sizing.lossAmount} ${risk.quote}`,
            })
          : riskSizeText(riskQty, sizing.lossAmount, risk)
        : undefined,
    confirmBlock:
      riskState && grid
        ? draftRiskBlock({
            state: riskState,
            marginMode: risk.marginMode,
            minSize: grid.minSize,
            maxQty: risk.maxQty,
            base: risk.base,
          })
        : undefined,
    priceRefused: (cur: ChartPick, price: string): boolean => {
      if (!riskOn || !cur.risk) return false;
      const { tpsl: kept } = pruneDraftTpsl(cur.order, cur.tpsl, Number(price));
      return (
        kept?.sl !== undefined &&
        marginRefused(Number(kept.sl), cur.risk.lossAmount, Number(price))
      );
    },
    withPrice: (cur: ChartPick, price: string): ChartPick => {
      const { tpsl: kept, dropped } = pruneDraftTpsl(
        cur.order,
        cur.tpsl,
        Number(price),
      );
      for (const leg of dropped)
        toast.info(draftLegDroppedText(cur.order, leg));
      const { tpsl: _old, risk: oldRisk, ...rest } = cur;
      return {
        ...rest,
        price,
        ...(kept ? { tpsl: kept } : {}),
        ...(kept && oldRisk ? { risk: oldRisk } : {}),
      };
    },
    buttonDrag: {
      can: (key: string, id: string) => {
        if (!editable || drag !== null) return false;
        if (id === DRAFT_SPLIT_BUTTON) {
          const ref = draftLegOfKey(key);
          return ref?.leg === 'tp' && canSplit(ref.id);
        }
        return draftLegOfButton(id) !== undefined;
      },
      move: (key: string, id: string, raw: number, perPx?: number) => {
        const px = snap(raw);
        if (px === undefined) return;
        if (id === DRAFT_SPLIT_BUTTON) {
          const ref = draftLegOfKey(key);
          if (ref?.leg !== 'tp') return;
          setDrag({
            kind: 'split',
            id: ref.id,
            price: px,
            drop: dropOf(key, px, perPx),
          });
          return;
        }
        const leg = draftLegOfButton(id);
        if (leg) setDrag({ kind: 'fresh', leg, price: px });
      },
      end: (key: string, id: string, raw: number, perPx?: number) => {
        setDrag(null);
        if (id === DRAFT_SPLIT_BUTTON) {
          const ref = draftLegOfKey(key);
          if (ref?.leg !== 'tp') return;
          if (Number.isNaN(raw)) {
            toast.info(t('perp-chart-split-title', { v0: `${splitPct}%` }));
            return;
          }
          const px = snap(raw);
          if (px === undefined || !grid) return;
          const drop = dropOf(key, px, perPx);
          if (drop.kind === 'self') return;
          if (drop.kind === 'new' && refused('tp', px)) return;
          update((cur) => {
            const next = splitDraftTier({
              tiers: cur.tpsl?.tp ?? [],
              id: ref.id,
              ratio,
              total,
              grid,
              to:
                drop.kind === 'merge'
                  ? { into: drop.into.id }
                  : { price: fmt(px) },
            });
            if (!next) {
              toast.info(t('perp-chart-split-below-min'));
              return 'keep';
            }
            return { ...cur.tpsl, tp: next };
          });
          return;
        }
        const leg = draftLegOfButton(id);
        if (!leg) return;
        if (Number.isNaN(raw)) {
          toast.info(
            t(
              leg === 'tp'
                ? 'perp-chart-draft-tp-title'
                : 'perp-chart-draft-sl-title',
            ),
          );
          return;
        }
        placeFresh(leg, raw);
      },
      cancel: (_key: string, _id: string) => setDrag(null),
    },
    buttonTitle: (id: string) => {
      if (id === DRAFT_SPLIT_BUTTON)
        return t('perp-chart-split-title', { v0: `${splitPct}%` });
      const leg = draftLegOfButton(id);
      return leg === undefined
        ? undefined
        : t(
            leg === 'tp'
              ? 'perp-chart-draft-tp-title'
              : 'perp-chart-draft-sl-title',
          );
    },
    buttonHover: (key: string | undefined, id: string | undefined) => {
      const ref = key === undefined ? undefined : draftLegOfKey(key);
      setHoveredLeg(id === undefined ? undefined : draftLegOfButton(id));
      setHoveredSplit(
        id === DRAFT_SPLIT_BUTTON && ref?.leg === 'tp' ? ref.id : undefined,
      );
    },
    hover: (key: string | undefined) => {
      const ref = key === undefined ? undefined : draftLegOfKey(key);
      setHoveredTier(ref?.leg === 'tp' ? ref.id : undefined);
    },
    drag: {
      start: (key: string) => {
        const ref = draftLegOfKey(key);
        if (!ref) return false;
        const px =
          ref.leg === 'sl'
            ? tpsl?.sl
            : tiers?.find((x) => x.id === ref.id)?.price;
        if (px === undefined || !editable) return true;
        setDrag({
          kind: 'move',
          ref,
          price: Number(px),
          drop: { kind: 'new' },
        });
        return true;
      },
      move: (key: string, raw: number, perPx?: number) => {
        const ref = draftLegOfKey(key);
        const px = snap(raw);
        if (ref && px !== undefined)
          setDrag((d) =>
            d?.kind === 'move' && draftLegKey(d.ref) === key
              ? {
                  ...d,
                  price: px,
                  drop:
                    ref.leg === 'tp' ? dropOf(key, px, perPx) : { kind: 'new' },
                }
              : d,
          );
        return ref !== undefined;
      },
      end: (key: string, raw: number, perPx?: number) => {
        const ref = draftLegOfKey(key);
        if (!ref) return false;
        setDrag(null);
        if (!Number.isFinite(raw)) return true;
        const px = snap(raw);
        if (ref.leg === 'tp' && px !== undefined) {
          const drop = dropOf(key, px, perPx);
          if (drop.kind === 'merge') {
            update((cur) => {
              const next = mergeDraftTiers(
                cur.tpsl?.tp ?? [],
                ref.id,
                drop.into.id,
              );
              return next ? { ...cur.tpsl, tp: next } : 'keep';
            });
            return true;
          }
        }
        place(ref, raw);
        return true;
      },
    },
    close: (key: string) => {
      const ref = draftLegOfKey(key);
      if (!ref) return false;
      update((cur) => withDraftLeg(cur.tpsl, ref, null));
      return true;
    },
  };
}
