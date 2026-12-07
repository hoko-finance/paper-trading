import { optionTickStepIndex } from '@hoko/schemas';

export function fallbackPriceStep(unit: string): number {
  return unit === 'USD' ? 0.1 : 0.0001;
}

export interface OptionTickStep {
  abovePrice: string;
  tickSize: string;
}

type TickMeta =
  | { tickSize?: string; tickSizeSteps?: readonly OptionTickStep[] }
  | undefined;

function stepFor(
  meta: TickMeta,
  price: number,
  fallback: number,
  inclusive: boolean,
): number {
  const base = Number(meta?.tickSize);
  const tick = base > 0 ? base : fallback;
  const steps = meta?.tickSizeSteps;
  const i = optionTickStepIndex(steps, price, tick, { inclusive });
  if (i < 0) return tick;
  return Number(steps?.[i]?.tickSize ?? tick);
}

export function optionPriceStep(
  meta: TickMeta,
  price: number,
  fallback: number,
): number {
  return stepFor(meta, price, fallback, true);
}

export function optionPriceStepBelow(
  meta: TickMeta,
  price: number,
  fallback: number,
): number {
  return stepFor(meta, price, fallback, false);
}
