import type { PositionRiskView } from '@hoko/schemas';

export interface RiskSortable {
  risk: Pick<
    PositionRiskView,
    | 'unrealizedPnlUsd'
    | 'liquidationDistancePct'
    | 'liquidationBufferUsedPct'
    | 'liquidationBucketPct'
  >;
}

export function sortByPnlImpact<T extends RiskSortable>(rows: T[]): T[] {
  return [...rows].sort((a, b) => {
    const av = a.risk.unrealizedPnlUsd;
    const bv = b.risk.unrealizedPnlUsd;
    if (av === undefined && bv === undefined) return 0;
    if (av === undefined) return 1;
    if (bv === undefined) return -1;
    return Math.abs(Number(bv)) - Math.abs(Number(av));
  });
}

function riskSegment(row: RiskSortable): 0 | 1 | 2 | 3 {
  if (row.risk.liquidationBufferUsedPct !== undefined) return 1;
  if (row.risk.liquidationBucketPct !== undefined) return 0;
  if (row.risk.liquidationDistancePct !== undefined) return 2;
  return 3;
}

export function sortByLiquidationRisk<T extends RiskSortable>(rows: T[]): T[] {
  return [...rows].sort((a, b) => {
    const seg = riskSegment(a);
    const other = riskSegment(b);
    if (seg !== other) return seg - other;
    if (seg === 1) {
      return (
        (b.risk.liquidationBufferUsedPct as number) -
        (a.risk.liquidationBufferUsedPct as number)
      );
    }
    if (seg === 0 || seg === 2) {
      return (
        (a.risk.liquidationDistancePct as number) -
        (b.risk.liquidationDistancePct as number)
      );
    }
    return 0;
  });
}

export type PositionSort = 'pnl' | 'risk';

export function sortPositions<T extends RiskSortable>(
  rows: T[],
  by: PositionSort,
): T[] {
  return by === 'risk' ? sortByLiquidationRisk(rows) : sortByPnlImpact(rows);
}
