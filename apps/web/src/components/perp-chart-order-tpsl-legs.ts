import type { ActivityOrder } from '@hoko/schemas';
import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'react-toastify';
import { useSettleWhileBusy } from '@/hooks/use-settle-while-busy';
import { t } from '@/i18n';
import { decStr } from '@/lib/option-format';
import { decimalsOf } from '@/lib/price-format';
import type { OrderLineDraw } from '@/lib/vela/order-layer';
import { snapPriceToTick } from '@/lib/vela/order-lines';
import {
  type OrderTpslLegState,
  orderTpslDrawnLegs,
  orderTpslLegEditable,
  orderTpslLegLines,
  orderTpslLineKey,
  orderTpslRefusal,
  parseOrderTpslLineKey,
  settleOrderTpslLegs,
} from '@/lib/vela/order-tpsl';

export interface OrderTpslLegDialog {
  orderId: string;
  side: 'tp' | 'sl';
  trigger?: string;
  remove?: true;
  lineKey: string;
}

const NO_LINES: OrderLineDraw[] = [];

export function useOrderTpslLegs({
  openOrders,
  tick,
  readOnly,
  compact,
  show,
  open,
}: {
  openOrders: readonly ActivityOrder[];
  tick: string | undefined;
  readOnly: boolean;
  compact: boolean;
  show: boolean;
  open: (d: OrderTpslLegDialog) => void;
}) {
  const [ui, setUi] = useState<ReadonlyMap<string, OrderTpslLegState>>(
    () => new Map(),
  );
  const ordersRef = useRef(openOrders);
  ordersRef.current = openOrders;
  const tickRef = useRef(tick);
  tickRef.current = tick;

  const set = (key: string, state: OrderTpslLegState | undefined) =>
    setUi((prev) => {
      const next = new Map(prev);
      if (state) next.set(key, state);
      else next.delete(key);
      return next;
    });

  useEffect(() => {
    setUi((prev) => settleOrderTpslLegs(prev, openOrders, Date.now()));
  }, [openOrders]);
  const busy = [...ui.values()].some(
    (s) =>
      s.phase === 'amending' ||
      s.phase === 'canceling' ||
      s.phase === 'placing',
  );
  useSettleWhileBusy(busy, () =>
    setUi((prev) => settleOrderTpslLegs(prev, ordersRef.current, Date.now())),
  );

  const lines = useMemo(
    () =>
      show
        ? orderTpslLegLines(
            openOrders,
            ui,
            tick,
            readOnly || tick === undefined,
            { compact },
          )
        : NO_LINES,
    [show, openOrders, ui, tick, readOnly, compact],
  );
  const linesRef = useRef(lines);
  linesRef.current = lines;

  const lineOf = (key: string) => linesRef.current.find((l) => l.key === key);
  const legOf = (key: string) => {
    const id = parseOrderTpslLineKey(key);
    const o = id
      ? ordersRef.current.find((x) => x.orderId === id.orderId)
      : undefined;
    const leg =
      id && o
        ? orderTpslDrawnLegs(o).find(
            (l) => l.side === id.side && l.stage === id.stage,
          )
        : undefined;
    return id && o && leg ? { id, order: o, leg: leg.leg } : undefined;
  };
  const openFrom = (key: string, extra: { remove?: true } = {}) => {
    const l = legOf(key);
    if (!l || lineOf(key)?.phase !== 'idle') return;
    if (!orderTpslLegEditable(l.order) || l.id.stage !== undefined) {
      toast.info(t('perp-chart-order-tpsl-readonly'));
      return;
    }
    open({ orderId: l.order.orderId, side: l.id.side, lineKey: key, ...extra });
  };

  return {
    lines,
    canGrab: (key: string) => {
      const line = lineOf(key);
      return line?.draggable === true && line.phase === 'idle';
    },
    start: (key: string) => {
      const l = legOf(key);
      if (!l) return;
      set(key, {
        phase: 'dragging',
        price: Number(l.leg.triggerPrice),
        since: Date.now(),
      });
    },
    move: (key: string, raw: number) => {
      const px = snapPriceToTick(raw, tickRef.current);
      if (px === undefined) return;
      setUi((prev) => {
        const cur = prev.get(key);
        if (cur?.phase !== 'dragging' || cur.price === px) return prev;
        return new Map(prev).set(key, { ...cur, price: px });
      });
    },
    end: (key: string, raw: number) => {
      const l = legOf(key);
      const px = Number.isFinite(raw)
        ? snapPriceToTick(raw, tickRef.current)
        : undefined;
      if (!l || px === undefined || px === Number(l.leg.triggerPrice)) {
        set(key, undefined);
        return;
      }
      const why = orderTpslRefusal(l.order, l.id.side, px);
      if (why) {
        toast.warning(why);
        set(key, undefined);
        return;
      }
      set(key, { phase: 'confirming', price: px, since: Date.now() });
      open({
        orderId: l.order.orderId,
        side: l.id.side,
        trigger: decStr(px, decimalsOf(tickRef.current) || 8),
        lineKey: key,
      });
    },
    close: (key: string) => openFrom(key, { remove: true }),
    open: openFrom,
    canOpen: (key: string) => lineOf(key)?.phase === 'idle',
    orderIdOf: (key: string) => parseOrderTpslLineKey(key)?.orderId,
    applied: (d: OrderTpslLegDialog) => {
      const l = legOf(d.lineKey);
      if (!l || (!d.remove && d.trigger === undefined)) return;
      const before = Number(l.leg.triggerPrice);
      setUi((prev) => {
        const cur = prev.get(d.lineKey);
        const price = d.remove ? before : (cur?.price ?? before);
        return new Map(prev).set(d.lineKey, {
          phase: d.remove ? 'canceling' : 'amending',
          price,
          since: Date.now(),
          from: l.leg.triggerPrice,
        });
      });
    },
    placing: (orderId: string, side: 'tp' | 'sl', price: number) => {
      const key = orderTpslLineKey(orderId, side);
      const had = legOf(key);
      set(
        key,
        had
          ? {
              phase: 'amending',
              price,
              since: Date.now(),
              from: had.leg.triggerPrice,
            }
          : { phase: 'placing', price, since: Date.now() },
      );
    },
    reset: (lineKey: string) => set(lineKey, undefined),
    dialogClosed: (lineKey: string) =>
      setUi((prev) =>
        prev.get(lineKey)?.phase === 'confirming'
          ? (() => {
              const next = new Map(prev);
              next.delete(lineKey);
              return next;
            })()
          : prev,
      ),
  };
}
