export type LeverageBasis = 'live' | 'snapshot' | 'none';

interface EquityAccount {
  simulated: boolean;
  equityUsd?: string;
  equityError?: string;
}

export function liveEquityUsd(
  portfolio: { accounts: EquityAccount[] } | undefined,
): number | undefined {
  if (!portfolio) return undefined;
  const real = portfolio.accounts.filter((a) => !a.simulated);
  if (real.length === 0) return undefined;
  if (
    real.some((a) => a.equityError !== undefined || a.equityUsd === undefined)
  )
    return undefined;
  const sum = real.reduce((acc, a) => acc + Number(a.equityUsd), 0);
  return Number.isFinite(sum) && sum > 0 ? sum : undefined;
}

export function grossLeverage(
  totals: { notionalUsd: string; grossLeverage?: number } | undefined,
  portfolio: { accounts: EquityAccount[] } | undefined,
): { value?: number; basis: LeverageBasis } {
  if (!totals) return { basis: 'none' };
  const live = liveEquityUsd(portfolio);
  const notional =
    totals.notionalUsd === '' ? Number.NaN : Number(totals.notionalUsd);
  if (live !== undefined && Number.isFinite(notional)) {
    return { value: notional / live, basis: 'live' };
  }
  return totals.grossLeverage !== undefined
    ? { value: totals.grossLeverage, basis: 'snapshot' }
    : { basis: 'none' };
}
