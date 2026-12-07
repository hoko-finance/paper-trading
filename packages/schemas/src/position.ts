import { z } from 'zod';
import { position } from './account';
import { decimal, historyRangeQuery } from './common';
import { exchangeId, marketType } from './exchange';
import { positionTpslLeg } from './perp';
import { tradeNoteView } from './trade-note';

export const positionRiskView = z.object({
  notionalUsd: decimal.optional(),
  marginUsedUsd: decimal.optional(),
  effectiveLeverage: z.number().optional(),
  liquidationDistancePct: z.number().optional(),
  liquidationBucketPct: z.number().optional(),
  liquidationBufferUsedPct: z.number().optional(),
  unrealizedPnlUsd: decimal.optional(),
  usdMeasurable: z.boolean(),
});
export type PositionRiskView = z.infer<typeof positionRiskView>;

export const positionLedgerView = z.object({
  knownQty: decimal,
  foreignQty: decimal,
  lots: z.array(
    z.object({
      id: z.uuid(),
      source: z.enum(['hoko', 'external', 'genesis']),
      remainingQty: decimal,
      entryPrice: decimal.optional(),
      openedAt: z.number(),
      localOrderId: z.uuid().optional(),
      templateId: z.uuid().optional(),
    }),
  ),
});
export type PositionLedgerView = z.infer<typeof positionLedgerView>;

export const portfolioPositionRow = z.object({
  key: z.string(),
  accountId: z.string(),
  exchange: exchangeId,
  simulated: z.boolean(),
  syncedAt: z.number().optional(),
  position,
  risk: positionRiskView,
  ledger: positionLedgerView.optional(),
  perpTpsl: z.array(positionTpslLeg).optional(),
  platformTpsl: z
    .array(
      z.object({
        leg: z.enum(['takeProfit', 'stopLoss']),
        triggerPrice: decimal,
        trailing: z.boolean().optional(),
        conditionalId: z.uuid(),
      }),
    )
    .optional(),
  planTpsl: z
    .array(
      z.object({
        leg: z.enum(['takeProfit', 'stopLoss']),
        triggerPrice: decimal,
        planOrderId: z.string(),
      }),
    )
    .optional(),
});
export type PortfolioPositionRow = z.infer<typeof portfolioPositionRow>;

export const assetConcentration = z.object({
  asset: z.string(),
  notionalUsd: decimal,
  sharePct: z.number(),
  positions: z.number().int(),
});

export const portfolioRiskView = z.object({
  unrealizedPnlUsd: decimal,
  countedPositions: z.number().int(),
  uncountedPositions: z.number().int(),
  simulatedPositions: z.number().int(),
  notionalUsd: decimal,
  notionalUncounted: z.number().int(),
  marginUsedUsd: decimal,
  grossLeverage: z.number().optional(),
  concentration: z.array(assetConcentration),
  topAssetSharePct: z.number().optional(),
});
export type PortfolioRiskView = z.infer<typeof portfolioRiskView>;

export const positionsSummaryResult = z.object({
  positions: z.array(portfolioPositionRow),
  totals: portfolioRiskView,
  equityUsd: decimal.optional(),
  accounts: z.array(
    z.object({
      accountId: z.string(),
      exchange: exchangeId,
      simulated: z.boolean(),
      syncedAt: z.number().optional(),
      positions: z.number().int(),
    }),
  ),
  error: z.string().optional(),
});
export type PositionsSummaryResult = z.infer<typeof positionsSummaryResult>;

export const positionCloseRow = z.object({
  id: z.uuid(),
  exchange: exchangeId,
  marketType,
  symbol: z.string(),
  side: z.enum(['long', 'short']),
  simulated: z.boolean(),
  qty: decimal,
  parts: z.number().int().min(1),
  entryPrice: decimal.optional(),
  closePrice: decimal.optional(),
  openedAt: z.number(),
  closedAt: z.number(),
  holdingMs: z.number().int(),
  realizedPnlUsd: decimal.optional(),
  feeUsd: decimal.optional(),
  realizedPnlCcy: decimal.optional(),
  pnlCcy: z.string().optional(),
  pnlUsdRate: decimal.optional(),
  pnlBasis: z.enum(['attributed', 'unknown']),
  source: z.enum(['hoko', 'external', 'genesis']),
  templateId: z.uuid().optional(),
  closeKind: z.enum(['fill', 'settlement', 'reconcile']),
  openOrderId: z.uuid().optional(),
  closeOrderId: z.uuid().optional(),
});
export type PositionCloseRow = z.infer<typeof positionCloseRow>;

export const positionFundingSource = z.enum(['exchange', 'ledger', 'unknown']);
export type PositionFundingSource = z.infer<typeof positionFundingSource>;

export const positionHistoryRow = z.object({
  id: z.uuid(),
  exchange: exchangeId,
  marketType,
  symbol: z.string(),
  side: z.enum(['long', 'short']),
  marginMode: z.enum(['cross', 'isolated']),
  simulated: z.boolean(),
  qty: decimal,
  entryPrice: decimal.optional(),
  closePrice: decimal.optional(),
  openedAt: z.number(),
  closedAt: z.number(),
  holdingMs: z.number().int(),
  pnlBasis: z.enum(['attributed', 'unknown']),
  realizedPnlUsd: decimal.optional(),
  pnlParts: z
    .object({
      closingPnl: decimal,
      fee: decimal,
      funding: decimal.optional(),
    })
    .optional(),
  fundingIncluded: z.boolean(),
  fundingSource: positionFundingSource.optional(),
  realizedPnlCcy: decimal.optional(),
  pnlCcy: z.string().optional(),
  pnlUsdRate: decimal.optional(),
  source: z.enum(['hoko', 'external', 'genesis']),
  templateId: z.uuid().optional(),
  openOrderId: z.uuid().optional(),
  closes: z.array(positionCloseRow),
  notes: z.array(tradeNoteView),
});
export type PositionHistoryRow = z.infer<typeof positionHistoryRow>;

export const positionHistoryStats = z.object({
  attributed: z.number().int(),
  unattributed: z.number().int(),
  wins: z.number().int(),
  losses: z.number().int(),
  winRatePct: z.number().optional(),
  realizedPnlUsd: decimal,
  avgWinUsd: decimal.optional(),
  avgLossUsd: decimal.optional(),
  payoffRatio: z.number().optional(),
  fundingUnknown: z.number().int(),
});
export type PositionHistoryStats = z.infer<typeof positionHistoryStats>;

export const positionHistoryQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).optional(),
  cursor: z.string().max(128).optional(),
  marketType: marketType.optional(),
  symbol: z.string().max(64).optional(),
  ...historyRangeQuery,
});
export type PositionHistoryQuery = z.infer<typeof positionHistoryQuery>;

export const positionHistoryResult = z.object({
  rows: z.array(positionHistoryRow),
  stats: positionHistoryStats.optional(),
  nextCursor: z.string().optional(),
  error: z.string().optional(),
});
export type PositionHistoryResult = z.infer<typeof positionHistoryResult>;
