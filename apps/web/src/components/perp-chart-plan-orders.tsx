import type {
  AmendPerpPlanOrderTpslRequest,
  ExchangeId,
  PerpPlanOrder,
} from '@hoko/schemas';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'react-toastify';
import { useSettleWhileBusy } from '@/hooks/use-settle-while-busy';
import { t } from '@/i18n';
import { planOrderText } from '@/lib/chart-overlays';
import { needsConfirmNow } from '@/lib/confirm-prefs';
import { decStr } from '@/lib/perp-format';
import {
  useAmendPerpPlanOrder,
  useAmendPerpPlanOrderTpsl,
  useCancelPerpPlanOrder,
} from '@/lib/perp-orders';
import { planTpslLegRequest } from '@/lib/perp-plan-tpsl-patch';
import { decimalsOf } from '@/lib/price-format';
import type { OrderLineDraw } from '@/lib/vela/order-layer';
import { snapPriceToTick } from '@/lib/vela/order-lines';
import {
  type PlanAmendUi,
  type PlanTpslUi,
  parsePlanTpslLineKey,
  planAmendBlocked,
  planAmendBlockedText,
  planDragAmend,
  planLineDraws,
  planOfLineKey,
  planOfTpslLineKey,
  planTpslButtons,
  planTpslChartEditable,
  planTpslLegEditable,
  planTpslLineDraws,
  planTpslLineKey,
  planTpslPreviewLine,
  planTpslRefusal,
  planTpslSideOfButton,
  planTpslZone,
  settlePlanAmends,
  settlePlanCancels,
  settlePlanTpsl,
} from '@/lib/vela/plan-lines';
import { ModalSheet } from './modal-sheet';
import { AmendPlanOrderDialog } from './tpsl/perp-plan-amend-dialog';
import { AmendPlanTpslDialog } from './tpsl/perp-plan-tpsl-amend-dialog';

type ChartPlan = PerpPlanOrder & { accountId: string };

function legsEditable(
  p: ChartPlan,
  env: {
    canAct: boolean;
    tick: string | undefined;
    exchange: ExchangeId | undefined;
    canceling: ReadonlyMap<string, unknown>;
    amending: ReadonlyMap<string, unknown>;
  },
): boolean {
  return (
    env.canAct &&
    env.tick !== undefined &&
    planTpslChartEditable(p, env.exchange) &&
    !env.canceling.has(p.planOrderId) &&
    !env.amending.has(p.planOrderId)
  );
}

