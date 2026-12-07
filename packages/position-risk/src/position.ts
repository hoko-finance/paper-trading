import type { Position } from '@hoko/schemas';
import {
  liquidationBucket,
  liquidationBufferUsedPct,
  liquidationDistance,
} from './liquidation';
import { isUsdQuoted } from './quote';

export interface PositionRisk {
  notionalUsd?: number;
  marginUsedUsd?: number;
  effectiveLeverage?: number;
  liquidationDistancePct?: number;
  liquidationBucketPct?: number;
  liquidationBufferUsedPct?: number;
  unrealizedPnlUsd?: number;
  usdMeasurable: boolean;
}

function num(v: string | number | undefined | null): number | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function positive(v: number | undefined): number | undefined {
  return v !== undefined && v > 0 ? v : undefined;
}

export function positionRisk(p: Position): PositionRisk {
  const usdQuoted = isUsdQuoted(p.ref);
  const mark = num(p.markPrice);
  const qty = num(p.quantity);

  const notionalUsd =
    positive(num(p.notionalUsd)) ??
    (usdQuoted && mark !== undefined && qty !== undefined
      ? positive(Math.abs(mark * qty))
      : undefined);

  const marginUsedUsd = usdQuoted ? positive(num(p.marginUsed)) : undefined;

  const effectiveLeverage =
    notionalUsd !== undefined && marginUsedUsd !== undefined
      ? notionalUsd / marginUsedUsd
      : undefined;

  const liqInput = {
    side: p.side,
    markPrice: p.markPrice,
    liquidationPrice: p.liquidationPrice,
    entryPrice: p.entryPrice,
  };
  const distance = liquidationDistance(liqInput);
  const bucket = liquidationBucket(liqInput);
  const bufferUsed = liquidationBufferUsedPct(liqInput);

  const unrealizedPnlUsd = num(p.unrealizedPnlUsd);

  return {
    ...(notionalUsd !== undefined ? { notionalUsd } : {}),
    ...(marginUsedUsd !== undefined ? { marginUsedUsd } : {}),
    ...(effectiveLeverage !== undefined ? { effectiveLeverage } : {}),
    ...(distance !== undefined ? { liquidationDistancePct: distance } : {}),
    ...(bucket !== undefined ? { liquidationBucketPct: bucket } : {}),
    ...(bufferUsed !== undefined
      ? { liquidationBufferUsedPct: bufferUsed }
      : {}),
    ...(unrealizedPnlUsd !== undefined ? { unrealizedPnlUsd } : {}),
    usdMeasurable: unrealizedPnlUsd !== undefined,
  };
}
