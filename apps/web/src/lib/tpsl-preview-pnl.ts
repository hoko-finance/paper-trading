import { type ConditionalSpec, isPremiumAxisSource } from '@hoko/schemas';

export type TpslLegSpec = Extract<ConditionalSpec, { kind: 'tp' | 'sl' }> & {
  trigger: NonNullable<Extract<ConditionalSpec, { kind: 'tp' }>['trigger']>;
};

function ratioOf(spec: TpslLegSpec): number | undefined {
  const r = Number(spec.ratioPct ?? '100') / 100;
  return Number.isFinite(r) && r > 0 ? r : undefined;
}

export function perpLegPnl(
  spec: TpslLegSpec,
  perp: {
    side: 'buy' | 'sell';
    anchorPrice?: number | undefined;
    quantity?: number | undefined;
  },
): number | undefined {
  if (spec.trailing) return undefined;
  const { side, anchorPrice, quantity } = perp;
  if (!anchorPrice || anchorPrice <= 0 || !quantity || quantity <= 0) {
    return undefined;
  }
  const exit = Number(spec.trigger.price);
  const ratio = ratioOf(spec);
  if (!Number.isFinite(exit) || ratio === undefined) return undefined;
  const value =
    (exit - anchorPrice) * quantity * ratio * (side === 'buy' ? 1 : -1);
  return Number.isFinite(value) ? value : undefined;
}

export function optionLegPnl(
  spec: TpslLegSpec,
  opt: {
    anchorPremium?: number | undefined;
    premiumSize?: number | undefined;
  },
): number | undefined {
  if (spec.trailing) return undefined;
  if (!isPremiumAxisSource(spec.trigger.source)) return undefined;
  const { anchorPremium, premiumSize } = opt;
  if (
    !anchorPremium ||
    anchorPremium <= 0 ||
    !premiumSize ||
    premiumSize <= 0
  ) {
    return undefined;
  }
  const exit = Number(spec.trigger.price);
  const ratio = ratioOf(spec);
  if (!Number.isFinite(exit) || ratio === undefined) return undefined;
  const value = (exit - anchorPremium) * premiumSize * ratio;
  return Number.isFinite(value) ? value : undefined;
}
