import { z } from 'zod';
import { historyRangeQuery, timestampMs } from './common';
import { conditionalOrderView } from './conditional-order';
import { marketType } from './exchange';
import { optionPanelTpslSummary } from './option-panel';
import { execKind, fill, order, positionEffect } from './order';
import { perpLeverage, perpPlanOrder, perpTpslLeg } from './perp';
import { tradeNoteView } from './trade-note';

export const activityMarketFilter = marketType.optional();

export const activityListQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).optional(),
  cursor: z.string().max(128).optional(),
  marketType: activityMarketFilter,
  symbol: z.string().max(64).optional(),
});
export type ActivityListQuery = z.infer<typeof activityListQuery>;

export const fillAttribution = z.enum(['hoko', 'all']);
export type FillAttribution = z.infer<typeof fillAttribution>;

export const activityFillsQuery = activityListQuery.extend({
  attribution: fillAttribution.optional(),
  ...historyRangeQuery,
});

export const activityOrderHistoryQuery = activityListQuery.extend({
  includeConditionals: z.stringbool().optional(),
  ...historyRangeQuery,
});
export type ActivityOrderHistoryQuery = z.infer<
  typeof activityOrderHistoryQuery
>;

export const activityTriggerOrdersQuery = activityListQuery
  .pick({ marketType: true, symbol: true })
  .extend({ includeTerminated: z.stringbool().optional() });
export type ActivityTriggerOrdersQuery = z.infer<
  typeof activityTriggerOrdersQuery
>;
export type ActivityFillsQuery = z.infer<typeof activityFillsQuery>;

const activityListMeta = {
  simulated: z.boolean().optional(),
  nextCursor: z.string().optional(),
  syncedAt: z.number().optional(),
  syncError: z.string().optional(),
  syncErrorDetail: z.string().optional(),
  error: z.string().optional(),
};

export const activityOrder = order.extend({
  accountId: z.uuid(),
  localOrderId: z.uuid(),
  hasExchangeId: z.boolean(),
  exchangeCreatedTs: timestampMs.optional(),
  filledTs: timestampMs.optional(),
  simulated: z.boolean(),
  orderType: z.enum(['limit', 'market']).optional(),
  timeInForce: z.enum(['gtc', 'ioc', 'fok', 'postOnly']).optional(),
  ttlMinutes: z.number().int().positive().optional(),
  tpsl: optionPanelTpslSummary.optional(),
  perpTpsl: z.array(perpTpslLeg).optional(),
  chasing: z.boolean().optional(),
  marginMode: z.enum(['cross', 'isolated']).optional(),
  leverage: perpLeverage.optional(),
  origin: z.enum(['user', 'engine', 'exchange']),
  kind: execKind.optional(),
  note: tradeNoteView.optional(),
});
export type ActivityOrder = z.infer<typeof activityOrder>;

export const activityOrdersResult = z.object({
  orders: z.array(activityOrder),
  ...activityListMeta,
});
export type ActivityOrdersResult = z.infer<typeof activityOrdersResult>;

export const activityOrderHistoryResult = activityOrdersResult.extend({
  conditionals: z.array(conditionalOrderView).optional(),
});
export type ActivityOrderHistoryResult = z.infer<
  typeof activityOrderHistoryResult
>;

export const activityFill = fill.extend({
  accountId: z.uuid(),
  localOrderId: z.uuid().optional(),
  source: z.enum(['hoko', 'external']),
  simulated: z.boolean(),
  kind: execKind.optional(),
  effect: positionEffect.optional(),
  realizedPnl: z.string().optional(),
  realizedPnlCurrency: z.string().optional(),
});
export type ActivityFill = z.infer<typeof activityFill>;

export const activityFillsResult = z.object({
  fills: z.array(activityFill),
  attribution: fillAttribution,
  ...activityListMeta,
});
export type ActivityFillsResult = z.infer<typeof activityFillsResult>;

export const activityTriggerOrdersResult = z.object({
  exchangeSide: z.array(
    perpPlanOrder.extend({
      simulated: z.boolean(),
      accountId: z.uuid(),
      planRequestId: z.uuid().optional(),
      note: tradeNoteView.optional(),
    }),
  ),
  platformSide: z.array(conditionalOrderView),
  terminatedSide: z.array(conditionalOrderView).optional(),
  truncated: z.boolean().optional(),
  syncedAt: z.number().optional(),
  syncError: z.string().optional(),
  syncErrorDetail: z.string().optional(),
  error: z.string().optional(),
});
export type ActivityTriggerOrdersResult = z.infer<
  typeof activityTriggerOrdersResult
>;
