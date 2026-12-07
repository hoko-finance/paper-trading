import { t } from '@/i18n';
import { truncFixed } from '@/lib/truncate';

export function riskReward(args: {
  long: boolean;
  entry: number;
  tp: readonly number[];
  sl: readonly number[];
}): number | undefined {
  const { long, entry } = args;
  if (!(entry > 0)) return undefined;
  const dir = long ? 1 : -1;
  const rewards = args.tp.filter(Number.isFinite).map((x) => (x - entry) * dir);
  const risk = riskOf(long, entry, args.sl);
  if (rewards.length === 0 || risk === undefined) return undefined;
  const reward = Math.min(...rewards);
  if (!(reward > 0)) return undefined;
  return reward / risk;
}

export function weightedRiskReward(args: {
  long: boolean;
  entry: number;
  tp: readonly { price: number; qty: number | undefined }[];
  sl: readonly number[];
}): number | undefined {
  const { long, entry } = args;
  if (!(entry > 0)) return undefined;
  const risk = riskOf(long, entry, args.sl);
  if (risk === undefined || args.tp.length === 0) return undefined;
  const dir = long ? 1 : -1;
  let weighted = 0;
  let total = 0;
  for (const { price, qty } of args.tp) {
    const reward = (price - entry) * dir;
    if (qty === undefined || !(qty > 0) || !(reward > 0)) return undefined;
    weighted += (reward / risk) * qty;
    total += qty;
  }
  return total > 0 ? weighted / total : undefined;
}

export function riskRewardText(rr: number): string {
  return t('perp-chart-risk-reward', { v: truncFixed(rr, 2) });
}

function riskOf(
  long: boolean,
  entry: number,
  sl: readonly number[],
): number | undefined {
  const dir = long ? 1 : -1;
  const risks = sl.filter(Number.isFinite).map((x) => (entry - x) * dir);
  if (risks.length === 0) return undefined;
  const risk = Math.max(...risks);
  return risk > 0 ? risk : undefined;
}
