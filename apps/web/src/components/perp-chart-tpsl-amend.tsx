import type { ExchangeId, PerpPanelPosition } from '@hoko/schemas';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'react-toastify';
import { PerpPositionTpslDialog } from '@/components/tpsl/perp-position-tpsl-dialog';
import { useSettleWhileBusy } from '@/hooks/use-settle-while-busy';
import { t } from '@/i18n';
import { useActivityTriggerOrders } from '@/lib/activity';
import { type PriceLevel, positionIdentity } from '@/lib/chart-overlays';
import { needsConfirmNow } from '@/lib/confirm-prefs';
import { positionCtxOf } from '@/lib/perp-leg-drafts';
import {
  PerpRequestError,
  usePerpPriceGrid,
  useSetPerpProtection,
} from '@/lib/perp-orders';
import {
  breakevenOnOf,
  ladderOnOf,
  protectionRequest,
  seedProtection,
  tpFilledOf,
} from '@/lib/perp-protection-set';
import { decimalsOf, fmtPrice } from '@/lib/price-format';
import type { OrderLineDraw } from '@/lib/vela/order-layer';
import { snapPriceToTick } from '@/lib/vela/order-lines';
import {
  amendedLinePrice,
  amendMergeTarget,
  decorateMergesInFlight,
  decorateTpslDrag,
  dragLockReason,
  floorHeldDropText,
  planLegAmend,
  sentTriggerOf,
  settleTpslAmends,
  type TpslLineUi,
  tpslDraggable,
} from '@/lib/vela/tpsl-amend';
import { type ChartPosition, dropRefusal } from '@/lib/vela/tpsl-drag';
import { planMerge } from '@/lib/vela/tpsl-split';
import {
  mergeIntoText,
  type SplitInFlight,
  settleSplits,
  splitBlockedText,
  splitNeedsEditor,
} from '@/lib/vela/tpsl-split-drag';
import { ModalSheet } from './modal-sheet';
import { useTpslPlanSeeds } from './perp-chart-tpsl-split';

