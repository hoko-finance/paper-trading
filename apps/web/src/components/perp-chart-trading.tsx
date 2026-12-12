import type {
  ActivityOrder,
  ExchangeId,
  PerpPanelPosition,
} from '@hoko/schemas';
import { cn } from '@hoko/ui';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'react-toastify';
import { useSettleWhileBusy } from '@/hooks/use-settle-while-busy';
import { t } from '@/i18n';
import { orderGroupInfo } from '@/lib/chart-line-info';
import { orderGroupText } from '@/lib/chart-overlays';
import { type ConfirmAction, needsConfirmNow } from '@/lib/confirm-prefs';
import { fmtHms, fmtMonthDay, sameZonedDay } from '@/lib/display-time';
import { decStr } from '@/lib/option-format';
import { fmtSize, orderLeverageBadge } from '@/lib/perp-format';
import {
  orderTpslGrid as gridOf,
  planOrderTpslDirect,
} from '@/lib/perp-order-tpsl-patch';
import {
  useAmendPerpOrder,
  useAmendPerpOrderTpsl,
  useCancelPerpOrder,
} from '@/lib/perp-orders';
import { decimalsOf, fmtPrice } from '@/lib/price-format';
import {
  type GroupInput,
  groupLabelInput,
  groupOrders,
  type OrderGroup,
} from '@/lib/vela/order-groups';
import type { OrderDragCallbacks } from '@/lib/vela/order-interaction';
import type { OrderLineDraw } from '@/lib/vela/order-layer';
import {
  isDraggableOrder,
  type LineUi,
  type LineUiMap,
  orderLineModels,
  releaseDrag,
  settleLines,
  snapPriceToTick,
  startAmend,
  startCancel,
} from '@/lib/vela/order-lines';
import {
  hasOrderTpslLeg,
  orderTpslButtons,
  orderTpslEligible,
  orderTpslLineKey,
  orderTpslPreviewLine,
  orderTpslRefusal,
  orderTpslSideOfButton,
  orderTpslZone,
} from '@/lib/vela/order-tpsl';
import { useOrderHover } from '@/stores/order-hover';
import { ModalSheet } from './modal-sheet';
import {
  LineInfoCard,
  OrderInfoRows,
  useLabelHoverCard,
} from './perp-chart-line-info';
import { useOrderTpslLegs } from './perp-chart-order-tpsl-legs';
import {
  AmendOrderDialog,
  CancelOrderConfirmDialog,
  submitPerpCancel,
} from './perp-positions-panel';
import { PerpOrderTpslDialog } from './tpsl/perp-order-tpsl-dialog';

interface TpslAsk {
  orderId: string;
  side: 'tp' | 'sl';
  trigger?: string;
  remove?: true;
  lineKey?: string;
}

