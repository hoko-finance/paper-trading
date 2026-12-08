import type { PortfolioPositionRow } from '@hoko/schemas';
import { sortByLiquidationRisk } from './position-sort';

type Row = Pick<
  PortfolioPositionRow,
  'key' | 'position' | 'risk' | 'perpTpsl' | 'platformTpsl' | 'planTpsl'
>;

export function hasStopLoss(row: Row): boolean | undefined {
  if (row.position.ref.marketType !== 'perp') return undefined;
  const isSl = (l: { leg: string }) => l.leg === 'stopLoss';
  if (row.platformTpsl?.some(isSl) || row.planTpsl?.some(isSl)) return true;
  if (row.perpTpsl === undefined) return undefined;
  return row.perpTpsl.some(isSl);
}

export interface StopLossCoverage {
  missing: Row[];
  unknown: number;
  perps: number;
}

export function stopLossCoverage(rows: readonly Row[]): StopLossCoverage {
  const out: StopLossCoverage = { missing: [], unknown: 0, perps: 0 };
  for (const r of rows) {
    if (r.position.ref.marketType !== 'perp') continue;
    out.perps += 1;
    const sl = hasStopLoss(r);
    if (sl === undefined) out.unknown += 1;
    else if (!sl) out.missing.push(r);
  }
  return out;
}

export function mostAtRisk<T extends Row>(rows: readonly T[]): T | undefined {
  const measured = rows.filter(
    (r) =>
      r.risk.liquidationDistancePct !== undefined ||
      r.risk.liquidationBufferUsedPct !== undefined,
  );
  return sortByLiquidationRisk([...measured])[0];
}

export function summaryKeyOf(
  accountId: string,
  p: Pick<PortfolioPositionRow['position'], 'ref' | 'side' | 'marginMode'>,
): string {
  return `${accountId}:${p.ref.symbol}:${p.side}${p.marginMode ? `:${p.marginMode}` : ''}`;
}
