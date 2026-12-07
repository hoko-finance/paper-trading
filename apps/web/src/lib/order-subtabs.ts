import type { ConditionalOrderView, PerpPlanOrder } from '@hoko/schemas';
import { isBreakevenBackstop } from '@hoko/schemas';

export type OrderSubTab = 'plain' | 'plan' | 'tpsl' | 'trail';

export function planOrderSubTab<O extends Pick<PerpPlanOrder, 'reduceOnly'>>(
  o: O,
): 'plan' | 'tpsl' {
  return o.reduceOnly === true ? 'tpsl' : 'plan';
}

export type TradeDirection =
  | 'openLong'
  | 'openShort'
  | 'closeLong'
  | 'closeShort'
  | 'buy'
  | 'sell';

export function tradeDirection(
  side: 'buy' | 'sell' | undefined,
  reduceOnly: boolean | undefined,
): TradeDirection | undefined {
  if (side === undefined) return undefined;
  if (reduceOnly === undefined) return side;
  if (reduceOnly) return side === 'buy' ? 'closeShort' : 'closeLong';
  return side === 'buy' ? 'openLong' : 'openShort';
}

export function closeDirectionOf(
  positionSide: 'long' | 'short' | undefined,
): TradeDirection | undefined {
  if (positionSide === undefined) return undefined;
  return positionSide === 'long' ? 'closeLong' : 'closeShort';
}

export function platformOrderSubTab(
  o: ConditionalOrderView,
): 'plan' | 'tpsl' | 'trail' {
  if (o.trailing) return 'trail';
  if (o.kind === 'tp' || o.kind === 'sl') return 'tpsl';
  return 'plan';
}

export function legTriggerUp(
  leg: 'takeProfit' | 'stopLoss',
  positionSide: 'long' | 'short' | undefined,
): boolean | undefined {
  if (positionSide === undefined) return undefined;
  return (leg === 'takeProfit') === (positionSide === 'long');
}

export function groupPositionTpslByOrder<
  T extends { orderId: string; leg: 'takeProfit' | 'stopLoss' },
>(legs: readonly T[]): { orderId: string; legs: T[] }[] {
  const byOrder = new Map<string, T[]>();
  for (const leg of legs) {
    const list = byOrder.get(leg.orderId);
    if (list) list.push(leg);
    else byOrder.set(leg.orderId, [leg]);
  }
  return [...byOrder].map(([orderId, group]) => ({
    orderId,
    legs: [...group].sort((a, b) =>
      a.leg === b.leg ? 0 : a.leg === 'takeProfit' ? -1 : 1,
    ),
  }));
}

export function groupPlatformCondByOrder(
  items: readonly ConditionalOrderView[],
): { key: string; legs: ConditionalOrderView[] }[] {
  const byGroup = new Map<string, ConditionalOrderView[]>();
  for (const item of items) {
    const key = item.groupId ?? item.id;
    const list = byGroup.get(key);
    if (list) list.push(item);
    else byGroup.set(key, [item]);
  }
  return [...byGroup].map(([key, legs]) => ({
    key,
    legs: [...legs].sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'tp' ? -1 : 1;
      const ab = isBreakevenBackstop(a);
      if (ab !== isBreakevenBackstop(b)) return ab ? 1 : -1;
      const pa = Number(a.trigger?.price);
      const pb = Number(b.trigger?.price);
      if (!Number.isFinite(pa) || !Number.isFinite(pb) || pa === pb) return 0;
      return a.positionSide === 'short' ? pb - pa : pa - pb;
    }),
  }));
}

export function planLegOf(
  o: Pick<PerpPlanOrder, 'side' | 'reduceOnly' | 'triggerDirection'>,
): 'takeProfit' | 'stopLoss' | undefined {
  if (o.reduceOnly !== true || !o.side || !o.triggerDirection) return undefined;
  const up = o.triggerDirection === 'risesTo';
  return up === (o.side === 'sell') ? 'takeProfit' : 'stopLoss';
}

export function groupPlanTpslByOco<E extends string, O extends PerpPlanOrder>(
  rows: readonly { exchange: E; item: O }[],
): { key: string; exchange: E; legs: O[] }[] {
  const byGroup = new Map<string, { exchange: E; legs: O[] }>();
  for (const { exchange, item } of rows) {
    const key = item.ocoGroupId
      ? `${exchange}:oco:${item.ocoGroupId}`
      : `${exchange}:${item.planOrderId}`;
    const g = byGroup.get(key);
    if (g) g.legs.push(item);
    else byGroup.set(key, { exchange, legs: [item] });
  }
  const rank = (o: O) => {
    const leg = planLegOf(o);
    return leg === 'takeProfit' ? 0 : leg === 'stopLoss' ? 1 : 2;
  };
  return [...byGroup].map(([key, { exchange, legs }]) => ({
    key,
    exchange,
    legs: [...legs].sort((a, b) => rank(a) - rank(b)),
  }));
}