export function useChartTrading({
  exchange,
  feeRate,
  simulated,
  base,
  tick,
  openOrders,
  readOnly = false,
  compact = false,
  positions = NO_POSITIONS,
  alwaysButtons = false,
  showTpsl = true,
  ordersStale = false,
}: {
  exchange: ExchangeId | undefined;
  feeRate?: number | undefined;
  simulated: boolean | undefined;
  base: string;
  tick: string | undefined;
  openOrders: readonly ActivityOrder[];
  readOnly?: boolean;
  compact?: boolean;
  positions?: readonly PerpPanelPosition[];
  alwaysButtons?: boolean;
  showTpsl?: boolean;
  ordersStale?: boolean;
}): {
  orderLines: OrderLineDraw[];
  orderDrag: OrderDragCallbacks;
  dialogs: ReactNode;
} {
  const [ui, setUi] = useState<LineUiMap>(() => new Map());
  const [amending, setAmending] = useState<{
    order: ActivityOrder;
    price: string;
    submitted: boolean;
  } | null>(null);
  const [canceling, setCanceling] = useState<{
    order: ActivityOrder;
    submitted: boolean;
  } | null>(null);
  const cancel = useCancelPerpOrder();
  const amend = useAmendPerpOrder();
  const [picking, setPicking] = useState<
    | { mode: 'amend'; orderIds: string[]; price?: number }
    | { mode: 'cancel'; orderIds: string[] }
    | {
        mode: 'tpsl';
        orderIds: string[];
        side: 'tp' | 'sl';
        trigger?: string;
      }
    | null
  >(null);
  const [tpsl, setTpsl] = useState<TpslAsk | null>(null);
  const legs = useOrderTpslLegs({
    openOrders,
    tick,
    readOnly,
    compact,
    show: showTpsl,
    open: (d) => beginTpsl(d),
  });
  const tpslAmend = useAmendPerpOrderTpsl();
  const ordersStaleRef = useRef(ordersStale);
  ordersStaleRef.current = ordersStale;
  const [tpslDrag, setTpslDrag] = useState<{
    orderIds: string[];
    side: 'tp' | 'sl';
    price: number;
  } | null>(null);
  const [hoveredButton, setHoveredButton] = useState<{
    key: string;
    side: 'tp' | 'sl';
  } | null>(null);
  const [hoveredKey, setHoveredKey] = useState<string | undefined>();
  const infoCard = useLabelHoverCard(
    (key) => groupsRef.current.find((g) => g.key === key)?.phase === 'idle',
  );
  const [acting, setActing] = useState<{
    orderIds: string[];
    label: string;
    groupIds: string[];
    ref?: number;
  } | null>(null);
  const [cancelingAll, setCancelingAll] = useState<{
    orderIds: string[];
    running: boolean;
  } | null>(null);
  const tableHoverIds = useOrderHover((s) =>
    s.source === 'table' ? s.ids : NO_IDS,
  );
  const setHover = useOrderHover((s) => s.set);
  const clearHover = useOrderHover((s) => s.clear);

  const ordersRef = useRef(openOrders);
  ordersRef.current = openOrders;
  const byId = useMemo(
    () => new Map(openOrders.map((o) => [o.orderId, o])),
    [openOrders],
  );
  const byIdRef = useRef(byId);
  byIdRef.current = byId;
  const tickRef = useRef(tick);
  tickRef.current = tick;

  const setLine = (id: string, line: LineUi | undefined) =>
    setUi((prev) => {
      const next = new Map(prev);
      if (line) next.set(id, line);
      else next.delete(id);
      return next;
    });

  useEffect(() => {
    setUi((prev) => settleLines(prev, openOrders, Date.now()));
  }, [openOrders]);
  useEffect(() => {
    const gone = (id: string) => !openOrders.some((o) => o.orderId === id);
    if (amending && !amending.submitted && gone(amending.order.orderId)) {
      setAmending(null);
      toast.info(t('perp-chart-order-gone'));
    }
    if (canceling && !canceling.submitted && gone(canceling.order.orderId)) {
      setCanceling(null);
      toast.info(t('perp-chart-order-gone'));
    }
    if (picking?.orderIds.every(gone)) {
      setPicking(null);
      toast.info(t('perp-chart-order-gone'));
    }
    if (tpsl && gone(tpsl.orderId)) {
      setTpsl(null);
      toast.info(t('perp-chart-order-gone'));
    }
    if (
      acting &&
      (acting.orderIds.length ? acting.orderIds : acting.groupIds).every(gone)
    ) {
      setActing(null);
      toast.info(t('perp-chart-order-gone'));
    }
    if (
      cancelingAll &&
      !cancelingAll.running &&
      cancelingAll.orderIds.every(gone)
    ) {
      setCancelingAll(null);
      toast.info(t('perp-chart-order-gone'));
    }
  }, [openOrders, amending, canceling, picking, tpsl, acting, cancelingAll]);
  const inFlight = [...ui.values()].some(
    (l) => l.phase === 'amending' || l.phase === 'canceling',
  );
  useSettleWhileBusy(inFlight, () =>
    setUi((prev) => settleLines(prev, ordersRef.current, Date.now())),
  );

  const inputs = useMemo<GroupInput[]>(
    () =>
      orderLineModels(openOrders, ui, {
        readOnly: readOnly || tick === undefined,
      }),
    [openOrders, ui, readOnly, tick],
  );
  const groups = useMemo(() => groupOrders(inputs, tick), [inputs, tick]);
  const groupsRef = useRef(groups);
  groupsRef.current = groups;
  const draggingIds = useRef<string[]>([]);

  const orderLines = useMemo<OrderLineDraw[]>(
    () =>
      groups.map((g) => {
        const buttons =
          g.phase === 'idle' &&
          g.interactive &&
          tpslDrag === null &&
          (alwaysButtons || hoveredKey === g.key)
            ? orderTpslButtons(
                g.orders.flatMap((m) => {
                  const o = byId.get(m.orderId);
                  return o && m.interactive ? [o] : [];
                }),
              )
            : undefined;
        const zoneOrder =
          buttons && hoveredButton?.key === g.key
            ? g.orders.map((m) => byId.get(m.orderId)).find((o) => o)
            : undefined;
        const zone =
          zoneOrder && hoveredButton
            ? orderTpslZone(zoneOrder, hoveredButton.side)
            : undefined;
        return {
          key: g.key,
          kind: 'order' as const,
          price: g.price,
          tone: g.side === 'buy' ? ('up' as const) : ('down' as const),
          phase: g.phase,
          interactive: g.interactive,
          label: groupLabel(g, base, tick, compact),
          highlighted: g.orders.some((o) => tableHoverIds.includes(o.orderId)),
          ...(buttons ? { buttons } : {}),
          ...(zone ? { zone } : {}),
        };
      }),
    [
      groups,
      base,
      tick,
      compact,
      tableHoverIds,
      alwaysButtons,
      hoveredKey,
      byId,
      tpslDrag,
      hoveredButton,
    ],
  );
  const tpslPreview = useMemo(() => {
    const o = tpslDrag?.orderIds[0]
      ? byId.get(tpslDrag.orderIds[0])
      : undefined;
    return o && tpslDrag
      ? orderTpslPreviewLine(o, tpslDrag.side, tpslDrag.price, tick)
      : undefined;
  }, [tpslDrag, byId, tick]);
  const linesWithPreview = useMemo(
    () => [...orderLines, ...legs.lines, ...(tpslPreview ? [tpslPreview] : [])],
    [orderLines, legs.lines, tpslPreview],
  );

  const find = (id: string) => byIdRef.current.get(id);
  const groupOf = (key: string) => groupsRef.current.find((g) => g.key === key);
  const grabbable = (g: OrderGroup) =>
    g.orders.filter((o) => o.interactive).map((o) => o.orderId);
  const tpslable = (g: OrderGroup) =>
    g.orders.flatMap((m) => {
      const o = find(m.orderId);
      return m.interactive && o && orderTpslEligible(o) ? [o.orderId] : [];
    });

  const openTpsl = (
    ids: readonly string[],
    side: 'tp' | 'sl',
    trigger?: string,
  ) => {
    const at = trigger === undefined ? {} : { trigger };
    if (ids.length === 1 && ids[0]) beginTpsl({ orderId: ids[0], side, ...at });
    else if (ids.length > 1)
      setPicking({ mode: 'tpsl', orderIds: [...ids], side, ...at });
  };

  const beginTpsl = (d: TpslAsk) => {
    const action: ConfirmAction = d.remove
      ? d.side === 'tp'
        ? 'cancel-take-profit'
        : 'cancel-stop-loss'
      : d.lineKey
        ? 'drag-amend'
        : 'drag-tpsl';
    const o = find(d.orderId);
    if (
      !exchange ||
      !o ||
      (d.trigger === undefined && !d.remove) ||
      ordersStaleRef.current ||
      needsConfirmNow(action)
    ) {
      setTpsl(d);
      return;
    }
    const plan = planOrderTpslDirect({
      order: o,
      exchange,
      edit: d.remove
        ? { removeSide: d.side }
        : { focusSide: d.side, trigger: d.trigger, shiftLimit: true },
      grid: gridOf(tickRef.current),
      leverage: orderLeverageBadge(o, positionOf(o)).leverage,
    });
    if (plan.kind === 'dialog') {
      setTpsl(d);
      return;
    }
    if (plan.kind !== 'submit') {
      if (plan.kind === 'refused') toast.warning(plan.reason);
      if (d.lineKey) legs.reset(d.lineKey);
      return;
    }
    if (d.lineKey) legs.applied({ ...d, lineKey: d.lineKey });
    else if (d.trigger !== undefined)
      legs.placing(d.orderId, d.side, Number(d.trigger));
    const lineKey = d.lineKey;
    tpslAmend.mutateAsync(plan.req).catch(() => {
      legs.reset(lineKey ?? orderTpslLineKey(d.orderId, d.side));
    });
  };

  const openAmend = (orderId: string, price: number) => {
    const o = find(orderId);
    if (!o) return;
    setAmending({
      order: o,
      price: decStr(price, decimalsOf(tickRef.current) || 8),
      submitted: false,
    });
  };
  const openAmendInPlace = (orderId: string) => {
    const o = find(orderId);
    if (!o) return;
    const price = Number(o.price);
    setLine(orderId, { phase: 'confirming', price, since: Date.now() });
    openAmend(orderId, price);
  };

  const beginCancel = (o: ActivityOrder) => {
    if (!exchange || needsConfirmNow('cancel-order')) {
      setCanceling({ order: o, submitted: false });
      return;
    }
    setLine(o.orderId, startCancel(Date.now()));
    submitPerpCancel(cancel, exchange, o, {
      onError: () => setLine(o.orderId, undefined),
    });
  };
  const beginDragAmend = (orderId: string, price: number) => {
    const o = find(orderId);
    if (!o) return;
    if (!exchange || needsConfirmNow('drag-amend')) {
      openAmend(orderId, price);
      return;
    }
    const newPrice = decStr(price, decimalsOf(tickRef.current) || 8);
    setUi((prev) => {
      const next = new Map(prev);
      const line = startAmend(
        prev.get(orderId),
        Number(o.price),
        newPrice,
        Date.now(),
      );
      if (line) next.set(orderId, line);
      else next.delete(orderId);
      return next;
    });
    amend
      .mutateAsync({
        exchange,
        accountId: o.accountId,
        symbol: o.ref.symbol,
        orderId: o.orderId,
        newPrice,
      })
      .catch(() => setLine(orderId, undefined));
  };

  const groupDrag: OrderDragCallbacks = {
    canGrab: (key) => {
      const g = groupOf(key);
      return !!g && g.phase === 'idle' && g.interactive;
    },
    start: (key) => {
      const g = groupOf(key);
      if (!g) return;
      draggingIds.current = grabbable(g);
      setUi((prev) => {
        const next = new Map(prev);
        for (const id of draggingIds.current) {
          next.set(id, {
            phase: 'dragging',
            price: g.price,
            since: Date.now(),
          });
        }
        return next;
      });
    },
    move: (_key, raw) => {
      const p = snapPriceToTick(raw, tickRef.current);
      const ids = draggingIds.current;
      if (p === undefined || ids.length === 0) return;
      setUi((prev) => {
        let next: Map<string, LineUi> | undefined;
        for (const id of ids) {
          const line = prev.get(id);
          if (line?.phase !== 'dragging' || line.price === p) continue;
          next ??= new Map(prev);
          next.set(id, { ...line, price: p });
        }
        return next ?? prev;
      });
    },
    end: (_key, raw) => {
      const dragged = draggingIds.current;
      draggingIds.current = [];
      const ids = dragged.filter((id) => find(id) !== undefined);
      const first = ids[0] ? find(ids[0]) : undefined;
      if (!first) {
        setUi((prev) => {
          const next = new Map(prev);
          for (const id of dragged) next.delete(id);
          return next;
        });
        return;
      }
      const line = releaseDrag(
        raw,
        Number(first.price),
        tickRef.current,
        Date.now(),
      );
      setUi((prev) => {
        const next = new Map(prev);
        for (const id of dragged) next.delete(id);
        for (const id of ids) if (line) next.set(id, line);
        return next;
      });
      if (line?.price === undefined) return;
      if (ids.length === 1) {
        beginDragAmend(first.orderId, line.price);
      } else {
        setPicking({
          mode: 'amend',
          orderIds: ids,
          price: line.price,
        });
      }
    },
    close: (key) => {
      const g = groupOf(key);
      if (!g) return;
      const ids = grabbable(g);
      if (ids.length === 1 && ids[0]) {
        const o = find(ids[0]);
        if (o) beginCancel(o);
      } else if (ids.length > 1) {
        setPicking({ mode: 'cancel', orderIds: ids });
      }
    },
    tap: (key, ref) => {
      const g = groupOf(key);
      if (g?.phase !== 'idle') return;
      const ids = g.orders.flatMap((m) => {
        const o = find(m.orderId);
        return o && isDraggableOrder(o) ? [o.orderId] : [];
      });
      const groupIds = g.orders.map((m) => m.orderId);
      if (ids.length === 0 && !infoRows(groupIds, ref)) {
        toast.info(t('perp-chart-tap-readonly'));
        return;
      }
      setActing({
        orderIds: ids,
        label: groupLabel(g, base, tick, false),
        groupIds,
        ...(ref !== undefined ? { ref } : {}),
      });
    },
    amend: {
      can: (key) => {
        const g = groupOf(key);
        return (
          !readOnly &&
          !!g &&
          g.phase === 'idle' &&
          g.interactive &&
          grabbable(g).length > 0
        );
      },
      open: (key) => {
        const g = groupOf(key);
        if (!g) return;
        const ids = grabbable(g);
        if (ids.length === 1 && ids[0]) openAmendInPlace(ids[0]);
        else if (ids.length > 1) setPicking({ mode: 'amend', orderIds: ids });
      },
    },
    button: (key, id) => {
      const side = orderTpslSideOfButton(id);
      const g = groupOf(key);
      if (!side || g?.phase !== 'idle') return;
      openTpsl(tpslable(g), side);
    },
    buttonDrag: {
      can: (key, id) => {
        const g = groupOf(key);
        return (
          !readOnly &&
          orderTpslSideOfButton(id) !== undefined &&
          g?.phase === 'idle' &&
          tpslable(g).length > 0
        );
      },
      move: (key, id, raw) => {
        const side = orderTpslSideOfButton(id);
        const px = snapPriceToTick(raw, tickRef.current);
        if (!side || px === undefined) return;
        setTpslDrag((d) => {
          if (d) return d.price === px ? d : { ...d, price: px };
          const g = groupOf(key);
          const ids = g ? tpslable(g) : [];
          return ids.length > 0 ? { orderIds: ids, side, price: px } : null;
        });
      },
      end: (key, id, raw) => {
        const held = tpslDrag;
        setTpslDrag(null);
        const side = orderTpslSideOfButton(id);
        if (!side) return;
        if (Number.isNaN(raw)) {
          const g = groupOf(key);
          if (g?.phase === 'idle') openTpsl(tpslable(g), side);
          return;
        }
        const g = groupOf(key);
        const ids = (held?.orderIds ?? (g ? tpslable(g) : [])).filter((oid) =>
          find(oid),
        );
        const first = ids[0] ? find(ids[0]) : undefined;
        const px = snapPriceToTick(raw, tickRef.current);
        if (!first || px === undefined) return;
        const why = orderTpslRefusal(first, side, px);
        if (why) {
          toast.warning(why);
          return;
        }
        openTpsl(ids, side, decStr(px, decimalsOf(tickRef.current) || 8));
      },
      cancel: () => setTpslDrag(null),
    },
    buttonHover: (key, id) => {
      const side = id === undefined ? undefined : orderTpslSideOfButton(id);
      setHoveredButton((cur) =>
        key === undefined || side === undefined
          ? cur === null
            ? cur
            : null
          : cur?.key === key && cur.side === side
            ? cur
            : { key, side },
      );
    },
    buttonTitle: (key, id) => {
      const side = orderTpslSideOfButton(id);
      const g = groupOf(key);
      if (!side || !g) return undefined;
      const set = tpslable(g).every((oid) => {
        const o = find(oid);
        return o !== undefined && hasOrderTpslLeg(o, side);
      });
      return t(
        side === 'tp'
          ? set
            ? 'perp-chart-order-tp-edit'
            : 'perp-chart-order-tp-add'
          : set
            ? 'perp-chart-order-sl-edit'
            : 'perp-chart-order-sl-add',
      );
    },
    hover: (key) => {
      setHoveredKey(key);
      const g = key ? groupOf(key) : undefined;
      if (g)
        setHover(
          g.orders.map((o) => o.orderId),
          'chart',
        );
      else clearHover('chart');
    },
    labelHover: infoCard.labelHover,
  };
  const isLeg = (key: string | undefined) =>
    key !== undefined && legs.orderIdOf(key) !== undefined;
  const orderDrag: OrderDragCallbacks = {
    ...groupDrag,
    canGrab: (key) => (isLeg(key) ? legs.canGrab(key) : groupDrag.canGrab(key)),
    start: (key) => (isLeg(key) ? legs.start(key) : groupDrag.start(key)),
    move: (key, price, perPx) =>
      isLeg(key) ? legs.move(key, price) : groupDrag.move(key, price, perPx),
    end: (key, price, perPx) =>
      isLeg(key) ? legs.end(key, price) : groupDrag.end(key, price, perPx),
    close: (key) => (isLeg(key) ? legs.close(key) : groupDrag.close(key)),
    tap: (key, ref) =>
      isLeg(key) ? legs.open(key) : groupDrag.tap?.(key, ref),
    amend: {
      can: (key) =>
        isLeg(key)
          ? !readOnly && legs.canOpen(key)
          : groupDrag.amend?.can(key) === true,
      open: (key) => (isLeg(key) ? legs.open(key) : groupDrag.amend?.open(key)),
    },
    hover: (key) => {
      if (!isLeg(key)) {
        groupDrag.hover?.(key);
        return;
      }
      setHoveredKey(undefined);
      const id = key === undefined ? undefined : legs.orderIdOf(key);
      if (id) setHover([id], 'chart');
    },
    labelHover: (key, anchor, ref) =>
      infoCard.labelHover(isLeg(key) ? undefined : key, anchor, ref),
    lineTitle: (key) =>
      isLeg(key) ? t('perp-chart-order-tpsl-line-title') : undefined,
  };

  const releasePicked = (keepId?: string) => {
    if (!picking) return;
    setUi((prev) => {
      const next = new Map(prev);
      for (const id of picking.orderIds) {
        if (id !== keepId && prev.get(id)?.phase === 'confirming') {
          next.delete(id);
        }
      }
      return next;
    });
    setPicking(null);
    clearHover('chart');
  };

  const cancelAll = async (ids: string[]) => {
    if (!exchange) return;
    setCancelingAll({ orderIds: ids, running: true });
    for (const id of ids) {
      const o = find(id);
      if (!o) continue;
      setLine(id, startCancel(Date.now()));
      try {
        await cancel.mutateAsync({
          exchange,
          accountId: o.accountId,
          symbol: o.ref.symbol,
          orderId: o.orderId,
        });
      } catch {
        setLine(id, undefined);
      }
    }
    setCancelingAll(null);
  };

  const tpslOrder = tpsl ? find(tpsl.orderId) : undefined;
  const amendOrder = amending
    ? (find(amending.order.orderId) ?? amending.order)
    : undefined;
  const positionOf = (o: ActivityOrder) => {
    const wantLong = o.reduceOnly ? o.side === 'sell' : o.side === 'buy';
    return (
      positions.find((p) => p.side === (wantLong ? 'long' : 'short')) ??
      positions[0]
    );
  };

  const infoRows = (ids: readonly string[], ref: number | undefined) => {
    const orders = ids.flatMap((id) => {
      const o = find(id);
      return o ? [o] : [];
    });
    const info = exchange
      ? orderGroupInfo(orders, positions, ref, exchange, feeRate)
      : undefined;
    return info ? (
      <OrderInfoRows info={info} orders={orders} tick={tick} base={base} />
    ) : undefined;
  };
  const shownGroup = infoCard.shown
    ? groups.find((g) => g.key === infoCard.shown?.key)
    : undefined;
  const hoverRows =
    infoCard.shown && shownGroup?.phase === 'idle'
      ? infoRows(
          shownGroup.orders.map((m) => m.orderId),
          infoCard.shown.ref,
        )
      : undefined;
  const dialogs = (
    <>
      {infoCard.shown && hoverRows ? (
        <LineInfoCard anchor={infoCard.shown.anchor}>{hoverRows}</LineInfoCard>
      ) : null}
      {amending && exchange ? (
        <AmendOrderDialog
          order={amendOrder ?? amending.order}
          exchange={exchange}
          initialPrice={amending.price}
          onSubmitted={(sent) => {
            setAmending((a) => (a ? { ...a, submitted: true } : a));
            setUi((prev) => {
              const id = amending.order.orderId;
              const next = new Map(prev);
              const line = startAmend(
                prev.get(id),
                Number((amendOrder ?? amending.order).price),
                sent.newPrice,
                Date.now(),
              );
              if (line) next.set(id, line);
              else next.delete(id);
              return next;
            });
          }}
          onFailed={() => {
            setLine(amending.order.orderId, undefined);
            setAmending(null);
          }}
          onClose={() => {
            setUi((prev) => {
              const line = prev.get(amending.order.orderId);
              if (line?.phase !== 'confirming') return prev;
              const next = new Map(prev);
              next.delete(amending.order.orderId);
              return next;
            });
            setAmending(null);
          }}
        />
      ) : null}
      {canceling && exchange ? (
        <CancelOrderConfirmDialog
          order={canceling.order}
          exchange={exchange}
          simulated={simulated}
          base={base}
          tick={tick}
          cancel={cancel}
          onSubmitted={() => {
            setCanceling((c) => (c ? { ...c, submitted: true } : c));
            setLine(canceling.order.orderId, startCancel(Date.now()));
          }}
          onFailed={() => {
            setCanceling((c) => (c ? { ...c, submitted: false } : c));
            setLine(canceling.order.orderId, undefined);
          }}
          onClose={() => setCanceling(null)}
        />
      ) : null}
      {acting ? (
        <OrderActionDialog
          title={acting.label}
          count={acting.orderIds.length}
          info={infoRows(acting.groupIds, acting.ref)}
          onAmend={() => {
            const ids = acting.orderIds;
            setActing(null);
            if (ids.length === 1 && ids[0]) openAmendInPlace(ids[0]);
            else setPicking({ mode: 'amend', orderIds: ids });
          }}
          onCancel={() => {
            const ids = acting.orderIds;
            setActing(null);
            const o = ids.length === 1 && ids[0] ? find(ids[0]) : undefined;
            if (o) beginCancel(o);
            else setPicking({ mode: 'cancel', orderIds: ids });
          }}
          onClose={() => setActing(null)}
        />
      ) : null}
      {picking ? (
        <OrderPickerDialog
          mode={picking.mode}
          orders={picking.orderIds.flatMap((id) => {
            const o = find(id);
            return o ? [o] : [];
          })}
          base={base}
          tick={tick}
          {...(picking.mode === 'tpsl' ? { side: picking.side } : {})}
          {...(picking.mode === 'amend' && picking.price !== undefined
            ? { toPrice: picking.price }
            : {})}
          onPick={(id) => {
            const p = picking;
            releasePicked(id);
            if (p.mode === 'tpsl') {
              beginTpsl({
                orderId: id,
                side: p.side,
                ...(p.trigger === undefined ? {} : { trigger: p.trigger }),
              });
            } else if (p.mode === 'amend') {
              if (p.price === undefined) openAmendInPlace(id);
              else beginDragAmend(id, p.price);
            } else {
              const o = find(id);
              if (o) beginCancel(o);
            }
          }}
          onCancelAll={() => {
            const ids = picking.orderIds;
            setPicking(null);
            clearHover('chart');
            setCancelingAll({ orderIds: ids, running: false });
          }}
          onClose={() => releasePicked()}
        />
      ) : null}
      {tpslOrder && tpsl && exchange ? (
        <PerpOrderTpslDialog
          key={`${tpsl.orderId}:${tpsl.side}:${tpsl.trigger ?? ''}:${tpsl.remove ? 'rm' : ''}`}
          order={tpslOrder}
          exchange={exchange}
          tick={tick}
          leverage={
            orderLeverageBadge(tpslOrder, positionOf(tpslOrder)).leverage
          }
          focusSide={tpsl.remove ? undefined : tpsl.side}
          initialTrigger={tpsl.trigger}
          removeSide={tpsl.remove ? tpsl.side : undefined}
          onApplied={() => {
            if (tpsl.lineKey) legs.applied({ ...tpsl, lineKey: tpsl.lineKey });
          }}
          onClose={() => {
            if (tpsl.lineKey) legs.dialogClosed(tpsl.lineKey);
            setTpsl(null);
          }}
        />
      ) : null}
      {cancelingAll ? (
        <CancelAllConfirmDialog
          orders={cancelingAll.orderIds.flatMap((id) => {
            const o = find(id);
            return o ? [o] : [];
          })}
          base={base}
          tick={tick}
          running={cancelingAll.running}
          onConfirm={() => void cancelAll(cancelingAll.orderIds)}
          onClose={() => setCancelingAll(null)}
        />
      ) : null}
    </>
  );

  return { orderLines: linesWithPreview, orderDrag, dialogs };
}

