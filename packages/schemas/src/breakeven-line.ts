import { formatDecimal, formatGridDecimal } from './decimal-format';
import { alignTriggerToGrid } from './perp-leg-math';
import {
  breakevenTriggerPrice,
  fixedTriggerLevel,
  legFavorableUp,
  type TriggerLineSpec,
  type TriggerLineState,
} from './trailing-line';

export function groupHeldFloor(
  rows: readonly { spec: unknown; state: unknown }[],
  favorableUp: boolean,
): number {
  let held = 0;
  for (const r of rows) {
    const spec = r.spec as TriggerLineSpec & { kind?: string };
    if (spec.kind !== 'sl' || spec.trailing) continue;
    if (legFavorableUp(spec) !== favorableUp) continue;
    const floor = Number(
      (r.state as TriggerLineState | null)?.breakevenFloor ?? 0,
    );
    held = withHeldFloor(held, floor, favorableUp);
  }
  return held;
}

export function withHeldFloor(
  prev: number,
  held: number,
  favorableUp: boolean,
): number {
  return (
    fixedTriggerLevel({ favorableUp, userPrice: prev, breakevenFloor: held }) ??
    0
  );
}

export const PERP_BREAKEVEN_FEE_BUFFER_PCT = 0.12;

export function perpBreakevenFeePct(args: {
  openRate?: number | undefined;
  closeRate?: number | undefined;
}): number {
  const side = PERP_BREAKEVEN_FEE_BUFFER_PCT / 2 / 100;
  const usable = (r: number | undefined) =>
    r !== undefined && Number.isFinite(r) && r >= 0 ? r : side;
  return (usable(args.openRate) + usable(args.closeRate)) * 100;
}

export function lotsOpenFeeRate(
  lots: readonly {
    entryFee: string;
    feeCurrency: string | null;
    openQty: string;
    entryPrice: string | null;
  }[],
  quoteCcy: string | readonly string[],
): number | undefined {
  if (!lots.length) return undefined;
  const ccys: readonly string[] =
    typeof quoteCcy === 'string' ? [quoteCcy] : quoteCcy;
  let fee = 0;
  let notional = 0;
  for (const l of lots) {
    if (l.feeCurrency === null || !ccys.includes(l.feeCurrency))
      return undefined;
    const f = Number(l.entryFee);
    const n = Number(l.openQty) * Number(l.entryPrice);
    if (!Number.isFinite(f) || !(n > 0)) return undefined;
    fee += f;
    notional += n;
  }
  const rate = fee / notional;
  return rate > 0 && Number.isFinite(rate) ? rate : undefined;
}

export function breakevenFloorOnGrid(
  raw: number,
  favorableUp: boolean,
  tick: number | undefined,
): string {
  return tick && tick > 0
    ? formatGridDecimal(alignTriggerToGrid(raw, favorableUp, tick), tick)
    : formatDecimal(raw, 12);
}

export function perpBreakevenLine(args: {
  anchor: number;
  current: number;
  feePct: number;
  favorableUp: boolean;
  tick: number | undefined;
}): string {
  return breakevenFloorOnGrid(
    breakevenTriggerPrice(
      args.anchor,
      args.current,
      args.feePct,
      args.favorableUp,
    ),
    args.favorableUp,
    args.tick,
  );
}

export function stopLineCrossed(args: {
  line: number;
  price: number;
  favorableUp: boolean;
}): boolean {
  return args.favorableUp ? args.price <= args.line : args.price >= args.line;
}

export function perpBreakevenHold(args: {
  current: number;
  next: number;
  price: number | undefined;
  favorableUp: boolean;
}): boolean {
  if (!(args.current > 0)) return false;
  if (args.next === args.current) return false;
  if (args.price === undefined || !Number.isFinite(args.price)) return true;
  return stopLineCrossed({
    line: args.next,
    price: args.price,
    favorableUp: args.favorableUp,
  });
}