export function useChartTpslAmend({
  exchange,
  symbol,
  tick,
  positions,
  protection,
  stale,
  readOnly,
  othersBusy,
}: {
  exchange: ExchangeId | undefined;
  symbol: string;
  tick: string | undefined;
  positions: readonly ChartPosition[];
  protection: readonly PriceLevel[];
  stale: boolean;
  readOnly: boolean;
  othersBusy?: (who: string) => boolean;
}): {
  decorate: (lines: readonly OrderLineDraw[]) => OrderLineDraw[];
  drag: {
    start: (key: string) => void;
    move: (key: string, price: number, perPx?: number) => void;
    end: (key: string, price: number, perPx?: number) => void;
  };
  lineTitle: (key: string) => string | undefined;
  openEditor: { can: (key: string) => boolean; open: (key: string) => void };
  tapEdit: { can: (key: string) => boolean; open: (key: string) => void };
  busyWhos: ReadonlySet<string>;
  dialogs: ReactNode;
} {
  const [ui, setUi] = useState<ReadonlyMap<string, TpslLineUi>>(
    () => new Map(),
  );
  const [opening, setOpening] = useState<{
    key: string;
    price: number;
    trigger: string;
    direct: boolean;
    submitted?: boolean;
    level: PriceLevel;
    position: ChartPosition;
  } | null>(null);
  const protectionRef = useRef(protection);
  protectionRef.current = protection;
  const levelOf = (key: string) =>
    protectionRef.current.find((l) => l.key === key);
  const positionOf = (lv: PriceLevel | undefined) =>
    lv?.who === undefined
      ? undefined
      : positions.find((p) => positionIdentity(p) === lv.who);

  const { triggers, seeds, grid, submitPlan } = useTpslPlanSeeds({
    exchange,
    symbol,
    tick,
    positions,
  });
  const [merges, setMerges] = useState<readonly SplitInFlight[]>([]);
  const [merging, setMerging] = useState<{
    from: PriceLevel;
    into: PriceLevel;
    position: ChartPosition;
    flight: Omit<SplitInFlight, 'since'>;
  } | null>(null);
  const [mergeAsk, setMergeAsk] = useState<{
    key: string;
    from: PriceLevel;
    into: PriceLevel;
    position: ChartPosition;
    price: number;
  } | null>(null);
  const positionsRef = useRef(positions);
  positionsRef.current = positions;
  const settleMerges = () =>
    setMerges((prev) =>
      prev.length === 0
        ? prev
        : settleSplits(
            prev,
            protectionRef.current,
            new Set(positionsRef.current.map(positionIdentity)),
            tick,
            Date.now(),
          ),
    );
  // biome-ignore lint/correctness/useExhaustiveDependencies: reads refs; settle whenever the lists change
  useEffect(settleMerges, [protection, positions]);
  useSettleWhileBusy(merges.length > 0, settleMerges);
  const landMerge = (f: Omit<SplitInFlight, 'since'>) =>
    setMerges((prev) => [
      ...prev.filter((m) => m.from.key !== f.from.key),
      { ...f, since: Date.now() },
    ]);
  const forgetMerge = (f: Omit<SplitInFlight, 'since'>) =>
    setMerges((prev) => prev.filter((m) => m.from.key !== f.from.key));

  useEffect(() => {
    setUi((prev) => settleTpslAmends(prev, protection, Date.now()));
  }, [protection]);
  const busy = [...ui.values()].some((u) => u.phase === 'amending');
  useSettleWhileBusy(busy, () =>
    setUi((prev) => settleTpslAmends(prev, protectionRef.current, Date.now())),
  );

  const busyWhos = useMemo(() => {
    const out = new Set<string>();
    for (const m of merges) out.add(m.who);
    if (merging?.from.who) out.add(merging.from.who);
    if (mergeAsk?.from.who) out.add(mergeAsk.from.who);
    if (opening?.level.who) out.add(opening.level.who);
    for (const [key, u] of ui) {
      if (u.phase !== 'amending') continue;
      const who = protection.find((l) => l.key === key)?.who;
      if (who) out.add(who);
    }
    return out;
  }, [merges, merging, mergeAsk, opening, ui, protection]);

  const canAct = !readOnly && !stale && exchange !== undefined;
  const decorate = useMemo(
    () => (lines: readonly OrderLineDraw[]) =>
      decorateMergesInFlight(
        decorateTpslDrag(lines, {
          levels: protection,
          ui,
          canAct:
            canAct && opening === null && merging === null && mergeAsk === null,
          tick,
        }).map((l) =>
          l.draggable &&
          busyWhos.size > 0 &&
          busyWhos.has(protection.find((x) => x.key === l.key)?.who ?? '')
            ? { ...l, draggable: false }
            : l,
        ),
        merges,
        tick,
      ),
    [
      protection,
      ui,
      canAct,
      opening,
      merging,
      mergeAsk,
      merges,
      tick,
      busyWhos,
    ],
  );

  const set = (key: string, u: TpslLineUi | undefined) =>
    setUi((prev) => {
      const next = new Map(prev);
      if (u) next.set(key, u);
      else next.delete(key);
      return next;
    });

  const planMergeNow = (from: PriceLevel, into: PriceLevel) => {
    const s = from.who === undefined ? undefined : seeds.get(from.who);
    if (!s || !exchange || !from.who) {
      toast.warning(t('perp-chart-tpsl-loading'));
      return undefined;
    }
    const plan = planMerge({
      from,
      into,
      seed: s.seed,
      ctx: s.ctx,
      grid,
      exchange,
      breakevenOn: s.breakevenOn,
      tpFilled: s.tpFilled,
    });
    if (plan.kind === 'blocked') {
      toast.warning(splitBlockedText(plan.reason));
      return undefined;
    }
    return { s, plan, who: from.who, exchange };
  };

  const askMerge = (
    key: string,
    from: PriceLevel,
    into: PriceLevel,
    held: ChartPosition,
    price: number,
    perPx: number | undefined,
  ) => {
    if (!planMergeNow(from, into)) {
      set(key, undefined);
      return;
    }
    set(key, { phase: 'dragging', price: into.price, perPx });
    setMergeAsk({ key, from, into, position: held, price });
  };

  const mergeOnto = (
    key: string,
    from: PriceLevel,
    into: PriceLevel,
    held: ChartPosition,
  ) => {
    const planned = planMergeNow(from, into);
    if (!planned) {
      set(key, undefined);
      return;
    }
    const { s, plan } = planned;
    const posQty = into.estBasis?.positionQuantity ?? s.ctx.qty;
    const intoQty = into.estBasis?.quantity;
    const flight: Omit<SplitInFlight, 'since'> = {
      who: planned.who,
      from: { key: from.key, qty: from.estBasis?.quantity, price: from.price },
      ...(intoQty !== undefined && intoQty >= posQty - 1e-12
        ? {}
        : { into: { key: into.key, qty: intoQty, price: into.price } }),
      before: [],
    };
    if (splitNeedsEditor(plan, false)) {
      setMerging({ from, into, position: held, flight });
      return;
    }
    set(key, undefined);
    landMerge(flight);
    submitPlan(held, s, plan, () => forgetMerge(flight));
  };

  const reprice = (
    key: string,
    lv: PriceLevel,
    held: ChartPosition,
    px: number,
    confirmed: boolean,
  ) => {
    if (!lv.leg) {
      set(key, undefined);
      return;
    }
    const why = dropRefusal(held, lv.leg.side, px, lv.source ?? 'mark');
    if (why) {
      toast.warning(why);
      set(key, undefined);
      return;
    }
    set(key, { phase: 'dragging', price: px });
    setOpening({
      key,
      level: lv,
      position: held,
      price: px,
      trigger: px.toFixed(decimalsOf(tick)),
      direct: confirmed || !needsConfirmNow('drag-amend'),
    });
  };

  const splitBusy = (key: string) => {
    const who = levelOf(key)?.who;
    return (
      who !== undefined && (othersBusy?.(who) === true || busyWhos.has(who))
    );
  };
  const drag = {
    start: (key: string) => {
      if (splitBusy(key)) return;
      const lv = levelOf(key);
      if (lv) set(key, { phase: 'dragging', price: lv.price });
    },
    move: (key: string, raw: number, perPx?: number) => {
      if (splitBusy(key)) return;
      const px = snapPriceToTick(raw, tick);
      if (px !== undefined) set(key, { phase: 'dragging', price: px, perPx });
    },
    end: (key: string, raw: number, perPx?: number) => {
      if (splitBusy(key)) {
        set(key, undefined);
        return;
      }
      const lv = levelOf(key);
      const px = Number.isFinite(raw) ? snapPriceToTick(raw, tick) : undefined;
      const position = positionOf(lv);
      const into =
        lv && position && px !== undefined
          ? amendMergeTarget(protectionRef.current, lv, px, tick, perPx)
          : undefined;
      if (lv && position && into && px !== undefined) {
        askMerge(key, lv, into, position, px, perPx);
        return;
      }
      if (!lv?.leg || !position || px === undefined || px === lv.price) {
        set(key, undefined);
        return;
      }
      reprice(key, lv, position, px, false);
    },
  };

  const [editing, setEditing] = useState<PerpPanelPosition | null>(null);
  const openEditor = {
    can: (key: string) =>
      canAct &&
      opening === null &&
      merging === null &&
      mergeAsk === null &&
      editing === null &&
      positionOf(levelOf(key)) !== undefined,
    open: (key: string) => {
      const position = positionOf(levelOf(key));
      if (position && canAct) setEditing(position);
    },
  };
  const canTapEdit = (key: string) => {
    const lv = levelOf(key);
    return (
      !stale &&
      exchange !== undefined &&
      opening === null &&
      merging === null &&
      mergeAsk === null &&
      editing === null &&
      lv?.who !== undefined &&
      !busyWhos.has(lv.who) &&
      othersBusy?.(lv.who) !== true &&
      positionOf(lv) !== undefined
    );
  };
  const tapEdit = {
    can: canTapEdit,
    open: (key: string) => {
      const position = positionOf(levelOf(key));
      if (position && canTapEdit(key)) setEditing(position);
    },
  };
  const editingGone =
    editing !== null &&
    !positions.some((p) => positionIdentity(p) === positionIdentity(editing));
  useEffect(() => {
    if (editingGone) setEditing(null);
  }, [editingGone]);

  const lineTitle = (key: string) => {
    const lv = levelOf(key);
    return lv && !tpslDraggable(lv) ? dragLockReason(lv) : undefined;
  };

  const level = opening ? levelOf(opening.key) : undefined;
  const position = positionOf(level);
  useEffect(() => {
    if (!opening || opening.submitted || (level && position)) return;
    const gone = opening.key;
    setUi((prev) => {
      if (!prev.has(gone)) return prev;
      const next = new Map(prev);
      next.delete(gone);
      return next;
    });
    setOpening(null);
    toast.info(t('perp-chart-tpsl-gone'));
  }, [opening, level, position]);

  const markAmending = (key: string, price: number, from: number) => {
    if (price === from) set(key, undefined);
    else set(key, { phase: 'amending', price, since: Date.now() });
    setOpening((o) => (o && o.key === key ? { ...o, submitted: true } : o));
  };
  const closeOpening = (key: string) => {
    setUi((prev) => {
      if (prev.get(key)?.phase !== 'dragging') return prev;
      const next = new Map(prev);
      next.delete(key);
      return next;
    });
    setOpening(null);
  };

  const mergingGone =
    merging !== null &&
    !positions.some((p) => positionIdentity(p) === merging.from.who);
  const askGone =
    mergeAsk !== null &&
    !positions.some((p) => positionIdentity(p) === mergeAsk.from.who);
  useEffect(() => {
    if (mergingGone && merging) {
      set(merging.from.key, undefined);
      setMerging(null);
      toast.info(t('perp-chart-position-gone'));
    }
    if (askGone && mergeAsk) {
      set(mergeAsk.key, undefined);
      setMergeAsk(null);
      toast.info(t('perp-chart-position-gone'));
    }
  });

  let dialogs: ReactNode = null;
  const shownLevel = opening?.submitted ? opening.level : level;
  const shownPosition = opening?.submitted ? opening.position : position;
  const shownLeg = shownLevel?.leg;
  if (opening && shownLevel && shownLeg && shownPosition && exchange) {
    const { key, price, trigger } = opening;
    dialogs = opening.direct ? (
      <ChartTpslAmend
        key={`${key}:${trigger}`}
        level={shownLevel}
        position={shownPosition}
        exchange={exchange}
        tick={tick}
        trigger={trigger}
        onSubmitted={() => {
          const held = floorHeldDropText(shownLevel, price, tick);
          if (held) toast.info(held);
          markAmending(
            key,
            amendedLinePrice(shownLevel, price),
            shownLevel.price,
          );
        }}
        onFailed={() => set(key, undefined)}
        onClose={() => closeOpening(key)}
      />
    ) : (
      <PerpPositionTpslDialog
        key={`${key}:${trigger}`}
        position={shownPosition}
        exchange={exchange}
        tick={tick}
        amend={{ leg: shownLeg, trigger }}
        onApplied={(req) => {
          const sent = sentTriggerOf(req, shownLeg);
          if (sent !== undefined && Number(sent) !== shownLevel.price)
            markAmending(
              key,
              amendedLinePrice(shownLevel, Number(sent)),
              shownLevel.price,
            );
          else set(key, undefined);
        }}
        onClose={() => closeOpening(key)}
      />
    );
  }

  if (!dialogs && mergeAsk) {
    const { key, from, into, position: held, price } = mergeAsk;
    dialogs = (
      <ChartTpslMergeAsk
        from={from}
        into={into}
        price={price}
        tick={tick}
        onMerge={() => {
          setMergeAsk(null);
          mergeOnto(key, from, into, held);
        }}
        onReprice={() => {
          setMergeAsk(null);
          reprice(key, from, held, price, true);
        }}
        onDiscard={() => {
          setMergeAsk(null);
          set(key, undefined);
        }}
      />
    );
  }

  if (!dialogs && merging && exchange) {
    const { from, into, position: was, flight } = merging;
    const current =
      positions.find((p) => positionIdentity(p) === from.who) ?? was;
    const closeMerge = () => {
      set(from.key, undefined);
      setMerging(null);
    };
    dialogs = (
      <PerpPositionTpslDialog
        key={`merge:${from.key}:${into.key}`}
        position={current}
        exchange={exchange}
        tick={tick}
        plan={(seed) => {
          const plan = planMerge({
            from,
            into,
            seed,
            ctx: positionCtxOf(current),
            grid,
            exchange,
            breakevenOn: breakevenOnOf(current, triggers.data),
            tpFilled: tpFilledOf(current, triggers.data),
          });
          return plan.kind === 'ok'
            ? { drafts: plan.drafts, removed: plan.removed }
            : undefined;
        }}
        onApplied={() => {
          set(from.key, undefined);
          landMerge(flight);
        }}
        onClose={closeMerge}
      />
    );
  }

  if (!dialogs && editing && exchange) {
    const current =
      positions.find(
        (p) => positionIdentity(p) === positionIdentity(editing),
      ) ?? editing;
    dialogs = (
      <PerpPositionTpslDialog
        position={current}
        exchange={exchange}
        tick={tick}
        onClose={() => setEditing(null)}
      />
    );
  }

  return { decorate, drag, lineTitle, openEditor, tapEdit, busyWhos, dialogs };
}

