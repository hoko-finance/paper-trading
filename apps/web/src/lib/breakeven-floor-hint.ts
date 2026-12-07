import {
  breakevenFloorHolds,
  type ConditionalOrderView,
  legFavorableUp,
} from '@hoko/schemas';
import { t } from '../i18n';

export interface BreakevenFloor {
  price: string;
  favorableUp: boolean;
}

export function breakevenFloorOf(
  v: Pick<
    ConditionalOrderView,
    'kind' | 'positionSide' | 'trigger' | 'trailing' | 'breakevenFloorPrice'
  >,
): BreakevenFloor | undefined {
  if (v.kind !== 'sl' || v.trailing) return undefined;
  const price = v.breakevenFloorPrice;
  if (price === undefined || !(Number(price) > 0)) return undefined;
  return { price, favorableUp: legFavorableUp(v) };
}

export function floorHeldAt(
  floor: BreakevenFloor | undefined,
  target: string | number | undefined,
): string | undefined {
  if (!floor || target === undefined || target === '') return undefined;
  return breakevenFloorHolds({
    favorableUp: floor.favorableUp,
    target: Number(target),
    floor: Number(floor.price),
  })
    ? floor.price
    : undefined;
}

export function breakevenFloorHint(
  floor: BreakevenFloor | undefined,
  target: string | number | undefined,
  fmt: (price: string) => string,
): string | undefined {
  const held = floorHeldAt(floor, target);
  if (held === undefined || !floor) return undefined;
  return t(
    floor.favorableUp
      ? 'tpsl-breakeven-floor-holds-below'
      : 'tpsl-breakeven-floor-holds-above',
    { floor: fmt(held) },
  );
}

export function userPriceUnderFloor(
  v: Pick<
    ConditionalOrderView,
    'trigger' | 'breakevenFloorPrice' | 'userTriggerPrice'
  >,
): string | undefined {
  const floor = v.breakevenFloorPrice;
  const user = v.userTriggerPrice;
  if (!floor || !user || user === floor) return undefined;
  return v.trigger?.price === floor ? user : undefined;
}

export function breakevenFloorExplain(
  floor: string,
  user?: string | undefined,
): string {
  return user
    ? t('tpsl-breakeven-floor-explain-v0-v1', { v0: floor, v1: user })
    : t('tpsl-breakeven-floor-explain-v0', { v0: floor });
}

export function fixedLegFloorSuffix(
  v: Pick<
    ConditionalOrderView,
    | 'trigger'
    | 'trailing'
    | 'effectiveTriggerPrice'
    | 'breakevenFloorPrice'
    | 'userTriggerPrice'
  >,
): string {
  if (v.trailing) return '';
  return userPriceUnderFloor(v) || v.effectiveTriggerPrice
    ? t('tpsl-break-even-floor-tag')
    : '';
}

export function fixedLegFloorTip(
  v: Pick<
    ConditionalOrderView,
    | 'trigger'
    | 'trailing'
    | 'effectiveTriggerPrice'
    | 'breakevenFloorPrice'
    | 'userTriggerPrice'
  >,
  fmt: (price: string) => string,
): string | undefined {
  if (v.trailing) return undefined;
  const user = userPriceUnderFloor(v);
  if (user && v.breakevenFloorPrice) {
    return breakevenFloorExplain(fmt(v.breakevenFloorPrice), fmt(user));
  }
  return v.effectiveTriggerPrice
    ? breakevenFloorExplain(fmt(v.effectiveTriggerPrice))
    : undefined;
}
