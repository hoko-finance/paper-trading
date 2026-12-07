import type { PerpMarginMode } from '@hoko/schemas';
import type { PositionSide } from './matching';
import { roundMoney } from './rules';

export function fundingAmount(params: {
  side: PositionSide;
  qty: number;
  markPrice: number;
  rate: number;
}): number {
  const { side, qty, markPrice, rate } = params;
  if (!(qty > 0) || !(markPrice > 0) || !Number.isFinite(rate)) return 0;
  const paidByLong = qty * markPrice * rate;
  return roundMoney(side === 'long' ? -paidByLong : paidByLong);
}

export function fundingIdempotencyKey(
  positionId: string,
  fundingTs: number,
): string {
  return `funding:${positionId}:${fundingTs}`;
}

export function fundingEligible(params: {
  openedAt: number;
  closedAt?: number | null;
  fundingTs: number;
}): boolean {
  const { openedAt, closedAt, fundingTs } = params;
  if (openedAt > fundingTs) return false;
  return closedAt === undefined || closedAt === null || closedAt > fundingTs;
}

export function fundingTarget(
  marginMode: PerpMarginMode,
): 'wallet' | 'isolatedMargin' {
  return marginMode === 'isolated' ? 'isolatedMargin' : 'wallet';
}