function ChartTpslAmend({
  level,
  position,
  exchange,
  tick,
  trigger,
  onSubmitted,
  onFailed,
  onClose,
}: {
  level: PriceLevel;
  position: ChartPosition;
  exchange: ExchangeId;
  tick: string | undefined;
  trigger: string;
  onSubmitted: () => void;
  onFailed: () => void;
  onClose: () => void;
}) {
  const triggers = useActivityTriggerOrders('perp');
  const { priceDp, qtyDp, lotSize } = usePerpPriceGrid(
    exchange,
    position.ref.symbol,
    tick,
  );
  const submit = useSetPerpProtection();
  const ctx = useMemo(() => positionCtxOf(position), [position]);
  const seed = useMemo(
    () =>
      triggers.data ? seedProtection(position, triggers.data, ctx) : undefined,
    [triggers.data, position, ctx],
  );
  const missing = seed !== undefined && seed.missing.length > 0;
  const refetched = useRef(false);
  useEffect(() => {
    if (!missing || refetched.current) return;
    refetched.current = true;
    void triggers.refetch();
  }, [missing, triggers]);

  const fired = useRef(false);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const id = setTimeout(() => {
      if (fired.current) return;
      fired.current = true;
      toast.warning(t('perp-chart-tpsl-loading'));
      closeRef.current();
    }, 10_000);
    return () => clearTimeout(id);
  }, []);

  useEffect(() => {
    if (fired.current || !seed || missing || !level.leg) return;
    fired.current = true;
    const plan = planLegAmend({ seed, leg: level.leg, trigger, ctx });
    if (plan.kind !== 'ok') {
      if (plan.kind === 'not_found') toast.info(t('perp-chart-tpsl-gone'));
      onClose();
      return;
    }
    const breakevenOn = breakevenOnOf(position, triggers.data);
    const req = protectionRequest({
      p: position,
      drafts: plan.drafts,
      existing: seed.existing,
      removed: [],
      breakeven: breakevenOn,
      ladder: ladderOnOf(position, triggers.data),
      tpFilled: tpFilledOf(position, triggers.data),
      idempotencyKey: `ps-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
      ctx,
      grid: { qtyDp, lotSize, priceDp },
    });
    onSubmitted();
    submit
      .mutateAsync(req)
      .then((r) => {
        if (!r.ok) onFailed();
      })
      .catch((e: unknown) => {
        onFailed();
        if (e instanceof PerpRequestError && e.code === 'protection_stale') {
          toast.warning(t('perp-chart-tpsl-stale'));
          void triggers.refetch();
        }
      })
      .finally(() => closeRef.current());
  });
  return null;
}

export function ChartTpslMergeAsk({
  from,
  into,
  price,
  tick,
  onMerge,
  onReprice,
  onDiscard,
}: {
  from: PriceLevel;
  into: PriceLevel;
  price: number;
  tick: string | undefined;
  onMerge: () => void;
  onReprice: () => void;
  onDiscard: () => void;
}) {
  const canReprice = price !== into.price && price !== from.price;
  return (
    <ModalSheet onClose={onDiscard} dismissible className='md:w-105'>
      <div className='flex flex-col gap-3 p-4 pb-[max(1rem,env(safe-area-inset-bottom))] md:pb-4'>
        <div className='font-semibold text-sm'>
          {t('perp-chart-merge-ask-title')}
        </div>
        <div className='flex flex-col gap-1 rounded-md border border-border px-3 py-2 font-mono text-xs'>
          <div className='text-muted-foreground'>
            {from.label} {fmtPrice(from.price, tick)}
          </div>
          <div>{mergeIntoText(into, from.estBasis?.quantity, tick)}</div>
        </div>
        <div className='text-[11px] text-muted-foreground'>
          {t('perp-chart-merge-ask-hint')}
        </div>
        <div className='flex flex-wrap gap-2.5'>
          <button
            type='button'
            onClick={onDiscard}
            className='basis-24 rounded-lg border border-input py-2.5 text-muted-foreground text-sm'
          >
            {t('perp-chart-merge-ask-discard')}
          </button>
          {canReprice ? (
            <button
              type='button'
              onClick={onReprice}
              className='flex-1 rounded-lg border border-input py-2.5 text-sm hover:bg-accent'
            >
              {t('perp-chart-merge-ask-reprice', {
                v0: fmtPrice(price, tick),
              })}
            </button>
          ) : null}
          <button
            type='button'
            onClick={onMerge}
            className='flex-1 rounded-lg bg-primary py-2.5 font-bold text-primary-foreground text-sm hover:brightness-110'
          >
            {t('perp-chart-merge-ask-merge')}
          </button>
        </div>
      </div>
    </ModalSheet>
  );
}
