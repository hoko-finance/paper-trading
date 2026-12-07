import { isPremiumAxisSource } from './option-source';

export interface FavorableLeg {
  kind?: string | undefined;
  positionSide?: 'long' | 'short' | undefined;
  trigger?: { direction?: 'risesTo' | 'fallsTo' | undefined } | undefined;
  trailing?: object | undefined;
}

export function legFavorableUp(leg: FavorableLeg): boolean {
  if (leg.positionSide) return leg.positionSide !== 'short';
  const direction = leg.trigger?.direction;
  if (direction === undefined) return true;
  const restsAdverse = leg.kind === 'sl' && leg.trailing === undefined;
  return (direction === 'risesTo') !== restsAdverse;
}

export function optionAxisFavorableUp(
  source: string | undefined,
  optionType: 'call' | 'put' | undefined,
): boolean {
  return isPremiumAxisSource(source) || optionType === 'call';
}

export function trailingTriggerLevel(args: {
  favorableUp: boolean;
  extreme: number;
  callbackPct?: number;
  callbackAbs?: number;
  breakevenFloor?: number;
}): number {
  const retrace =
    args.callbackAbs !== undefined && args.callbackAbs > 0
      ? args.favorableUp
        ? args.extreme - args.callbackAbs
        : args.extreme + args.callbackAbs
      : args.favorableUp
        ? args.extreme * (1 - (args.callbackPct ?? 0) / 100)
        : args.extreme * (1 + (args.callbackPct ?? 0) / 100);
  const floor = args.breakevenFloor;
  if (floor === undefined || !(floor > 0)) return retrace;
  return args.favorableUp ? Math.max(retrace, floor) : Math.min(retrace, floor);
}

export function trailingEffectiveFloor(args: {
  favorableUp: boolean;
  hardStop?: number;
  breakevenFloor?: number;
}): number | undefined {
  const lines = [args.hardStop, args.breakevenFloor].filter(
    (n): n is number => n !== undefined && Number.isFinite(n) && n > 0,
  );
  if (lines.length === 0) return undefined;
  return args.favorableUp ? Math.max(...lines) : Math.min(...lines);
}

export function trailingHit(
  favorableUp: boolean,
  price: number,
  level: number,
): boolean {
  return favorableUp ? price <= level : price >= level;
}

export function breakevenTriggerPrice(
  anchorPremium: number,
  currentTrigger: number,
  feeBufferPct: number,
  favorableUp = true,
): number {
  if (!favorableUp) {
    const withFee = anchorPremium * (1 - feeBufferPct / 100);
    return currentTrigger > 0 ? Math.min(withFee, currentTrigger) : withFee;
  }
  const withFee = anchorPremium * (1 + feeBufferPct / 100);
  return Math.max(withFee, currentTrigger);
}

export interface TriggerLineSpec extends FavorableLeg {
  trigger?:
    | {
        direction?: 'risesTo' | 'fallsTo' | undefined;
        price?: string | undefined;
      }
    | undefined;
  trailing?: { activationPrice?: string | undefined } | undefined;
}

export interface TriggerLineState {
  breakevenFloor?: string | undefined;
}

const positive = (v: string | undefined): v is string =>
  v !== undefined && Number(v) > 0;

export function legActivationPrice(spec: TriggerLineSpec): string | undefined {
  return spec.trailing?.activationPrice;
}

export function legBreakevenFloor(
  state: TriggerLineState | null | undefined,
): string | undefined {
  return state?.breakevenFloor;
}

export function fixedTriggerLevel(args: {
  favorableUp: boolean;
  userPrice: number | undefined;
  breakevenFloor: number | undefined;
}): number | undefined {
  const lines = [args.userPrice, args.breakevenFloor].filter(
    (n): n is number => n !== undefined && Number.isFinite(n) && n > 0,
  );
  if (lines.length === 0) return undefined;
  return args.favorableUp ? Math.max(...lines) : Math.min(...lines);
}

export function breakevenFloorHolds(args: {
  favorableUp: boolean;
  target: number | undefined;
  floor: number | undefined;
}): boolean {
  const { target, floor } = args;
  if (target === undefined || !Number.isFinite(target) || !(target > 0)) {
    return false;
  }
  if (floor === undefined || !Number.isFinite(floor) || !(floor > 0)) {
    return false;
  }
  if (target === floor) return false;
  return (
    fixedTriggerLevel({
      favorableUp: args.favorableUp,
      userPrice: target,
      breakevenFloor: floor,
    }) === floor
  );
}

export function legEffectiveTriggerPrice(
  spec: TriggerLineSpec,
  state: TriggerLineState | null | undefined,
): string | undefined {
  if (spec.trailing) return undefined;
  const user = spec.trigger?.price;
  const floor = state?.breakevenFloor;
  if (floor !== undefined) {
    if (!positive(floor)) return user;
    if (!positive(user)) return floor;
    const level = fixedTriggerLevel({
      favorableUp: legFavorableUp(spec),
      userPrice: Number(user),
      breakevenFloor: Number(floor),
    });
    return level === Number(user) ? user : floor;
  }
  return user;
}