const NO_POSITIONS: readonly PerpPanelPosition[] = [];
const NO_IDS: readonly string[] = [];

function groupLabel(
  g: OrderGroup,
  base: string,
  tick: string | undefined,
  compact: boolean,
): string {
  if (g.phase === 'amending') {
    return `${t('perp-chart-amending')} ${fmtPrice(g.price, tick)}`;
  }
  if (g.phase === 'canceling') {
    return `${t('perp-chart-canceling')} ${fmtPrice(g.price, tick)}`;
  }
  return orderGroupText(groupLabelInput(g), base, tick, { compact });
}

function fmtTime(ts: number): string {
  const time = fmtHms(ts);
  if (sameZonedDay(ts, Date.now())) return time;
  return `${fmtMonthDay(ts)} ${time}`;
}

function OrderRow({ order, base }: { order: ActivityOrder; base: string }) {
  return (
    <span className='flex min-w-0 items-center gap-3 font-mono text-xs'>
      <span className='text-muted-foreground'>
        {fmtTime(order.exchangeCreatedTs ?? order.createdTs)}
      </span>
      <span className='text-muted-foreground'>#{order.orderId.slice(-6)}</span>
      <span>
        {fmtSize(order.quantity)} {base}
      </span>
      {order.reduceOnly ? (
        <span className='rounded bg-secondary px-1 py-0.25 font-sans text-[10px] text-muted-foreground'>
          {t('perp-chart-reduce-only')}
        </span>
      ) : null}
    </span>
  );
}

