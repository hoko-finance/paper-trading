import { z } from 'zod';
import { timestampMs } from './common';
import { exchangeId, tradeAccountId } from './exchange';
import { perpSymbol } from './perp';

export const perpTpslAmendmentLegState = z.object({
  triggerPrice: z.string(),
  source: z.enum(['last', 'mark', 'index']),
  execution: z.enum(['market', 'limit']),
  orderPrice: z.string().optional(),
  quantity: z.string().optional(),
});
export type PerpTpslAmendmentLegStateView = z.infer<
  typeof perpTpslAmendmentLegState
>;

export const perpTpslAmendmentLeg = z.enum(['takeProfit', 'stopLoss']);

export const perpTpslAmendment = z.object({
  id: z.uuid(),
  exchange: exchangeId,
  simulated: z.boolean(),
  symbol: z.string(),
  positionSide: z.enum(['long', 'short']).optional(),
  target: z.enum(['position_leg', 'order_attached', 'plan_attached']),
  exchangeOrderId: z.string(),
  localOrderId: z.uuid().optional(),
  leg: perpTpslAmendmentLeg,
  before: perpTpslAmendmentLegState.nullable(),
  after: perpTpslAmendmentLegState.nullable(),
  outcome: z.enum(['accepted', 'ack_unknown']),
  createdTs: timestampMs,
});
export type PerpTpslAmendment = z.infer<typeof perpTpslAmendment>;

export const PERP_TPSL_AMENDMENTS_MAX_LIMIT = 200;

export const perpTpslAmendmentsQuery = z.object({
  exchange: exchangeId,
  accountId: tradeAccountId,
  symbol: perpSymbol.optional(),
  leg: perpTpslAmendmentLeg.optional(),
  sinceTs: z.coerce.number().int().nonnegative().optional(),
  untilTs: z.coerce.number().int().nonnegative().optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(PERP_TPSL_AMENDMENTS_MAX_LIMIT)
    .optional(),
});

export const perpTpslAmendmentsLatestQuery = z.object({
  exchange: exchangeId,
  accountId: tradeAccountId,
  symbol: perpSymbol,
  atTs: z.coerce.number().int().nonnegative(),
  leg: perpTpslAmendmentLeg.optional(),
});

export const perpTpslAmendmentsAtOrderQuery = z.object({
  localOrderId: z.uuid(),
});

export const perpTpslAmendmentsResult = z.object({
  amendments: z.array(perpTpslAmendment),
  atTs: timestampMs.optional(),
  error: z.string().optional(),
});
export type PerpTpslAmendmentsResult = z.infer<typeof perpTpslAmendmentsResult>;
