import type { Position } from '@hoko/schemas';
import { type PositionRisk, positionRisk } from './position';
import { underlyingAsset } from './quote';

export interface PortfolioPositionInput {
  position: Position;
  simulated: boolean;
}

export interface AssetConcentration {
  asset: string;
  notionalUsd: number;
  sharePct: number;
  positions: number;
}

export interface PortfolioRisk {
  unrealizedPnlUsd: number;
  countedPositions: number;
  uncountedPositions: number;
  simulatedPositions: number;

  notionalUsd: number;
  notionalUncounted: number;
  marginUsedUsd: number;
  grossLeverage?: number;

  concentration: AssetConcentration[];
  topAssetSharePct?: number;

  rows: PositionRisk[];
}

export function portfolioRisk(
  inputs: PortfolioPositionInput[],
  opts: { equityUsd?: number } = {},
): PortfolioRisk {
  const rows = inputs.map((i) => positionRisk(i.position));

  let unrealizedPnlUsd = 0;
  let countedPositions = 0;
  let uncountedPositions = 0;
  let simulatedPositions = 0;
  let notionalUsd = 0;
  let notionalUncounted = 0;
  let marginUsedUsd = 0;
  const byAsset = new Map<string, { notionalUsd: number; positions: number }>();

  for (const [i, input] of inputs.entries()) {
    if (input.simulated) {
      simulatedPositions += 1;
      continue;
    }
    const risk = rows[i] as PositionRisk;

    if (risk.unrealizedPnlUsd !== undefined) {
      unrealizedPnlUsd += risk.unrealizedPnlUsd;
      countedPositions += 1;
    } else {
      uncountedPositions += 1;
    }

    if (risk.notionalUsd !== undefined) {
      notionalUsd += risk.notionalUsd;
      const asset = underlyingAsset(input.position.ref);
      const slot = byAsset.get(asset) ?? { notionalUsd: 0, positions: 0 };
      slot.notionalUsd += risk.notionalUsd;
      slot.positions += 1;
      byAsset.set(asset, slot);
    } else {
      notionalUncounted += 1;
    }

    if (risk.marginUsedUsd !== undefined) marginUsedUsd += risk.marginUsedUsd;
  }

  const concentration: AssetConcentration[] = [...byAsset.entries()]
    .map(([asset, v]) => ({
      asset,
      notionalUsd: v.notionalUsd,
      sharePct: notionalUsd > 0 ? (v.notionalUsd / notionalUsd) * 100 : 0,
      positions: v.positions,
    }))
    .sort((a, b) => b.notionalUsd - a.notionalUsd);

  const equity = opts.equityUsd;
  const grossLeverage =
    equity !== undefined && Number.isFinite(equity) && equity > 0
      ? notionalUsd / equity
      : undefined;

  return {
    unrealizedPnlUsd,
    countedPositions,
    uncountedPositions,
    simulatedPositions,
    notionalUsd,
    notionalUncounted,
    marginUsedUsd,
    ...(grossLeverage !== undefined ? { grossLeverage } : {}),
    concentration,
    ...(concentration.length && notionalUsd > 0
      ? { topAssetSharePct: (concentration[0] as AssetConcentration).sharePct }
      : {}),
    rows,
  };
}
