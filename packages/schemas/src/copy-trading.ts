import { z } from 'zod';
import { decimal, timestampMs } from './common';
import { exchangeId } from './exchange';

export const traderProfile = z.object({
  id: z.uuid(),
  displayName: z.string(),
  exchange: exchangeId,
  stats: z.object({
    returnPct: decimal,
    maxDrawdownPct: decimal,
    winRatePct: decimal,
    tradeCount: z.number().int(),
    followerCount: z.number().int(),
    riskLevel: z.enum(['low', 'medium', 'high']),
  }),
  profitShareBps: z.number().int(),
});
export type TraderProfile = z.infer<typeof traderProfile>;

export const copyFollowSettings = z.object({
  traderId: z.uuid(),
  exchangeAccountId: z.uuid(),
  sizingMode: z.enum(['fixed_amount', 'ratio']),
  amount: decimal.optional(),
  ratio: decimal.optional(),
  maxLossPerTrade: decimal,
  maxDailyLoss: decimal,
  autoStopLoss: z.boolean(),
});
export type CopyFollowSettings = z.infer<typeof copyFollowSettings>;

export const copyExecutionStatus = z.enum(['executed', 'failed', 'skipped']);

export const copyExecution = z.object({
  id: z.uuid(),
  followId: z.uuid(),
  leaderFillId: z.string(),
  symbol: z.string(),
  status: copyExecutionStatus,
  failReason: z.string().optional(),
  executedPrice: decimal.optional(),
  fee: decimal.optional(),
  pnl: decimal.optional(),
  ts: timestampMs,
});
export type CopyExecution = z.infer<typeof copyExecution>;

export const DEFAULT_MAX_CONSECUTIVE_COPY_FAILURES = 3;