function OrderPickerDialog({
  mode,
  orders,
  base,
  tick,
  toPrice,
  side,
  onPick,
  onCancelAll,
  onClose,
}: {
  mode: 'amend' | 'cancel' | 'tpsl';
  orders: ActivityOrder[];
  base: string;
  tick: string | undefined;
  toPrice?: number;
  side?: 'tp' | 'sl';
  onPick: (orderId: string) => void;
  onCancelAll: () => void;
  onClose: () => void;
}) {
  const price = orders[0]?.price;
  const setHover = useOrderHover((s) => s.set);
  const clearHover = useOrderHover((s) => s.clear);
  return (
    <ModalSheet onClose={onClose} className='md:w-100'>
      <div className='flex flex-col gap-3 p-4 pb-[max(1rem,env(safe-area-inset-bottom))] md:pb-4'>
        <div className='font-semibold text-sm'>
          {mode === 'amend'
            ? t('perp-chart-pick-amend-title')
            : mode === 'tpsl'
              ? t('perp-chart-pick-tpsl-title')
              : t('perp-chart-pick-cancel-title')}
        </div>
        <div className='text-[11px] text-muted-foreground'>
          {mode === 'tpsl'
            ? t('perp-chart-pick-tpsl-hint', {
                n: orders.length,
                price: fmtPrice(price, tick),
              })
            : mode === 'amend'
              ? toPrice === undefined
                ? t('perp-chart-pick-amend-hint-same', {
                    n: orders.length,
                    price: fmtPrice(price, tick),
                  })
                : t('perp-chart-pick-amend-hint', {
                    n: orders.length,
                    from: fmtPrice(price, tick),
                    to: fmtPrice(toPrice, tick),
                  })
              : t('perp-chart-pick-cancel-hint', {
                  n: orders.length,
                  price: fmtPrice(price, tick),
                })}
        </div>
        <ul className='flex flex-col divide-y divide-border rounded-md border border-border'>
          {orders.map((o) => (
            <li key={o.orderId}>
              <button
                type='button'
                onClick={() => onPick(o.orderId)}
                onMouseEnter={() => setHover([o.orderId], 'chart')}
                onMouseLeave={() => clearHover('chart')}
                className='flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left hover:bg-secondary/60'
              >
                <OrderRow order={o} base={base} />
                <span
                  className={cn(
                    'shrink-0 text-xs',
                    mode === 'cancel' ? 'text-destructive' : 'text-primary',
                  )}
                >
                  {mode === 'tpsl'
                    ? side && hasOrderTpslLeg(o, side)
                      ? t(
                          side === 'tp'
                            ? 'perp-chart-order-tp-edit'
                            : 'perp-chart-order-sl-edit',
                        )
                      : t(
                          side === 'sl'
                            ? 'perp-chart-order-sl-add'
                            : 'perp-chart-order-tp-add',
                        )
                    : mode === 'amend'
                      ? t('option-amend')
                      : t('order-cancel-order-action')}
                </span>
              </button>
            </li>
          ))}
        </ul>
        {mode === 'cancel' ? (
          <button
            type='button'
            onClick={onCancelAll}
            className='rounded-lg border border-destructive/60 py-2.5 font-semibold text-destructive text-sm hover:bg-destructive/10'
          >
            {t('perp-chart-cancel-all', { n: orders.length })}
          </button>
        ) : null}
      </div>
    </ModalSheet>
  );
}

