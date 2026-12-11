import { z } from 'zod';
import {
  activityFill,
  activityFillsQuery,
  activityFillsResult,
  activityListQuery,
  activityOrder,
  activityOrderHistoryQuery,
  activityOrderHistoryResult,
  activityOrdersResult,
} from './activity';
import { apiKeyScope } from './api-key';
import { historyRangeQuery } from './common';
import { conditionalOrderView } from './conditional-order';
import { exchangeId, marketType } from './exchange';
import {
  portfolioPositionRow,
  positionHistoryQuery,
  positionHistoryResult,
  positionHistoryRow,
  positionsSummaryResult,
} from './position';
import { tradeNoteView } from './trade-note';
import { tradePlaybookView } from './trade-playbook';

export const agentRecordContext = {
  exchange: exchangeId,
  marketType,
  symbol: z.string(),
  rawSymbol: z.string().optional(),
  accountId: z.uuid(),
  accountName: z.string(),
};

export const agentExchangeFilter = {
  exchange: exchangeId.optional(),
};

const agentPage = {
  limit: z.coerce.number().int().min(1).max(200).optional(),
  cursor: z.string().max(128).optional(),
};

export const agentAccount = z.object({
  accountId: z.uuid(),
  accountName: z.string(),
  exchange: exchangeId,
  simulated: z.boolean(),
  status: z.enum(['active', 'invalid', 'unbound']),
});
export type AgentAccount = z.infer<typeof agentAccount>;

export const agentMeResult = z.object({
  key: z.object({
    id: z.uuid(),
    name: z.string(),
    prefix: z.string(),
    scopes: z.array(apiKeyScope),
    createdAt: z.number(),
    expiresAt: z.number().nullable(),
  }),
  deployment: z.enum(['live', 'paper']),
  accounts: z.array(agentAccount),
});
export type AgentMeResult = z.infer<typeof agentMeResult>;

export const agentPositionsQuery = z.object(agentExchangeFilter);
export type AgentPositionsQuery = z.infer<typeof agentPositionsQuery>;

export const agentPositionRow = portfolioPositionRow.extend(agentRecordContext);
export type AgentPositionRow = z.infer<typeof agentPositionRow>;

export const agentPositionsResult = positionsSummaryResult.extend({
  positions: z.array(agentPositionRow),
  accounts: z.array(
    positionsSummaryResult.shape.accounts.element.extend({
      accountName: z.string(),
    }),
  ),
});
export type AgentPositionsResult = z.infer<typeof agentPositionsResult>;

export const agentPositionHistoryQuery =
  positionHistoryQuery.extend(agentExchangeFilter);
export type AgentPositionHistoryQuery = z.infer<
  typeof agentPositionHistoryQuery
>;

export const agentPositionHistoryRow =
  positionHistoryRow.extend(agentRecordContext);
export type AgentPositionHistoryRow = z.infer<typeof agentPositionHistoryRow>;

export const agentPositionHistoryResult = positionHistoryResult.extend({
  rows: z.array(agentPositionHistoryRow),
});
export type AgentPositionHistoryResult = z.infer<
  typeof agentPositionHistoryResult
>;

export const agentOrdersQuery = activityListQuery.extend(agentExchangeFilter);
export type AgentOrdersQuery = z.infer<typeof agentOrdersQuery>;

export const agentOrderHistoryQuery =
  activityOrderHistoryQuery.extend(agentExchangeFilter);
export type AgentOrderHistoryQuery = z.infer<typeof agentOrderHistoryQuery>;

export const agentOrder = activityOrder.extend(agentRecordContext);
export type AgentOrder = z.infer<typeof agentOrder>;

export const agentConditionalOrder =
  conditionalOrderView.extend(agentRecordContext);
export type AgentConditionalOrder = z.infer<typeof agentConditionalOrder>;

export const agentOrdersResult = activityOrdersResult.extend({
  orders: z.array(agentOrder),
});
export type AgentOrdersResult = z.infer<typeof agentOrdersResult>;

