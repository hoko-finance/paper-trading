import type { ExchangeId } from '@hoko/schemas';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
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
  breakevenCarried,
  breakevenOnOf,
  ladderOnOf,
  protectionRequest,
  seedProtection,
  tpFilledOf,
} from '@/lib/perp-protection-set';
import { newRule, type PositionRuleDraft } from '@/lib/position-tpsl-rules';
import { decimalsOf } from '@/lib/price-format';
import type { OrderLineDraw } from '@/lib/vela/order-layer';
import { snapPriceToTick } from '@/lib/vela/order-lines';
import type { LineActionCallbacks } from '@/lib/vela/perp-vela-chart';
import { positionOfEntryKey } from '@/lib/vela/position-lines';
import {
  type ChartPosition,
  type DragLeg,
  decorateDragButtons,
  dragOutDraft,
  dragPreviewLine,
  dropRefusal,
  legOfButton,
  type PlacingLine,
  placingLineDraw,
  positionDragZone,
  positionHasLeg,
  settlePlacing,
} from '@/lib/vela/tpsl-drag';

export function useChartTpslDrag({
  exchange,
  feeRate,
  tick,
  positions,
  protection,
  stale,
  readOnly,
  always,
}: {
  exchange: ExchangeId | undefined;
  feeRate?: number | undefined;
  tick: string | undefined;
  positions: readonly ChartPosition[];
  protection: readonly PriceLevel[];
  stale: boolean;
  readOnly: boolean;
  always: boolean;
}): {
  decorate: (lines: readonly OrderLineDraw[]) => OrderLineDraw[];
  lineActions: Pick<
    LineActionCallbacks,
    'buttonDrag' | 'buttonTitle' | 'buttonHover' | 'hover'
  >;
  dialogs: ReactNode;
  openEditor: (who: string, leg: DragLeg) => void;
} {
  const [hovered, setHovered] = useState<string | undefined>();
  const [hoveredButton, setHoveredButton] = useState<{
    key: string;
    id: string;
  }>();
  const [drag, setDrag] = useState<{
    who: string;
    leg: DragLeg;
    price: number;
  } | null>(null);
  const [placing, setPlacing] = useState<readonly PlacingLine[]>([]);
  const [opening, setOpening] = useState<{
    who: string;
    leg: DragLeg;
    price: number;
    draft: PositionRuleDraft;
    direct: boolean;
    before: readonly string[];
  } | null>(null);
  const positionsRef = useRef(positions);
  positionsRef.current = positions;
  const protectionRef = useRef(protection);
  protectionRef.current = protection;
  const find = (who: string) =>
    positionsRef.current.find((p) => positionIdentity(p) === who);
  const sideKeys = (who: string, leg: DragLeg) =>
    protectionRef.current
      .filter((l) => l.who === who && l.kind === leg)
      .map((l) => l.key);

  const settle = () =>
    setPlacing((prev) =>
      prev.length === 0
        ? prev
        : settlePlacing(
            prev,
            protectionRef.current,
            new Set(positionsRef.current.map(positionIdentity)),
            tick,
            Date.now(),
          ),
    );
  // biome-ignore lint/correctness/useExhaustiveDependencies: reads a ref; settle once whenever the list changes
  useEffect(settle, [protection, positions]);
  const busy = placing.length > 0;
  useSettleWhileBusy(busy, settle);

  const openingGone =
    opening !== null &&
    !positions.some((p) => positionIdentity(p) === opening.who);
  useEffect(() => {
    if (!openingGone) return;
    setOpening(null);
    toast.info(t('perp-chart-position-gone'));
  }, [openingGone]);

  const canAct = !readOnly && !stale && exchange !== undefined;
  const idle = drag === null && opening === null;
  const hasLeg = useCallback(
    (who: string, leg: DragLeg) =>
      positionHasLeg(protection, who, leg) ||
      placing.some((p) => p.who === who && p.leg === leg),
    [protection, placing],
  );
  const decorate = useMemo(
    () => (lines: readonly OrderLineDraw[]) => {
      const out = decorateDragButtons(lines, {
        hovered,
        always,
        canDrag: (who) =>
          canAct && idle && positions.some((p) => positionIdentity(p) === who),
        hasLeg,
      });
      const position = drag
        ? positions.find((p) => positionIdentity(p) === drag.who)
        : undefined;
      if (drag && position) {
        const zone = positionDragZone(position, drag.leg);
        out.push({
          ...dragPreviewLine({
            who: drag.who,
            leg: drag.leg,
            price: drag.price,
            position: { ...position, exchange: position.ref.exchange },
            tick,
            feeRate,
            opposite: protection
              .filter((l) => l.who === drag.who && l.kind !== drag.leg)
              .filter((l) => l.kind === 'tp' || l.kind === 'sl')
              .map((l) => l.price),
          }),
          ...(zone ? { zone } : {}),
        });
      } else if (hoveredButton && idle) {
        const leg = legOfButton(hoveredButton.id);
        const who = positionOfEntryKey(hoveredButton.key);
        const held = who
          ? positions.find((p) => positionIdentity(p) === who)
          : undefined;
        const zone = leg && held ? positionDragZone(held, leg) : undefined;
        const i = out.findIndex((l) => l.key === hoveredButton.key);
        const line = i >= 0 ? out[i] : undefined;
        if (zone && line) out[i] = { ...line, zone };
      }
      for (const p of placing) out.push(placingLineDraw(p, tick));
      return out;
    },
    [
      hovered,
      hoveredButton,
      always,
      canAct,
      idle,
      positions,
      hasLeg,
      drag,
      placing,
      tick,
      protection,
      feeRate,
    ],
  );

  const snap = (price: number) =>
    Number.isFinite(price) ? snapPriceToTick(price, tick) : undefined;
  const target = (key: string, id: string) => {
    const leg = legOfButton(id);
    const who = positionOfEntryKey(key);
    return leg && who ? { leg, who } : undefined;
  };

  const lineActions = {
    buttonDrag: {
      can: (key: string, id: string) => {
        const tg = target(key, id);
        return (
          tg !== undefined &&
          canAct &&
          idle &&
          !hasLeg(tg.who, tg.leg) &&
          find(tg.who) !== undefined
        );
      },
      move: (key: string, id: string, price: number) => {
        const tg = target(key, id);
        const px = snap(price);
        if (tg && px !== undefined) setDrag({ ...tg, price: px });
      },
      cancel: () => setDrag(null),
      end: (key: string, id: string, price: number) => {
        setDrag(null);
        const tg = target(key, id);
        if (!tg) return;
        if (Number.isNaN(price)) {
          toast.info(
            t(
              tg.leg === 'tp'
                ? 'perp-chart-drag-tp-title'
                : 'perp-chart-drag-sl-title',
            ),
          );
          return;
        }
        const position = find(tg.who);
        const px = snap(price);
        if (!position || px === undefined || !exchange) return;
        const why = dropRefusal(position, tg.leg, px);
        if (why) {
          toast.warning(why);
          return;
        }
        const trigger = px.toFixed(decimalsOf(tick));
        setOpening({
          ...tg,
          price: px,
          before: sideKeys(tg.who, tg.leg),
          draft: dragOutDraft(tg.leg, trigger, positionCtxOf(position)),
          direct: !needsConfirmNow('drag-tpsl'),
        });
      },
    },
    buttonTitle: (key: string, id: string) => {
      const leg = legOfButton(id);
      if (leg === undefined) return undefined;
      if (leg === 'sl') return t('perp-chart-drag-sl-title');
      const who = positionOfEntryKey(key);
      const held = who
        ? positions.find((p) => positionIdentity(p) === who)
        : undefined;
      return held && positionDragZone(held, 'tp')?.loss
        ? t('perp-chart-drag-tp-title-loss')
        : t('perp-chart-drag-tp-title');
    },
    buttonHover: (key: string | undefined, id: string | undefined) =>
      setHoveredButton(
        key !== undefined && id !== undefined && legOfButton(id) !== undefined
          ? { key, id }
          : undefined,
      ),
    hover: (key: string | undefined) =>
      setHovered(key?.startsWith('entry:') ? key : undefined),
  } satisfies Pick<
    LineActionCallbacks,
    'buttonDrag' | 'buttonTitle' | 'buttonHover' | 'hover'
  >;

  const markPlacing = (
    who: string,
    leg: DragLeg,
    price: number,
    before: readonly string[],
  ) =>
    setPlacing((prev) => [
      ...prev,
      { who, leg, price, before, since: Date.now() },
    ]);
  const unmark = (who: string, leg: DragLeg, price: number) =>
    setPlacing((prev) =>
      prev.filter(
        (p) => !(p.who === who && p.leg === leg && p.price === price),
      ),
    );

  const position = opening ? find(opening.who) : undefined;
  let dialogs: ReactNode = null;
  if (opening && position && exchange) {
    const { who, leg, price, before } = opening;
    dialogs = opening.direct ? (
      <ChartTpslPlace
        key={opening.draft.id}
        position={position}
        exchange={exchange}
        tick={tick}
        draft={opening.draft}
        onSubmitted={() => markPlacing(who, leg, price, before)}
        onFailed={() => unmark(who, leg, price)}
        onNeedsEditor={() => setOpening({ ...opening, direct: false })}
        onClose={() => setOpening(null)}
      />
    ) : (
      <PerpPositionTpslDialog
        key={opening.draft.id}
        position={position}
        exchange={exchange}
        tick={tick}
        prefill={opening.draft}
        onApplied={() => {
          if (Number.isFinite(price)) markPlacing(who, leg, price, before);
        }}
        onClose={() => setOpening(null)}
      />
    );
  }

  const openEditor = (who: string, leg: DragLeg) => {
    const held = find(who);
    if (!held || opening) return;
    const ctx = positionCtxOf(held);
    setOpening({
      who,
      leg,
      price: Number.NaN,
      before: sideKeys(who, leg),
      draft: newRule(leg, 'fixed', { qty: String(ctx.qty) }),
      direct: false,
    });
  };

  return { decorate, lineActions, dialogs, openEditor };
}

