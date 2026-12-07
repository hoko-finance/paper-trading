import type { ExchangeId, PerpPanelPosition } from '@hoko/schemas';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'react-toastify';
import { useSettleWhileBusy } from '@/hooks/use-settle-while-busy';
import { t } from '@/i18n';
import { positionIdentity } from '@/lib/chart-overlays';
import { needsConfirmNow } from '@/lib/confirm-prefs';
import { useReversePerpPosition } from '@/lib/perp-orders';
import type { OrderLineDraw } from '@/lib/vela/order-layer';
import type { LineActionCallbacks } from '@/lib/vela/perp-vela-chart';
import {
  decorateEntryLines,
  type PositionLinePhase,
  type PositionLineUi,
  type PositionLineUiMap,
  positionOfEntryKey,
  REVERSE_BUTTON,
  settlePositionLines,
} from '@/lib/vela/position-lines';
import {
  PositionMarketConfirm,
  reverseRequestOf,
  usePositionMarketClose,
} from './perp-positions-panel';

export function useChartPositionActions({
  exchange,
  simulated,
  tick,
  positions,
  stale,
  readOnly,
  alwaysButtons = false,
}: {
  exchange: ExchangeId | undefined;
  simulated: boolean | undefined;
  tick: string | undefined;
  positions: readonly PerpPanelPosition[];
  stale: boolean;
  readOnly: boolean;
  alwaysButtons?: boolean;
}): {
  decorate: (lines: readonly OrderLineDraw[]) => OrderLineDraw[];
  lineActions: LineActionCallbacks;
  dialogs: ReactNode;
} {
  const [ui, setUi] = useState<PositionLineUiMap>(() => new Map());
  const [hovered, setHovered] = useState<string | undefined>();
  const [confirming, setConfirming] = useState<{
    who: string;
    mode: 'closeAll' | 'reverse';
    direct: boolean;
  } | null>(null);
  const [submitted, setSubmitted] = useState<typeof confirming>(null);
  const positionsRef = useRef(positions);
  positionsRef.current = positions;
  const find = (who: string) =>
    positionsRef.current.find((p) => positionIdentity(p) === who);

  useEffect(() => {
    setUi((prev) => settlePositionLines(prev, positions, Date.now()));
  }, [positions]);
  const inFlight = ui.size > 0;
  useSettleWhileBusy(inFlight, () =>
    setUi((prev) =>
      settlePositionLines(prev, positionsRef.current, Date.now()),
    ),
  );
  const confirmingGone =
    confirming !== null &&
    !confirming.direct &&
    !positions.some((p) => positionIdentity(p) === confirming.who)
      ? submitted === confirming
        ? 'own'
        : 'elsewhere'
      : null;
  useEffect(() => {
    if (!confirmingGone) return;
    setConfirming(null);
    if (confirmingGone === 'elsewhere')
      toast.info(t('perp-chart-position-gone'));
  }, [confirmingGone]);

  const canAct = !readOnly && !stale && exchange !== undefined;
  const decorate = useMemo(
    () => (lines: readonly OrderLineDraw[]) =>
      decorateEntryLines(lines, {
        ui,
        hovered,
        canAct,
        tick,
        always: alwaysButtons,
      }),
    [ui, hovered, canAct, tick, alwaysButtons],
  );

  const open = (key: string, mode: 'closeAll' | 'reverse') => {
    const who = positionOfEntryKey(key);
    if (!who || !find(who) || ui.has(who)) return;
    const direct = mode === 'closeAll' && !needsConfirmNow('close-all');
    setConfirming({ who, mode, direct });
  };
  const lineActions: LineActionCallbacks = {
    close: (key) => open(key, 'closeAll'),
    button: (key, id) => {
      if (id === REVERSE_BUTTON) open(key, 'reverse');
    },
    hover: (key) => setHovered(key?.startsWith('entry:') ? key : undefined),
  };

  const position = confirming ? find(confirming.who) : undefined;
  const mark = (who: string, phase: PositionLinePhase, quantity: string) =>
    setUi((prev) => {
      const next = new Map(prev);
      const line: PositionLineUi = { phase, since: Date.now(), quantity };
      next.set(who, line);
      return next;
    });
  const answered = (who: string) =>
    setUi((prev) => {
      const line = prev.get(who);
      if (!line || line.answered) return prev;
      const next = new Map(prev);
      next.set(who, { ...line, answered: true });
      return settlePositionLines(next, positionsRef.current, Date.now());
    });
  const unmark = (who: string) =>
    setUi((prev) => {
      if (!prev.has(who)) return prev;
      const next = new Map(prev);
      next.delete(who);
      return next;
    });

  const dialogs =
    confirming && position && exchange ? (
      <ChartPositionConfirm
        key={`${confirming.who}:${confirming.mode}`}
        position={position}
        exchange={exchange}
        simulated={simulated}
        tick={tick}
        mode={confirming.mode}
        direct={confirming.direct}
        onSubmitted={() => {
          setSubmitted(confirming);
          mark(
            confirming.who,
            confirming.mode === 'reverse' ? 'reversing' : 'closing',
            position.quantity,
          );
        }}
        onAnswered={() => answered(confirming.who)}
        onFailed={() => {
          const mine = confirming;
          setSubmitted((c) => (c === mine ? null : c));
          unmark(mine.who);
        }}
        onClose={() => {
          const mine = confirming;
          setConfirming((c) => (c === mine ? null : c));
        }}
      />
    ) : null;

  return { decorate, lineActions, dialogs };
}

function ChartPositionConfirm({
  position,
  exchange,
  simulated,
  tick,
  mode,
  direct,
  onSubmitted,
  onAnswered,
  onFailed,
  onClose,
}: {
  position: PerpPanelPosition;
  exchange: ExchangeId;
  simulated: boolean | undefined;
  tick: string | undefined;
  mode: 'closeAll' | 'reverse';
  direct: boolean;
  onSubmitted: () => void;
  onAnswered: () => void;
  onFailed: () => void;
  onClose: () => void;
}) {
  const { close, closeAll } = usePositionMarketClose(position, exchange);
  const reverse = useReversePerpPosition();
  const pending = close.isPending || reverse.isPending;
  const submit = (breakEvenPrice?: string) => {
    onSubmitted();
    if (mode === 'reverse') {
      reverse.mutateAsync(reverseRequestOf(position, exchange)).then(() => {
        onAnswered();
        onClose();
      }, onFailed);
    } else {
      closeAll(
        {
          onSuccess: () => {
            onAnswered();
            onClose();
          },
          onError: onFailed,
        },
        breakEvenPrice,
      );
    }
  };
  const fired = useRef(false);
  useEffect(() => {
    if (!direct || fired.current) return;
    fired.current = true;
    submit();
    onClose();
  });
  if (direct) return null;
  return (
    <PositionMarketConfirm
      position={position}
      exchange={exchange}
      simulated={simulated}
      tick={tick}
      mode={mode}
      pending={pending}
      onConfirm={() => submit()}
      onBreakEven={(price) => submit(price)}
      onClose={onClose}
    />
  );
}