function OrderActionDialog({
  title,
  count,
  info,
  onAmend,
  onCancel,
  onClose,
}: {
  title: string;
  count: number;
  info?: ReactNode;
  onAmend: () => void;
  onCancel: () => void;
  onClose: () => void;
}) {
  return (
    <ModalSheet onClose={onClose} dismissible className='md:w-100'>
      <div className='flex flex-col gap-3 p-4 pb-[max(1rem,env(safe-area-inset-bottom))] md:pb-4'>
        <div className='break-words pr-8 font-mono font-semibold text-sm'>
          {title}
        </div>
        {count > 1 ? (
          <div className='text-[11px] text-muted-foreground'>
            {t('perp-chart-tap-multi-hint', { n: count })}
          </div>
        ) : null}
        {info ? (
          <div className='max-h-[45dvh] overflow-y-auto rounded-md border border-border p-2.5 text-[11px]'>
            {info}
          </div>
        ) : null}
        {count === 0 ? (
          <div className='text-[11px] text-muted-foreground'>
            {t('perp-chart-tap-readonly')}
          </div>
        ) : null}
        <div className={cn('flex gap-2.5', count === 0 && 'hidden')}>
          <button
            type='button'
            onClick={onAmend}
            className='flex-1 rounded-lg border border-input py-2.5 font-semibold text-sm hover:bg-secondary/60'
          >
            {t('option-amend')}
          </button>
          <button
            type='button'
            onClick={onCancel}
            className='flex-1 rounded-lg border border-destructive/60 py-2.5 font-semibold text-destructive text-sm hover:bg-destructive/10'
          >
            {t('order-cancel-order-action')}
          </button>
        </div>
      </div>
    </ModalSheet>
  );
}

