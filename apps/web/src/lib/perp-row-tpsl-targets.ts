import type {
  ConditionalOrderView,
  PerpPanelPosition,
  PerpPlanOrder,
  PositionTpslLeg,
} from '@hoko/schemas';
import type { PerpLegAmendTarget } from './perp-leg-drafts';

export interface RowAmend {
  position: PerpPanelPosition;
  targets: PerpLegAmendTarget[];
}

export function exchangeRowAmend(
  position: PerpPanelPosition,
  legs: readonly PositionTpslLeg[],
): RowAmend {
  return {
    position,
    targets: legs.map((leg) => ({ carrier: 'exchange', leg })),
  };
}

export function planRowAmend(
  positions: readonly PerpPanelPosition[],
  legs: readonly PerpPlanOrder[],
): RowAmend | undefined {
  const head = legs[0];
  if (!head) return undefined;
  const position = positions.find(
    (p) =>
      p.ref.exchange === head.exchange &&
      p.planTpsl?.some((l) => l.planOrderId === head.planOrderId),
  );
  if (!position) return undefined;
  const targets: PerpLegAmendTarget[] = [];
  for (const order of legs) {
    const mine = position.planTpsl?.find(
      (l) => l.planOrderId === order.planOrderId,
    );
    if (!mine) return undefined;
    targets.push({ carrier: 'plan', order, leg: mine.leg });
  }
  return { position, targets };
}

export function platformRowAmend(
  positions: readonly PerpPanelPosition[],
  legs: readonly ConditionalOrderView[],
): RowAmend | undefined {
  const head = legs[0];
  if (!head) return undefined;
  const position = positions.find(
    (p) =>
      p.ref.exchange === head.exchange &&
      p.platformTpsl?.some((l) => l.conditionalId === head.id),
  );
  if (!position) return undefined;
  const targets: PerpLegAmendTarget[] = [];
  for (const item of legs) {
    const mine = position.platformTpsl?.find(
      (l) => l.conditionalId === item.id,
    );
    if (!mine) return undefined;
    targets.push({ carrier: 'platform', item, leg: mine.leg });
  }
  return { position, targets };
}

export function platformLegsPositionQty(
  positions: readonly PerpPanelPosition[],
  legs: readonly ConditionalOrderView[],
): number {
  const ids = new Set(legs.map((l) => l.id));
  const position = positions.find((p) =>
    p.platformTpsl?.some((l) => ids.has(l.conditionalId)),
  );
  const qty = Number(position?.quantity);
  return Number.isFinite(qty) && qty > 0 ? qty : 0;
}