function ChartTpslPlace({
  position,
  exchange,
  tick,
  draft,
  onSubmitted,
  onFailed,
  onNeedsEditor,
  onClose,
}: {
  position: ChartPosition;
  exchange: ExchangeId;
  tick: string | undefined;
  draft: PositionRuleDraft;
  onSubmitted: () => void;
  onFailed: () => void;
  onNeedsEditor: () => void;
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
  const needsEditorRef = useRef(onNeedsEditor);
  needsEditorRef.current = onNeedsEditor;
  useEffect(() => {
    const id = setTimeout(() => {
      if (!fired.current) {
        fired.current = true;
        needsEditorRef.current();
      }
    }, 10_000);
    return () => clearTimeout(id);
  }, []);
  useEffect(() => {
    if (fired.current || !seed || missing || submit.isPending) return;
    fired.current = true;
    const breakevenOn = breakevenOnOf(position, triggers.data);
    const tpFilled = tpFilledOf(position, triggers.data);
    const drafts = [...seed.drafts, draft];
    const grid = { qtyDp, lotSize };
    if (
      breakevenCarried(breakevenOn, seed.drafts, ctx, grid, tpFilled) &&
      !breakevenCarried(breakevenOn, drafts, ctx, grid, tpFilled)
    ) {
      onNeedsEditor();
      return;
    }
    const req = protectionRequest({
      p: position,
      drafts,
      existing: seed.existing,
      removed: [],
      breakeven: breakevenOn,
      ladder: ladderOnOf(position, triggers.data),
      tpFilled,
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
      .finally(onClose);
  });
  return null;
}
