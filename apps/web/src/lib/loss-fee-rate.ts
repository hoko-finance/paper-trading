import type { ExchangeId } from '@hoko/schemas';
import { takerFeeRateOf } from './chart-overlays';
import { usePerpTakerFeeRate } from './perp-orders';
import { useDraftRisk } from './trade-prefs';

export function useLossFeeRate(
  exchange: ExchangeId | undefined,
  symbol: string,
): number | undefined {
  const { includeFees } = useDraftRisk();
  const real = usePerpTakerFeeRate(exchange, symbol);
  if (!includeFees || exchange === undefined) return undefined;
  return takerFeeRateOf(exchange, real).feeRate;
}
