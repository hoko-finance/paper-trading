import type { FundingRate } from '@hoko/schemas';

export const FUNDING_NEGATIVE_EPS = -0.000001;

export function isFundingTurnedNegative(
  f: Pick<FundingRate, 'rate' | 'lastSettledRate'>,
): boolean {
  if (!f.lastSettledRate || !f.rate) return false;
  const next = Number(f.rate);
  const last = Number(f.lastSettledRate);
  if (!Number.isFinite(next) || !Number.isFinite(last)) return false;
  return last >= 0 && next <= FUNDING_NEGATIVE_EPS;
}
