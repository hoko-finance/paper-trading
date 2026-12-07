import {
  etfSessionSpecOfBase,
  sessionSpecOfBase,
  type TradFiSession,
} from '@hoko/market-hours';
import type { AssetClass } from '@hoko/schemas';
import { isTradFiUnderlying } from './perp-qty-unit';

export function tradFiSessionOf(params: {
  assetClass: AssetClass | undefined;
  base: string;
}): TradFiSession | null {
  if (!isTradFiUnderlying(params)) return etfSessionSpecOfBase(params.base);
  return sessionSpecOfBase(params.base);
}
