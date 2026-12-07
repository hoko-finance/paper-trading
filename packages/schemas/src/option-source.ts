export type OptionTriggerPriceSource =
  | 'premium'
  | 'premium_last'
  | 'underlying'
  | 'spot'
  | 'perp'
  | 'perp_mark';

export type PremiumAxisSource = 'premium' | 'premium_last';

export function isPremiumAxisSource<T extends string | undefined>(
  source: T,
): source is Extract<T, PremiumAxisSource> {
  return source === 'premium' || source === 'premium_last';
}