function CancelAllConfirmDialog({
  orders,
  base,
  tick,
  running,
  onConfirm,
  onClose,
}: {
  orders: ActivityOrder[];
  base: string;
  tick: string | undefined;
  running: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <ModalSheet
      onClose={() => {
        if (!running) onClose();
      }}
      closable={!running}
      className='md:w-100'
    >
      <div className='flex flex-col gap-3 p-4 pb-[max(1rem,env(safe-area-inset-bottom))] md:pb-4'>
        <div className='font-semibold text-sm'>
          {t('perp-chart-cancel-all-confirm-title', { n: orders.length })}
        </div>
        <div className='text-[11px] text-muted-foreground'>
          {t('perp-chart-cancel-all-confirm-hint')}
        </div>
        <ul className='flex flex-col divide-y divide-border rounded-md border border-border'>
          {orders.map((o) => (
            <li
              key={o.orderId}
              className='flex items-center justify-between gap-3 px-3 py-2'
            >
              <OrderRow order={o} base={base} />
              <span className='font-mono text-xs'>
                {fmtPrice(o.price, tick)}
              </span>
            </li>
          ))}
        </ul>
        <div className='flex gap-2.5'>
          <button
            type='button'
            onClick={onClose}
            disabled={running}
            className='basis-24 rounded-lg border border-input py-2.5 text-muted-foreground text-sm disabled:opacity-60'
          >
            {t('order-keep-order')}
          </button>
          <button
            type='button'
            onClick={onConfirm}
            disabled={running}
            className='flex-1 rounded-lg bg-destructive py-2.5 font-bold text-destructive-foreground text-sm hover:brightness-110 disabled:opacity-60'
          >
            {running
              ? t('order-canceling')
              : t('perp-chart-cancel-all-confirm')}
          </button>
        </div>
      </div>
    </ModalSheet>
  );
}