export const agentOrderHistoryResult = activityOrderHistoryResult.extend({
  orders: z.array(agentOrder),
  conditionals: z.array(agentConditionalOrder).optional(),
});
export type AgentOrderHistoryResult = z.infer<typeof agentOrderHistoryResult>;

export const agentFillsQuery = activityFillsQuery.extend(agentExchangeFilter);
export type AgentFillsQuery = z.infer<typeof agentFillsQuery>;

export const agentFill = activityFill.extend(agentRecordContext);
export type AgentFill = z.infer<typeof agentFill>;

export const agentFillsResult = activityFillsResult.extend({
  fills: z.array(agentFill),
});
export type AgentFillsResult = z.infer<typeof agentFillsResult>;

export const optionSettlementRow = z.object({
  exchange: exchangeId,
  symbol: z.string(),
  side: z.enum(['long', 'short']).optional(),
  quantity: z.string().optional(),
  settlementPrice: z.string().optional(),
  pnl: z.string(),
  pnlCurrency: z.string(),
  simulated: z.boolean(),
  settledTs: z.number(),
});
export type OptionSettlementRow = z.infer<typeof optionSettlementRow>;

export const optionSettlementsResult = z.object({
  settlements: z.array(optionSettlementRow),
  nextCursor: z.string().optional(),
});

export const agentOptionSettlementsQuery = z.object({
  ...agentPage,
  ...agentExchangeFilter,
  ...historyRangeQuery,
});
export type AgentOptionSettlementsQuery = z.infer<
  typeof agentOptionSettlementsQuery
>;

export const agentOptionSettlement =
  optionSettlementRow.extend(agentRecordContext);
export type AgentOptionSettlement = z.infer<typeof agentOptionSettlement>;

export const agentOptionSettlementsResult = optionSettlementsResult.extend({
  settlements: z.array(agentOptionSettlement),
});
export type AgentOptionSettlementsResult = z.infer<
  typeof agentOptionSettlementsResult
>;

export const agentFundingPaymentsQuery = z.object({
  ...agentPage,
  ...agentExchangeFilter,
  symbol: z.string().max(64).optional(),
  ...historyRangeQuery,
});
export type AgentFundingPaymentsQuery = z.infer<
  typeof agentFundingPaymentsQuery
>;

export const agentFundingPayment = z.object({
  id: z.uuid(),
  ...agentRecordContext,
  amount: z.string(),
  currency: z.string(),
  simulated: z.boolean(),
  settledTs: z.number(),
});
export type AgentFundingPayment = z.infer<typeof agentFundingPayment>;

export const agentFundingPaymentsResult = z.object({
  payments: z.array(agentFundingPayment),
  nextCursor: z.string().optional(),
});
export type AgentFundingPaymentsResult = z.infer<
  typeof agentFundingPaymentsResult
>;

export const agentTradeNotesQuery = z.object({
  ...agentPage,
  ...agentExchangeFilter,
  marketType: marketType.optional(),
  symbol: z.string().max(64).optional(),
  ...historyRangeQuery,
});
export type AgentTradeNotesQuery = z.infer<typeof agentTradeNotesQuery>;

export const agentTradeNote = z.object({
  id: z.uuid(),
  ...agentRecordContext,
  anchor: z.enum(['order', 'plan', 'position']),
  orderId: z.uuid().optional(),
  planRequestId: z.uuid().optional(),
  anchorLotId: z.uuid().optional(),
  side: z.enum(['long', 'short']).optional(),
  orderSide: z.enum(['buy', 'sell']).optional(),
  text: z.string(),
  doc: tradeNoteView.shape.doc,
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type AgentTradeNote = z.infer<typeof agentTradeNote>;

export const agentTradeNotesResult = z.object({
  notes: z.array(agentTradeNote),
  nextCursor: z.string().optional(),
});
export type AgentTradeNotesResult = z.infer<typeof agentTradeNotesResult>;

export const agentTradePlaybook = tradePlaybookView.extend({
  text: z.string(),
});
export type AgentTradePlaybook = z.infer<typeof agentTradePlaybook>;
