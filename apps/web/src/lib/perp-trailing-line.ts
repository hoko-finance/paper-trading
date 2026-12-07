import {
  type ConditionalOrderView,
  legFavorableUp,
  trailingEffectiveFloor,
  trailingTriggerLevel,
} from '@hoko/schemas';

export type TrailingView = Pick<
  ConditionalOrderView,
  'trailing' | 'trailingExtreme' | 'effectiveTriggerPrice' | 'trigger'
> &
  Partial<Pick<ConditionalOrderView, 'kind' | 'positionSide'>>;

export interface TrailingFloor {
  px: number;
  kind: 'breakeven' | 'hardStop';
}

export function trailingFloorOf(o: TrailingView): TrailingFloor | undefined {
  if (!o.trailing) return undefined;
  const breakeven = o.effectiveTriggerPrice
    ? Number(o.effectiveTriggerPrice)
    : undefined;
  const px = trailingEffectiveFloor({
    favorableUp: legFavorableUp(o),
    ...(o.trailing.hardStopPrice
      ? { hardStop: Number(o.trailing.hardStopPrice) }
      : {}),
    ...(breakeven !== undefined ? { breakevenFloor: breakeven } : {}),
  });
  if (px === undefined) return undefined;
  return { px, kind: px === breakeven ? 'breakeven' : 'hardStop' };
}

export function trailingLineOf(
  o: TrailingView,
  floor: TrailingFloor | undefined = trailingFloorOf(o),
): { price: string; floorWins: boolean } | undefined {
  if (!o.trailing || !o.trailingExtreme) return undefined;
  const pct = o.trailing.callbackPct;
  const line = {
    favorableUp: legFavorableUp(o),
    extreme: Number(o.trailingExtreme),
    ...(pct !== undefined
      ? { callbackPct: Number(pct) }
      : { callbackAbs: Number(o.trailing.callbackAbs ?? 0) }),
  };
  const level = trailingTriggerLevel(line);
  const f = floor?.px;
  const protective =
    f !== undefined
      ? trailingTriggerLevel({ ...line, breakevenFloor: f })
      : level;
  return {
    price: String(protective),
    floorWins: f !== undefined && protective !== level,
  };
}