export function useChartPlanOrders({
  exchange,
  base,
  tick,
  plans,
  readOnly,
  compact = false,
  showTpsl,
  alwaysButtons = false,
}: {
  exchange: ExchangeId | undefined;
  base: string;
  tick: string | undefined;
  plans: readonly ChartPlan[];
  readOnly: boolean;
  compact?: boolean;
  showTpsl: boolean;
  alwaysButtons?: boolean;
}): {
  lines: OrderLineDraw[];
  close: (key: string) => boolean;
  drag: {
    start: (key: string) => void;
    move: (key: string, price: number) => void;
    end: (key: string, price: number, ref: number | undefined) => void;
  };
  amend: { can: (key: string) => boolean; open: (key: string) => void };
  amendTpsl: { can: (key: string) => boolean; open: (key: string) => void };
  hover: (key: string | undefined) => void;
  buttonDrag: {
    can: (key: string, id: string) => boolean;
    move: (key: string, id: string, price: number) => void;
    end: (key: string, id: string, price: number) => void;
    cancel: (key: string, id: string) => void;
  };
  buttonHover: (key: string | undefined, id: string | undefined) => void;
  buttonTitle: (key: string, id: string) => string | undefined;
  legDrag: {
    start: (key: string) => void;
    move: (key: string, price: number) => void;
    end: (key: string, price: number) => void;
  };
  lineTitle: (key: string) => string | undefined;
  dialogs: ReactNode;
} {
  const [canceling, setCanceling] = useState<ReadonlyMap<string, number>>(
    () => new Map(),
  );
  const [confirming, setConfirming] = useState<string | null>(null);
  const [amending, setAmending] = useState<ReadonlyMap<string, PlanAmendUi>>(
    () => new Map(),
  );
  const [tpslDialog, setTpslDialog] = useState<{
    id: string;
    initial?: { side: 'tp' | 'sl'; trigger: string };
    lineKey?: string;
  } | null>(null);
  const [tpslUi, setTpslUi] = useState<ReadonlyMap<string, PlanTpslUi>>(
    () => new Map(),
  );
  const [tpslDrag, setTpslDrag] = useState<{
    id: string;
    side: 'tp' | 'sl';
    price: number;
  } | null>(null);
  const [hoveredKey, setHoveredKey] = useState<string | undefined>();
  const [hoveredButton, setHoveredButton] = useState<{
    key: string;
    side: 'tp' | 'sl';
  } | null>(null);
  const amendTpslM = useAmendPerpPlanOrderTpsl();
  const tickRef = useRef(tick);
  tickRef.current = tick;
  const [amendDialog, setAmendDialog] = useState<{
    id: string;
    trigger?: string;
    price?: string;
  } | null>(null);
  const cancel = useCancelPerpPlanOrder();
  const amend = useAmendPerpPlanOrder();
  const plansRef = useRef(plans);
  plansRef.current = plans;

  useEffect(() => {
    setCanceling((prev) => settlePlanCancels(prev, plans, Date.now()));
    setAmending((prev) => settlePlanAmends(prev, plans, Date.now()));
    setTpslUi((prev) => settlePlanTpsl(prev, plans, Date.now()));
  }, [plans]);
  const busy = canceling.size > 0 || amending.size > 0 || tpslUi.size > 0;
  useSettleWhileBusy(busy, () => {
    setCanceling((prev) =>
      settlePlanCancels(prev, plansRef.current, Date.now()),
    );
    setAmending((prev) => settlePlanAmends(prev, plansRef.current, Date.now()));
    setTpslUi((prev) => settlePlanTpsl(prev, plansRef.current, Date.now()));
  });

  const canAct = !readOnly && exchange !== undefined;
  const lines = useMemo(() => {
    const byId = new Map(plans.map((p) => [p.planOrderId, p]));
    const env = { canAct, tick, exchange, canceling, amending };
    const planLines = planLineDraws(plans, {
      base,
      tick,
      canceling,
      amending,
      canAct,
      compact,
    }).map((l) => {
      const p = byId.get(planOfLineKey(l.key) ?? '');
      const buttons =
        p &&
        showTpsl &&
        l.phase === 'idle' &&
        tpslDrag === null &&
        legsEditable(p, env) &&
        (alwaysButtons || hoveredKey === l.key)
          ? planTpslButtons(p, exchange)?.filter(
              (b) =>
                !tpslUi.has(
                  planTpslLineKey(
                    p.planOrderId,
                    planTpslSideOfButton(b.id) ?? 'tp',
                  ),
                ),
            )
          : undefined;
      const zone =
        p && buttons?.length && hoveredButton?.key === l.key
          ? planTpslZone(p, hoveredButton.side)
          : undefined;
      return {
        ...l,
        ...(buttons?.length ? { buttons } : {}),
        ...(zone ? { zone } : {}),
      };
    });
    if (!showTpsl) return planLines;
    const held = tpslDrag ? byId.get(tpslDrag.id) : undefined;
    return [
      ...planLines,
      ...planTpslLineDraws(plans, {
        tick,
        canceling,
        compact,
        ui: tpslUi,
        editable: (id) => {
          const p = byId.get(id);
          return p !== undefined && legsEditable(p, env);
        },
      }),
      ...(held && tpslDrag
        ? [planTpslPreviewLine(held, tpslDrag.side, tpslDrag.price, tick)]
        : []),
    ];
  }, [
    plans,
    base,
    tick,
    canceling,
    amending,
    canAct,
    showTpsl,
    compact,
    exchange,
    tpslUi,
    tpslDrag,
    hoveredKey,
    hoveredButton,
    alwaysButtons,
  ]);

  const setUi = (id: string, ui: PlanAmendUi | undefined) =>
    setAmending((prev) => {
      const next = new Map(prev);
      if (ui) next.set(id, ui);
      else next.delete(id);
      return next;
    });
  const planOfKey = (key: string) => {
    const id = planOfLineKey(key);
    return id === undefined
      ? undefined
      : plansRef.current.find((x) => x.planOrderId === id);
  };
  const submitAmend = (
    p: ChartPlan,
    req: { trigger: string; price?: string },
    price: number,
  ) => {
    if (!exchange) return;
    setUi(p.planOrderId, {
      phase: 'amending',
      price,
      from: p.triggerPrice,
      since: Date.now(),
    });
    amend
      .mutateAsync({
        exchange,
        accountId: p.accountId,
        symbol: p.symbol,
        planOrderId: p.planOrderId,
        triggerPrice: req.trigger,
        ...(req.price ? { price: req.price } : {}),
      })
      .catch(() => setUi(p.planOrderId, undefined));
  };
  const drag = {
    start: (key: string) => {
      const p = planOfKey(key);
      if (!p || canceling.has(p.planOrderId)) return;
      setUi(p.planOrderId, {
        phase: 'dragging',
        price: Number(p.triggerPrice),
        from: p.triggerPrice,
        since: Date.now(),
      });
    },
    move: (key: string, raw: number) => {
      const p = planOfKey(key);
      const px = snapPriceToTick(raw, tick);
      if (!p || px === undefined) return;
      setAmending((prev) => {
        const ui = prev.get(p.planOrderId);
        if (ui?.phase !== 'dragging') return prev;
        const next = new Map(prev);
        next.set(p.planOrderId, { ...ui, price: px });
        return next;
      });
    },
    end: (key: string, raw: number, ref: number | undefined) => {
      const p = planOfKey(key);
      if (!p) {
        const id = planOfLineKey(key);
        if (id !== undefined) setUi(id, undefined);
        return;
      }
      const px = Number.isFinite(raw) ? snapPriceToTick(raw, tick) : undefined;
      if (px === undefined || px === Number(p.triggerPrice)) {
        setUi(p.planOrderId, undefined);
        return;
      }
      if (planAmendBlocked(p)) {
        setUi(p.planOrderId, undefined);
        toast.info(planAmendBlockedText());
        return;
      }
      const next = planDragAmend(p, px, ref, decimalsOf(tick));
      if (!next.ok) {
        setUi(p.planOrderId, undefined);
        toast.info(
          t(
            next.reason === 'crossed'
              ? 'perp-chart-plan-drag-crossed'
              : 'perp-chart-plan-drag-no-ref',
          ),
        );
        return;
      }
      if (needsConfirmNow('drag-amend')) {
        setUi(p.planOrderId, {
          phase: 'confirming',
          price: px,
          from: p.triggerPrice,
          since: Date.now(),
        });
        setAmendDialog({
          id: p.planOrderId,
          trigger: next.trigger,
          ...(next.price ? { price: next.price } : {}),
        });
      } else {
        submitAmend(p, next, px);
      }
    },
  };

  const amendOpen = {
    can: (key: string) => {
      const p = planOfKey(key);
      return (
        p !== undefined &&
        exchange !== undefined &&
        !canceling.has(p.planOrderId) &&
        !amending.has(p.planOrderId)
      );
    },
    open: (key: string) => {
      const p = planOfKey(key);
      if (!p || !amendOpen.can(key)) return;
      if (planAmendBlocked(p)) {
        toast.info(planAmendBlockedText());
        return;
      }
      setAmendDialog({ id: p.planOrderId });
    },
  };

  const tpslPlanOfKey = (key: string) => {
    const id = planOfTpslLineKey(key);
    return id === undefined
      ? undefined
      : plansRef.current.find((x) => x.planOrderId === id);
  };
  const amendTpsl = {
    can: (key: string) => {
      const p = tpslPlanOfKey(key);
      return (
        p !== undefined &&
        planTpslLegEditable(p, exchange) &&
        !canceling.has(p.planOrderId)
      );
    },
    open: (key: string) => {
      const p = tpslPlanOfKey(key);
      if (!p || canceling.has(p.planOrderId)) return;
      if (!planTpslLegEditable(p, exchange)) {
        toast.info(
          t(
            p.tpsl?.carrier === 'platform'
              ? 'perp-tp-sl-carried-hoko-edited-tp'
              : 'perp-bitget-does-not-yet-support-managing',
          ),
        );
        return;
      }
      setTpslDialog({ id: p.planOrderId });
    },
  };

  const setLeg = (key: string, ui: PlanTpslUi | undefined) =>
    setTpslUi((prev) => {
      if (!ui && !prev.has(key)) return prev;
      const next = new Map(prev);
      if (ui) next.set(key, ui);
      else next.delete(key);
      return next;
    });
  const editablePlan = (id: string) => {
    const p = plansRef.current.find((x) => x.planOrderId === id);
    return p &&
      legsEditable(p, {
        canAct,
        tick: tickRef.current,
        exchange,
        canceling,
        amending,
      })
      ? p
      : undefined;
  };
  const beginLeg = (p: ChartPlan, side: 'tp' | 'sl', trigger: number) => {
    if (!exchange) return;
    const key = planTpslLineKey(p.planOrderId, side);
    const cur = side === 'tp' ? p.tpTriggerPrice : p.slTriggerPrice;
    const existing = Number(cur) > 0;
    const dp = decimalsOf(tickRef.current);
    const price = decStr(trigger, dp || 8);
    if (needsConfirmNow(existing ? 'drag-amend' : 'drag-tpsl')) {
      setLeg(key, { phase: 'confirming', price: trigger, since: Date.now() });
      setTpslDialog({
        id: p.planOrderId,
        initial: { side, trigger: price },
        lineKey: key,
      });
      return;
    }
    const req = planTpslLegRequest({
      order: p,
      exchange,
      side,
      price,
      tickSize: Number(tickRef.current) || 0,
      priceDp: dp,
    });
    if (!req) {
      setLeg(key, undefined);
      return;
    }
    setLeg(key, {
      phase: existing ? 'amending' : 'placing',
      price: trigger,
      ...(existing && cur ? { from: cur } : {}),
      since: Date.now(),
    });
    amendTpslM.mutateAsync(req).catch(() => setLeg(key, undefined));
  };
  const tpslApplied = (p: ChartPlan, sent: AmendPerpPlanOrderTpslRequest) => {
    for (const side of ['tp', 'sl'] as const) {
      const px =
        side === 'tp' ? sent.takeProfitTriggerPrice : sent.stopLossTriggerPrice;
      if (px === undefined) continue;
      const cur = side === 'tp' ? p.tpTriggerPrice : p.slTriggerPrice;
      const existing = Number(cur) > 0;
      setLeg(planTpslLineKey(p.planOrderId, side), {
        phase: existing ? 'amending' : 'placing',
        price: Number(px),
        ...(existing && cur ? { from: cur } : {}),
        since: Date.now(),
      });
    }
  };

  const hover = (key: string | undefined) => {
    const plan = key !== undefined && planOfLineKey(key) !== undefined;
    setHoveredKey((cur) => (plan ? key : cur === undefined ? cur : undefined));
  };
  const buttonDrag = {
    can: (key: string, id: string) => {
      const planId = planOfLineKey(key);
      return (
        planTpslSideOfButton(id) !== undefined &&
        planId !== undefined &&
        editablePlan(planId) !== undefined
      );
    },
    move: (key: string, id: string, raw: number) => {
      const side = planTpslSideOfButton(id);
      const planId = planOfLineKey(key);
      const px = snapPriceToTick(raw, tickRef.current);
      if (!side || planId === undefined || px === undefined) return;
      setTpslDrag((d) =>
        d
          ? d.price === px
            ? d
            : { ...d, price: px }
          : { id: planId, side, price: px },
      );
    },
    end: (key: string, id: string, raw: number) => {
      setTpslDrag(null);
      const side = planTpslSideOfButton(id);
      const planId = planOfLineKey(key);
      const p = planId === undefined ? undefined : editablePlan(planId);
      if (!side || !p) return;
      if (Number.isNaN(raw)) {
        setTpslDialog({ id: p.planOrderId });
        return;
      }
      const px = snapPriceToTick(raw, tickRef.current);
      if (px === undefined) return;
      const why = planTpslRefusal(p, side, px, tickRef.current);
      if (why) {
        toast.warning(why);
        return;
      }
      beginLeg(p, side, px);
    },
    cancel: () => setTpslDrag(null),
  };
  const buttonHover = (key: string | undefined, id: string | undefined) => {
    const side =
      key === undefined || planOfLineKey(key) === undefined || id === undefined
        ? undefined
        : planTpslSideOfButton(id);
    setHoveredButton((cur) =>
      key === undefined || side === undefined
        ? cur === null
          ? cur
          : null
        : cur?.key === key && cur.side === side
          ? cur
          : { key, side },
    );
  };
  const buttonTitle = (key: string, id: string) => {
    const side = planTpslSideOfButton(id);
    if (!side || planOfLineKey(key) === undefined) return undefined;
    return t(
      side === 'tp' ? 'perp-chart-plan-tp-add' : 'perp-chart-plan-sl-add',
    );
  };
  const legDrag = {
    start: (key: string) => {
      const id = parsePlanTpslLineKey(key);
      const p = id ? editablePlan(id.planOrderId) : undefined;
      const cur =
        !id || !p
          ? undefined
          : id.side === 'tp'
            ? p.tpTriggerPrice
            : p.slTriggerPrice;
      if (!id || !p || !(Number(cur) > 0) || tpslUi.has(key)) return;
      setLeg(key, {
        phase: 'dragging',
        price: Number(cur),
        since: Date.now(),
      });
    },
    move: (key: string, raw: number) => {
      const px = snapPriceToTick(raw, tickRef.current);
      if (px === undefined) return;
      setTpslUi((prev) => {
        const ui = prev.get(key);
        if (ui?.phase !== 'dragging' || ui.price === px) return prev;
        const next = new Map(prev);
        next.set(key, { ...ui, price: px });
        return next;
      });
    },
    end: (key: string, raw: number) => {
      const id = parsePlanTpslLineKey(key);
      const p = id ? editablePlan(id.planOrderId) : undefined;
      const cur =
        !id || !p
          ? undefined
          : id.side === 'tp'
            ? p.tpTriggerPrice
            : p.slTriggerPrice;
      const px = Number.isFinite(raw)
        ? snapPriceToTick(raw, tickRef.current)
        : undefined;
      if (!id || !p || px === undefined || px === Number(cur)) {
        setLeg(key, undefined);
        return;
      }
      const why = planTpslRefusal(p, id.side, px, tickRef.current);
      if (why) {
        setLeg(key, undefined);
        toast.warning(why);
        return;
      }
      beginLeg(p, id.side, px);
    },
  };
  const lineTitle = (key: string) => {
    const plan = planOfKey(key);
    if (plan)
      return canAct && planAmendBlocked(plan)
        ? planAmendBlockedText()
        : undefined;
    const id = parsePlanTpslLineKey(key);
    return id && editablePlan(id.planOrderId)
      ? t('perp-chart-plan-tpsl-line-title')
      : undefined;
  };

  const mark = (id: string, on: boolean) =>
    setCanceling((prev) => {
      const next = new Map(prev);
      if (on) next.set(id, Date.now());
      else next.delete(id);
      return next;
    });
  const submit = (p: ChartPlan) => {
    if (!exchange) return;
    mark(p.planOrderId, true);
    cancel
      .mutateAsync({
        exchange,
        accountId: p.accountId,
        symbol: p.symbol,
        planOrderId: p.planOrderId,
      })
      .catch(() => mark(p.planOrderId, false))
      .finally(() => setConfirming((c) => (c === p.planOrderId ? null : c)));
  };

  const close = (key: string) => {
    const id = planOfLineKey(key);
    if (id === undefined) return false;
    const p = plansRef.current.find((x) => x.planOrderId === id);
    if (!p || canceling.has(id)) return true;
    if (needsConfirmNow('cancel-order')) setConfirming(id);
    else submit(p);
    return true;
  };

  const plan = confirming
    ? plans.find((p) => p.planOrderId === confirming)
    : undefined;
  const gone = confirming !== null && !plan && !cancel.isPending;
  useEffect(() => {
    if (!gone) return;
    setConfirming(null);
    toast.info(t('perp-chart-order-gone'));
  }, [gone]);

  const pending = cancel.isPending;
  const dialogs = plan ? (
    <ModalSheet
      onClose={() => {
        if (!pending) setConfirming(null);
      }}
      closable={!pending}
      className='md:w-100'
    >
      <div className='flex flex-col gap-3 p-4 pb-[max(1rem,env(safe-area-inset-bottom))] md:pb-4'>
        <div className='font-semibold text-sm'>
          {t('perp-chart-plan-cancel-title')}
        </div>
        <div className='rounded-md border border-border px-3 py-2 font-mono text-xs'>
          {planOrderText(plan, base, tick)}
        </div>
        {plan.tpsl?.carrier === 'platform' ? (
          <div className='text-[11px] text-muted-foreground'>
            {t('perp-attached-tp-sl-not-yet-effect')}
          </div>
        ) : null}
        <div className='flex gap-2.5'>
          <button
            type='button'
            onClick={() => setConfirming(null)}
            disabled={pending}
            className='basis-24 rounded-lg border border-input py-2.5 text-muted-foreground text-sm disabled:opacity-60'
          >
            {t('perp-not-now')}
          </button>
          <button
            type='button'
            disabled={pending}
            onClick={() => submit(plan)}
            className='flex-1 rounded-lg bg-destructive py-2.5 font-bold text-destructive-foreground text-sm hover:brightness-110 disabled:opacity-60'
          >
            {pending
              ? t('perp-chart-canceling')
              : t('order-cancel-order-action')}
          </button>
        </div>
      </div>
    </ModalSheet>
  ) : null;

  const amendPlan = amendDialog
    ? plans.find((p) => p.planOrderId === amendDialog.id)
    : undefined;
  const amendGone = amendDialog !== null && !amendPlan;
  useEffect(() => {
    if (!amendGone || !amendDialog) return;
    setAmending((prev) => {
      if (!prev.has(amendDialog.id)) return prev;
      const next = new Map(prev);
      next.delete(amendDialog.id);
      return next;
    });
    setAmendDialog(null);
    toast.info(t('perp-chart-order-gone'));
  }, [amendGone, amendDialog]);
  const amendDialogNode =
    amendPlan && amendDialog && exchange ? (
      <AmendPlanOrderDialog
        key={`${amendDialog.id}:${amendDialog.trigger ?? ''}`}
        order={amendPlan}
        exchange={exchange}
        {...(amendDialog.trigger
          ? { initialTrigger: amendDialog.trigger }
          : {})}
        {...(amendDialog.price ? { initialPrice: amendDialog.price } : {})}
        onAmended={(sent) =>
          setUi(
            amendPlan.planOrderId,
            sent.triggerPrice
              ? {
                  phase: 'amending',
                  price: Number(sent.triggerPrice),
                  from: amendPlan.triggerPrice,
                  since: Date.now(),
                }
              : undefined,
          )
        }
        onClose={() => {
          setAmending((prev) => {
            const ui = prev.get(amendPlan.planOrderId);
            if (ui?.phase !== 'confirming') return prev;
            const next = new Map(prev);
            next.delete(amendPlan.planOrderId);
            return next;
          });
          setAmendDialog(null);
        }}
      />
    ) : null;

  const tpslPlan = tpslDialog
    ? plans.find((p) => p.planOrderId === tpslDialog.id)
    : undefined;
  const tpslGone = tpslDialog !== null && !tpslPlan;
  useEffect(() => {
    if (!tpslGone) return;
    setTpslDialog(null);
    toast.info(t('perp-chart-order-gone'));
  }, [tpslGone]);
  const tpslDialogNode =
    tpslPlan && tpslDialog && exchange ? (
      <AmendPlanTpslDialog
        key={`${tpslDialog.id}:${tpslDialog.initial?.side ?? ''}:${tpslDialog.initial?.trigger ?? ''}`}
        order={tpslPlan}
        exchange={exchange}
        {...(tpslDialog.initial ? { initial: tpslDialog.initial } : {})}
        onAmended={(sent) => tpslApplied(tpslPlan, sent)}
        onClose={() => {
          const key = tpslDialog.lineKey;
          if (key)
            setTpslUi((prev) => {
              if (prev.get(key)?.phase !== 'confirming') return prev;
              const next = new Map(prev);
              next.delete(key);
              return next;
            });
          setTpslDialog(null);
        }}
      />
    ) : null;

  return {
    lines,
    close,
    drag,
    amend: amendOpen,
    amendTpsl,
    hover,
    buttonDrag,
    buttonHover,
    buttonTitle,
    legDrag,
    lineTitle,
    dialogs: (
      <>
        {dialogs}
        {amendDialogNode}
        {tpslDialogNode}
      </>
    ),
  };
}
