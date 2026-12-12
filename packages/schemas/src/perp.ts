import { z } from 'zod';
import { position } from './account';
import { decimal, positiveDecimal, timestampMs } from './common';
import { exchangeId, tradeAccountId } from './exchange';
import { fill } from './order';
import { CALLBACK_PCT_MESSAGE, isValidCallbackPct } from './rules-schema';
import { type RulesSideShape, sideNeedsPlatform } from './rules-shape';
import { isValidLimitOffset } from './tpsl-template';
import { positionNoteFields, tradeNoteOrderField } from './trade-note';

export const perpMarginMode = z.enum(['cross', 'isolated']);
export type PerpMarginMode = z.infer<typeof perpMarginMode>;

export const perpSymbol = z
  .string()
  .max(24)
  .regex(/^[A-Z0-9]+-[A-Z]+-PERP$/, 'must be a perp symbol like BTC-USDT-PERP');

export function displaySymbol(
  symbol: string,
  opts?: { keepPerp?: boolean },
): string {
  const m = /^([A-Z0-9]+)-([A-Z]+)(-PERP)?$/.exec(symbol);
  if (!m) return symbol;
  return `${m[1]}${m[2]}${opts?.keepPerp ? (m[3] ?? '') : ''}`;
}

export const perpContract = z.object({
  symbol: perpSymbol,
  base: z.string().max(24),
  quote: z.string().max(24),
  tickSize: decimal,
  last: decimal,
  change24hPct: decimal,
  turnover24h: decimal,
});
export type PerpContract = z.infer<typeof perpContract>;

export const perpLeverage = z.number().int().min(1).max(200);

export const perpTimeInForce = z.enum(['gtc', 'ioc', 'fok', 'postOnly']);
export type PerpTimeInForce = z.infer<typeof perpTimeInForce>;

export const PERP_MAX_TTL_MINUTES = 43_200;

export const perpOrderRequest = z
  .object({
    exchange: exchangeId,
    accountId: tradeAccountId,
    symbol: perpSymbol,
    side: z.enum(['buy', 'sell']),
    type: z.enum(['market', 'limit']),
    price: positiveDecimal.optional(),
    quantity: positiveDecimal,
    timeInForce: perpTimeInForce.optional(),
    marginMode: perpMarginMode,
    leverage: perpLeverage.optional(),
    reduceOnly: z.boolean().optional(),
    templateId: z.uuid().optional(),
    ttlMinutes: z
      .number()
      .int()
      .positive()
      .max(PERP_MAX_TTL_MINUTES)
      .optional(),
    ...tradeNoteOrderField,
  })
  .refine(
    (v) =>
      v.type === 'limit' ||
      v.timeInForce === undefined ||
      v.timeInForce === 'ioc',
    {
      message: 'timeInForce requires a limit order (market only allows ioc)',
    },
  )
  .refine((v) => !(v.reduceOnly && v.templateId !== undefined), {
    message: 'reduceOnly orders cannot carry a tpsl template',
    path: ['templateId'],
  })
  .refine(
    (v) =>
      v.ttlMinutes === undefined ||
      (v.type === 'limit' &&
        (v.timeInForce === undefined ||
          v.timeInForce === 'gtc' ||
          v.timeInForce === 'postOnly')),
    {
      message: 'ttlMinutes requires a resting limit order (not market/IOC/FOK)',
      path: ['ttlMinutes'],
    },
  );
export type PerpOrderRequest = z.infer<typeof perpOrderRequest>;

export const perpTpslLeg = z.object({
  leg: z.enum(['takeProfit', 'stopLoss']),
  triggerPrice: decimal,
  orderPrice: decimal.optional(),
  source: z.enum(['last', 'mark', 'index']),
  registered: z.boolean().optional(),
  carrier: z.enum(['native', 'platform']).optional(),
  stageIndex: z.number().int().nonnegative().optional(),
  ratioPct: decimal.optional(),
  trailing: z
    .object({
      activationPrice: decimal,
      callbackPct: decimal.optional(),
      callbackAbs: decimal.optional(),
      hardStopPrice: decimal.optional(),
    })
    .optional(),
  conditionalId: z.uuid().optional(),
});
export type PerpTpslLeg = z.infer<typeof perpTpslLeg>;

export const positionTpslLeg = z.object({
  leg: z.enum(['takeProfit', 'stopLoss']),
  orderId: z.string(),
  triggerPrice: decimal,
  source: z.enum(['last', 'mark', 'index']),
  execution: z.enum(['market', 'limit']),
  orderPrice: decimal.optional(),
  quantity: decimal.optional(),
  clientOrderId: z.string().optional(),
  createdTs: z.number().optional(),
  paused: z.boolean().optional(),
  scope: z.enum(['order', 'position', 'unknown']).optional(),
});
export type PositionTpslLeg = z.infer<typeof positionTpslLeg>;

export const positionTpsl = z.object({
  symbol: perpSymbol,
  positionSide: z.enum(['long', 'short']).optional(),
  legs: z.array(positionTpslLeg),
});
export type PositionTpsl = z.infer<typeof positionTpsl>;

export const triggeredTpslOrder = z.object({
  leg: z.enum(['takeProfit', 'stopLoss']),
  orderId: z.string(),
  price: decimal.optional(),
  quantity: decimal,
  filledQuantity: decimal,
  createdTs: z.number().optional(),
});
export type TriggeredTpslOrder = z.infer<typeof triggeredTpslOrder>;

export const perpOrderResult = z.object({
  orderId: z.uuid(),
  clientOrderId: z.string(),
  exchangeOrderId: z.string(),
  exchange: exchangeId,
  symbol: perpSymbol,
  side: z.enum(['buy', 'sell']),
  type: z.enum(['market', 'limit']),
  price: decimal.optional(),
  quantity: decimal,
  status: z.string(),
  filledQuantity: decimal.optional(),
  avgFillPrice: decimal.optional(),
  reduceOnly: z.boolean(),
  marginMode: perpMarginMode,
  leverage: z.number().optional(),
  simulated: z.boolean(),
  ttlMinutes: z.number().int().positive().optional(),
  tpsl: z
    .object({
      templateId: z.uuid(),
      templateVersion: z.number().int(),
      attached: z.array(perpTpslLeg),
    })
    .optional(),
});
export type PerpOrderResult = z.infer<typeof perpOrderResult>;

export const ACCOUNT_MODE_BLOCKERS = [
  'open_orders',
  'option_positions',
  'positions',
  'borrowings',
  'copy_trading',
  'compliance',
  'not_eligible',
  'other',
] as const;
export const accountModeBlocker = z.enum(ACCOUNT_MODE_BLOCKERS);
export type AccountModeBlocker = z.infer<typeof accountModeBlocker>;

export const perpAccountEligibility = z.object({
  eligible: z.boolean(),
  mode: z.string().optional(),
  switchable: z.boolean().optional(),
  blockedReason: z.string().optional(),
  blockedCodes: z.array(accountModeBlocker).optional(),
});
export type PerpAccountEligibility = z.infer<typeof perpAccountEligibility>;

export const switchPerpAccountModeRequest = z.object({
  exchange: exchangeId,
  accountId: tradeAccountId,
});
export type SwitchPerpAccountModeRequest = z.infer<
  typeof switchPerpAccountModeRequest
>;

export const perpAccountSummary = z.object({
  accountId: z.uuid().optional(),
  exchange: exchangeId.optional(),
  simulated: z.boolean().optional(),
  availableMargin: decimal.optional(),
  marginCurrency: z.string().optional(),
  equityUsd: decimal.optional(),
  walletBalance: decimal.optional(),
  eligibility: perpAccountEligibility.optional(),
  error: z.string().optional(),
});
export type PerpAccountSummary = z.infer<typeof perpAccountSummary>;

const perpListMeta = {
  nextCursor: z.string().optional(),
  syncedAt: z.number().optional(),
  syncError: z.string().optional(),
  syncErrorDetail: z.string().optional(),
  error: z.string().optional(),
};

const rowSimulated = z.boolean();

export const platformTpslLeg = z.object({
  leg: z.enum(['takeProfit', 'stopLoss']),
  triggerPrice: decimal,
  trailing: z.boolean().optional(),
  effectiveTriggerPrice: decimal.optional(),
  breakevenFloorPrice: decimal.optional(),
  conditionalId: z.uuid(),
});

export const platformTpslAwaitingSource = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('order'),
    side: z.enum(['buy', 'sell']),
    price: decimal.optional(),
    quantity: decimal,
  }),
  z.object({
    kind: z.literal('plan'),
    side: z.enum(['buy', 'sell']).optional(),
    triggerPrice: decimal.optional(),
    triggerDirection: z.enum(['risesTo', 'fallsTo']).optional(),
    quantity: decimal.optional(),
  }),
]);

export const perpPanelTpslLeg = positionTpslLeg.extend({
  sourceOrderId: z.uuid().optional(),
});
export type PerpPanelTpslLeg = z.infer<typeof perpPanelTpslLeg>;

export const perpPanelPosition = position.extend({
  simulated: rowSimulated,
  ...positionNoteFields,
  accountId: z.uuid(),
  tpsl: z.array(perpPanelTpslLeg).optional(),
  triggeredTpsl: z.array(triggeredTpslOrder).optional(),
  platformTpsl: z.array(platformTpslLeg).optional(),
  platformTpslAwaiting: z
    .array(platformTpslLeg.extend({ awaiting: platformTpslAwaitingSource }))
    .optional(),
  platformBackstops: z
    .array(
      z.object({
        conditionalId: z.uuid(),
        effectiveTriggerPrice: decimal.optional(),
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
export type PerpPanelPosition = z.infer<typeof perpPanelPosition>;
export type PlatformPositionTpslLeg = NonNullable<
  PerpPanelPosition['platformTpsl']
>[number];

export const perpPositionsResult = z.object({
  positions: z.array(perpPanelPosition),
  simulated: z.boolean().optional(),
  ...perpListMeta,
});
export type PerpPositionsResult = z.infer<typeof perpPositionsResult>;

export const perpSyncResult = z.object({
  syncedAt: z.number().optional(),
  simulated: z.boolean().optional(),
  error: z.string().optional(),
  errorDetail: z.string().optional(),
});
export type PerpSyncResult = z.infer<typeof perpSyncResult>;

export const perpFillsResult = z.object({
  fills: z.array(fill),
  truncated: z.boolean().optional(),
  everFilled: z.boolean().optional(),
  simulated: z.boolean().optional(),
  error: z.string().optional(),
});
export type PerpFillsResult = z.infer<typeof perpFillsResult>;

export const perpReplayLotsQuery = z.object({
  exchange: exchangeId,
  accountId: tradeAccountId,
  symbol: perpSymbol,
  sinceTs: z.coerce.number().int().nonnegative(),
  untilTs: z.coerce.number().int().nonnegative().optional(),
});

export const perpReplayLot = z.object({
  id: z.uuid(),
  side: z.enum(['long', 'short']),
  marginMode: z.enum(['cross', 'isolated']),
  source: z.enum(['hoko', 'external', 'genesis']),
  openQty: decimal,
  entryPrice: decimal.nullable(),
  openedTs: timestampMs,
  closes: z.array(z.object({ qty: decimal, closedTs: timestampMs })),
});
export type PerpReplayLot = z.infer<typeof perpReplayLot>;

export const perpReplayLotsResult = z.object({
  lots: z.array(perpReplayLot),
  ledgerStartTs: timestampMs.optional(),
  truncated: z.boolean().optional(),
  error: z.string().optional(),
});
export type PerpReplayLotsResult = z.infer<typeof perpReplayLotsResult>;

export const closePerpPositionRequest = z.object({
  exchange: exchangeId,
  accountId: tradeAccountId,
  symbol: perpSymbol,
  positionSide: z.enum(['long', 'short']).optional(),
  marginMode: z.enum(['cross', 'isolated']).optional(),
  execution: z.enum(['market', 'limit']),
  price: positiveDecimal.optional(),
  quantity: positiveDecimal.optional(),
});
export type ClosePerpPositionRequest = z.infer<typeof closePerpPositionRequest>;

export const reversePerpPositionRequest = z.object({
  exchange: exchangeId,
  accountId: tradeAccountId,
  symbol: perpSymbol,
  positionSide: z.enum(['long', 'short']),
  marginMode: z.enum(['cross', 'isolated']).optional(),
});
export type ReversePerpPositionRequest = z.infer<
  typeof reversePerpPositionRequest
>;

export const perpReverseSkipReason = z.enum([
  'close_not_filled',
  'close_partially_filled',
  'close_outcome_unknown',
  'open_failed',
]);
export type PerpReverseSkipReason = z.infer<typeof perpReverseSkipReason>;

export const perpReverseResult = z.object({
  close: perpOrderResult,
  open: perpOrderResult.optional(),
  skipped: perpReverseSkipReason.optional(),
  openError: z.string().optional(),
  openAckUnknown: z.boolean().optional(),
});
export type PerpReverseResult = z.infer<typeof perpReverseResult>;

export const cancelPerpOrderRequest = z.object({
  exchange: exchangeId,
  accountId: tradeAccountId,
  symbol: perpSymbol,
  orderId: z.string().min(1).max(64),
});
export type CancelPerpOrderRequest = z.infer<typeof cancelPerpOrderRequest>;

export const amendPerpOrderRequest = z
  .object({
    exchange: exchangeId,
    accountId: tradeAccountId,
    symbol: perpSymbol,
    orderId: z.string().min(1).max(64),
    newPrice: positiveDecimal.optional(),
    newQuantity: positiveDecimal.optional(),
  })
  .refine((v) => v.newPrice !== undefined || v.newQuantity !== undefined, {
    message: 'newPrice or newQuantity required',
  });
export type AmendPerpOrderRequest = z.infer<typeof amendPerpOrderRequest>;

export const chasePerpOrderRequest = z.object({
  exchange: exchangeId,
  accountId: tradeAccountId,
  symbol: perpSymbol,
  orderId: z.string().min(1).max(64),
});
export type ChasePerpOrderRequest = z.infer<typeof chasePerpOrderRequest>;

export const chasePerpOrderResult = z.object({
  chasing: z.literal(true),
  price: positiveDecimal,
  amended: z.boolean(),
});
export type ChasePerpOrderResult = z.infer<typeof chasePerpOrderResult>;

export const PERP_CHASE_RAW_KEY = 'chase' as const;
export const perpChaseFlag = z.object({
  mode: z.literal('book'),
  startedAt: z.number().int().nonnegative(),
  fromPrice: positiveDecimal.optional(),
});
export type PerpChaseFlag = z.infer<typeof perpChaseFlag>;

export function readPerpChase(raw: unknown): PerpChaseFlag | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const parsed = perpChaseFlag.safeParse(
    (raw as Record<string, unknown>)[PERP_CHASE_RAW_KEY],
  );
  return parsed.success ? parsed.data : undefined;
}

export const perpTriggerSource = z.enum(['last', 'mark', 'index']);
export type PerpTriggerSource = z.infer<typeof perpTriggerSource>;

export const perpPlanTriggerSource = z.enum(['last', 'mark', 'index']);
export type PerpPlanTriggerSource = z.infer<typeof perpPlanTriggerSource>;

export const attachedTpslLegSpec = z.object({
  triggerPrice: positiveDecimal,
  source: perpPlanTriggerSource,
  execution: z.enum(['market', 'limit']),
  price: positiveDecimal.optional(),
});
export type AttachedTpslLegSpec = z.infer<typeof attachedTpslLegSpec>;

const attachedTpslLegPatch = z.union([
  attachedTpslLegSpec,
  z.object({ remove: z.literal(true) }),
]);
export type AttachedTpslLegPatch = z.infer<typeof attachedTpslLegPatch>;

export const amendPerpOrderTpslRequest = z
  .object({
    exchange: exchangeId,
    accountId: tradeAccountId,
    symbol: perpSymbol,
    orderId: z.string().min(1).max(64),
    takeProfit: attachedTpslLegPatch.optional(),
    stopLoss: attachedTpslLegPatch.optional(),
  })
  .refine((v) => v.takeProfit !== undefined || v.stopLoss !== undefined, {
    message: 'takeProfit or stopLoss required',
  })
  .refine(
    (v) =>
      ([v.takeProfit, v.stopLoss] as const).every(
        (l) =>
          !l ||
          'remove' in l ||
          l.execution !== 'limit' ||
          l.price !== undefined,
      ),
    { message: 'price required for limit execution' },
  );
export type AmendPerpOrderTpslRequest = z.infer<
  typeof amendPerpOrderTpslRequest
>;

export const perpPlanOrderRequest = z
  .object({
    exchange: exchangeId,
    accountId: tradeAccountId,
    symbol: perpSymbol,
    side: z.enum(['buy', 'sell']),
    quantity: positiveDecimal,
    triggerPrice: positiveDecimal,
    triggerSource: perpPlanTriggerSource,
    triggerDirection: z.enum(['risesTo', 'fallsTo']).optional(),
    execution: z.enum(['market', 'limit']),
    price: positiveDecimal.optional(),
    marginMode: perpMarginMode,
    leverage: perpLeverage.optional(),
    reduceOnly: z.boolean().optional(),
    templateId: z.uuid().optional(),
    ...tradeNoteOrderField,
  })
  .refine((v) => v.execution !== 'limit' || v.price !== undefined, {
    message: 'price required for limit execution',
  })
  .refine((v) => !(v.reduceOnly && v.templateId !== undefined), {
    message: 'reduceOnly plan orders cannot carry a tpsl template',
    path: ['templateId'],
  });
export type PerpPlanOrderRequest = z.infer<typeof perpPlanOrderRequest>;

export const perpPlanAttachedTpsl = z.object({
  templateId: z.uuid().optional(),
  templateVersion: z.number().int().optional(),
  carrier: z.enum(['native', 'platform']).optional(),
  attached: z.array(perpTpslLeg),
});
export type PerpPlanAttachedTpsl = z.infer<typeof perpPlanAttachedTpsl>;

export const perpPlanOrder = z.object({
  planOrderId: z.string(),
  clientOrderId: z.string().optional(),
  exchange: exchangeId,
  symbol: perpSymbol,
  side: z.enum(['buy', 'sell']).optional(),
  quantity: decimal,
  triggerPrice: decimal,
  triggerSource: perpPlanTriggerSource,
  execution: z.enum(['market', 'limit']),
  price: decimal.optional(),
  reduceOnly: z.boolean().optional(),
  marginMode: perpMarginMode.optional(),
  leverage: z.number().optional(),
  tpTriggerPrice: decimal.optional(),
  slTriggerPrice: decimal.optional(),
  tpslMissing: z.array(z.enum(['takeProfit', 'stopLoss'])).optional(),
  paused: z.boolean().optional(),
  createdTs: z.number().optional(),
  ocoGroupId: z.string().optional(),
  triggerDirection: z.enum(['risesTo', 'fallsTo']).optional(),
  tpsl: perpPlanAttachedTpsl.optional(),
});
export type PerpPlanOrder = z.infer<typeof perpPlanOrder>;

export const perpPlanOrderResult = z.object({
  planOrderId: z.string(),
  clientOrderId: z.string(),
  exchange: exchangeId,
  symbol: perpSymbol,
  side: z.enum(['buy', 'sell']),
  quantity: decimal,
  triggerPrice: decimal,
  triggerSource: perpPlanTriggerSource,
  execution: z.enum(['market', 'limit']),
  price: decimal.optional(),
  reduceOnly: z.boolean(),
  marginMode: perpMarginMode,
  leverage: z.number().optional(),
  simulated: z.boolean(),
  tpsl: perpPlanAttachedTpsl.optional(),
});
export type PerpPlanOrderResult = z.infer<typeof perpPlanOrderResult>;

export const perpTrailCallback = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('pct'),
    value: positiveDecimal.refine((v) => isValidCallbackPct(Number(v)), {
      message: CALLBACK_PCT_MESSAGE,
    }),
  }),
  z.object({ type: z.literal('abs'), value: positiveDecimal }),
]);
export type PerpTrailCallback = z.infer<typeof perpTrailCallback>;

export const perpTrailOrderRequest = z
  .object({
    exchange: exchangeId,
    accountId: tradeAccountId,
    symbol: perpSymbol,
    kind: z.enum(['tp', 'sl']).optional(),
    positionSide: z.enum(['long', 'short']).optional(),
    marginMode: perpMarginMode.optional(),
    quantity: positiveDecimal.optional(),
    triggerSource: perpTriggerSource,
    activationPrice: positiveDecimal.optional(),
    hardStopPrice: positiveDecimal.optional(),
    callback: perpTrailCallback,
    execution: z.enum(['market', 'limit']),
    limitOffsetPct: decimal.optional(),
    limitOffsetAbs: positiveDecimal.optional(),
  })
  .superRefine((v, ctx) => {
    if (
      v.execution !== 'limit' &&
      (v.limitOffsetPct !== undefined || v.limitOffsetAbs !== undefined)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['limitOffsetPct'],
        message: '限价偏移只在触发后限价执行时有意义',
      });
    }
    if (v.limitOffsetPct !== undefined && v.limitOffsetAbs !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['limitOffsetAbs'],
        message: '限价偏移在百分比与绝对值中二选一',
      });
    }
    if (
      v.limitOffsetPct !== undefined &&
      !isValidLimitOffset(v.limitOffsetPct)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['limitOffsetPct'],
        message: '限价偏移需大于 -100% 且不超过 100%',
      });
    }
  });
export type PerpTrailOrderRequest = z.infer<typeof perpTrailOrderRequest>;

export const perpTrailOrderResult = z.object({
  conditionalId: z.uuid(),
  exchange: exchangeId,
  symbol: perpSymbol,
  positionSide: z.enum(['long', 'short']),
  quantity: decimal,
  activationPrice: decimal,
  immediateActivation: z.boolean(),
  hardStopPrice: decimal.optional(),
  triggerSource: perpTriggerSource,
  callback: perpTrailCallback,
  execution: z.enum(['market', 'limit']),
  simulated: z.boolean(),
});
export type PerpTrailOrderResult = z.infer<typeof perpTrailOrderResult>;

export const cancelPerpPlanOrderRequest = z.object({
  exchange: exchangeId,
  accountId: tradeAccountId,
  symbol: perpSymbol,
  planOrderId: z.string().min(1).max(64),
});
export type CancelPerpPlanOrderRequest = z.infer<
  typeof cancelPerpPlanOrderRequest
>;

export const amendPerpPlanOrderRequest = z
  .object({
    exchange: exchangeId,
    accountId: tradeAccountId,
    symbol: perpSymbol,
    planOrderId: z.string().min(1).max(64),
    triggerPrice: positiveDecimal.optional(),
    price: positiveDecimal.optional(),
    quantity: positiveDecimal.optional(),
    execution: z.enum(['market', 'limit']).optional(),
    triggerSource: perpPlanTriggerSource.optional(),
  })
  .refine(
    (v) =>
      v.triggerPrice !== undefined ||
      v.price !== undefined ||
      v.quantity !== undefined ||
      v.execution !== undefined ||
      v.triggerSource !== undefined,
    {
      message:
        'triggerPrice, price, quantity, execution or triggerSource required',
    },
  )
  .refine((v) => !(v.execution === 'limit' && v.price === undefined), {
    message: 'price required when switching execution to limit',
  })
  .refine((v) => !(v.execution === 'market' && v.price !== undefined), {
    message: 'price not applicable when switching execution to market',
  });
export type AmendPerpPlanOrderRequest = z.infer<
  typeof amendPerpPlanOrderRequest
>;

export const amendPerpPlanOrderTpslRequest = z
  .object({
    exchange: exchangeId,
    accountId: tradeAccountId,
    symbol: perpSymbol,
    planOrderId: z.string().min(1).max(64),
    takeProfitTriggerPrice: positiveDecimal.optional(),
    stopLossTriggerPrice: positiveDecimal.optional(),
  })
  .refine(
    (v) =>
      v.takeProfitTriggerPrice !== undefined ||
      v.stopLossTriggerPrice !== undefined,
    { message: 'takeProfitTriggerPrice or stopLossTriggerPrice required' },
  );
export type AmendPerpPlanOrderTpslRequest = z.infer<
  typeof amendPerpPlanOrderTpslRequest
>;

export const amendPerpPositionTpslRequest = z
  .object({
    exchange: exchangeId,
    accountId: tradeAccountId,
    symbol: perpSymbol,
    orderId: z.string().min(1).max(64),
    takeProfitTriggerPrice: positiveDecimal.optional(),
    stopLossTriggerPrice: positiveDecimal.optional(),
    takeProfitExecution: z.enum(['market', 'limit']).optional(),
    stopLossExecution: z.enum(['market', 'limit']).optional(),
    takeProfitOrderPrice: positiveDecimal.optional(),
    stopLossOrderPrice: positiveDecimal.optional(),
    takeProfitTriggerSource: perpPlanTriggerSource.optional(),
    stopLossTriggerSource: perpPlanTriggerSource.optional(),
  })
  .refine(
    (v) =>
      v.takeProfitTriggerPrice !== undefined ||
      v.stopLossTriggerPrice !== undefined ||
      v.takeProfitExecution !== undefined ||
      v.stopLossExecution !== undefined ||
      v.takeProfitOrderPrice !== undefined ||
      v.stopLossOrderPrice !== undefined ||
      v.takeProfitTriggerSource !== undefined ||
      v.stopLossTriggerSource !== undefined,
    { message: 'at least one take-profit or stop-loss field required' },
  )
  .refine(
    (v) =>
      !(
        v.takeProfitExecution === 'limit' &&
        v.takeProfitOrderPrice === undefined
      ) &&
      !(v.stopLossExecution === 'limit' && v.stopLossOrderPrice === undefined),
    { message: 'order price required when switching execution to limit' },
  )
  .refine(
    (v) =>
      !(
        v.takeProfitExecution === 'market' &&
        v.takeProfitOrderPrice !== undefined
      ) &&
      !(v.stopLossExecution === 'market' && v.stopLossOrderPrice !== undefined),
    { message: 'order price not applicable when switching to market' },
  );
export type AmendPerpPositionTpslRequest = z.infer<
  typeof amendPerpPositionTpslRequest
>;

export const cancelPerpPositionTpslRequest = z.object({
  exchange: exchangeId,
  accountId: tradeAccountId,
  symbol: perpSymbol,
  orderId: z.string().min(1).max(64),
});
export type CancelPerpPositionTpslRequest = z.infer<
  typeof cancelPerpPositionTpslRequest
>;

export const cancelAllPerpPositionTpslRequest = z.object({
  exchange: exchangeId,
  accountId: tradeAccountId,
  symbol: perpSymbol,
  positionSide: z.enum(['long', 'short']).optional(),
  marginMode: perpMarginMode.optional(),
});
export type CancelAllPerpPositionTpslRequest = z.infer<
  typeof cancelAllPerpPositionTpslRequest
>;

export const perpPositionTpslCancelItem = z.object({
  carrier: z.enum(['exchange', 'plan', 'platform']),
  id: z.string(),
  ok: z.boolean(),
  error: z.string().optional(),
  canceledLegs: z.array(z.enum(['takeProfit', 'stopLoss'])).optional(),
});
export type PerpPositionTpslCancelItem = z.infer<
  typeof perpPositionTpslCancelItem
>;

export const perpPositionTpslCancelAllResult = z.object({
  ok: z.literal(true),
  items: z.array(perpPositionTpslCancelItem),
  truncated: z.boolean().optional(),
});
export type PerpPositionTpslCancelAllResult = z.infer<
  typeof perpPositionTpslCancelAllResult
>;

const ATTACHED_TPSL_CANCELABLE: Partial<Record<string, boolean>> = {
  bitget: true,
  okx: true,
};

export function canCancelAttachedPositionTpsl(exchange: string): boolean {
  return ATTACHED_TPSL_CANCELABLE[exchange] === true;
}

const PLAN_ATTACHED_TPSL_AMENDABLE: Partial<Record<string, boolean>> = {
  okx: true,
};

export function canAmendPlanAttachedTpsl(exchange: string): boolean {
  return PLAN_ATTACHED_TPSL_AMENDABLE[exchange] === true;
}

export interface PerpTpslCarrierSetLeg {
  kind: 'fixed' | 'trailing';
  origin:
    | { type: 'new' }
    | { type: 'existing'; carrier: 'exchange' | 'plan' | 'platform' };
}

export function perpTpslCarrier(input: {
  nativeAvailable: boolean;
  breakeven: boolean;
  shape?: { tp: RulesSideShape; sl: RulesSideShape };
  legs?: readonly PerpTpslCarrierSetLeg[];
  backstopLive?: boolean;
}): 'native' | 'platform' {
  if (input.breakeven) return 'platform';
  if (input.backstopLive) return 'platform';
  const shape = input.shape;
  if (shape && (sideNeedsPlatform(shape.tp) || sideNeedsPlatform(shape.sl)))
    return 'platform';
  const legs = input.legs;
  if (legs?.some((l) => l.kind === 'trailing')) return 'platform';
  if (
    legs?.some(
      (l) => l.origin.type === 'existing' && l.origin.carrier === 'platform',
    )
  ) {
    return 'platform';
  }
  const placesNew = !legs || legs.some((l) => l.origin.type === 'new');
  if (!input.nativeAvailable && placesNew) return 'platform';
  return 'native';
}

export function planTpslUnreadable(exchange: string): boolean {
  return exchange === 'bitget';
}

export const setPerpLeverageRequest = z.object({
  exchange: exchangeId,
  accountId: tradeAccountId,
  symbol: perpSymbol,
  long: perpLeverage,
  short: perpLeverage,
  marginMode: perpMarginMode,
});
export type SetPerpLeverageRequest = z.infer<typeof setPerpLeverageRequest>;

export const perpMarginAdjustType = z.enum(['add', 'reduce']);
export type PerpMarginAdjustType = z.infer<typeof perpMarginAdjustType>;

export const adjustPerpMarginRequest = z.object({
  exchange: exchangeId,
  accountId: tradeAccountId,
  symbol: perpSymbol,
  positionSide: z.enum(['long', 'short']),
  type: perpMarginAdjustType,
  amount: positiveDecimal,
});
export type AdjustPerpMarginRequest = z.infer<typeof adjustPerpMarginRequest>;

export const perpLeverageQuery = z.object({
  exchange: exchangeId,
  accountId: tradeAccountId,
  symbol: perpSymbol,
  marginMode: perpMarginMode,
});
export type PerpLeverageQuery = z.infer<typeof perpLeverageQuery>;

export const perpLeverageInfo = z.object({
  long: perpLeverage.optional(),
  short: perpLeverage.optional(),
  perSide: z.boolean().optional(),
  reduceOnlySupported: z.boolean().optional(),
  planReduceOnlySupported: z.boolean().optional(),
  marginMode: perpMarginMode.optional(),
  error: z.string().optional(),
});
export type PerpLeverageInfo = z.infer<typeof perpLeverageInfo>;

export const perpFeeRateQuery = z.object({
  exchange: exchangeId,
  accountId: tradeAccountId,
  symbol: perpSymbol,
});
export type PerpFeeRateQuery = z.infer<typeof perpFeeRateQuery>;

export const perpFeeRateInfo = z.object({
  takerFeeRate: z.number().nonnegative().optional(),
});
export type PerpFeeRateInfo = z.infer<typeof perpFeeRateInfo>;

export const perpMaxOpenRequest = z.object({
  exchange: exchangeId,
  accountId: tradeAccountId,
  symbol: perpSymbol,
  marginMode: perpMarginMode,
  orderType: z.enum(['market', 'limit']),
  price: positiveDecimal.optional(),
  longLeverage: z.coerce.number().pipe(perpLeverage),
  shortLeverage: z.coerce.number().pipe(perpLeverage),
});
export type PerpMaxOpenRequest = z.infer<typeof perpMaxOpenRequest>;

export const perpMaxOpenInfo = z.object({
  buy: z.string().optional(),
  sell: z.string().optional(),
});
export type PerpMaxOpenInfo = z.infer<typeof perpMaxOpenInfo>;

export function estimatePerpRisk(params: {
  price: number;
  quantity: number;
  leverage: number;
  side: 'buy' | 'sell';
  takerFeeRate?: number;
  maintenanceMarginRate?: number;
}): {
  notional: number;
  margin: number;
  liquidationPrice: number;
  fee: number;
} | null {
  const { price, quantity, leverage, side } = params;
  if (!(price > 0) || !(quantity > 0) || !(leverage > 0)) return null;
  const notional = price * quantity;
  const margin = notional / leverage;
  const mmr = params.maintenanceMarginRate ?? DEFAULT_MAINTENANCE_MARGIN_RATE;
  const feeRate = params.takerFeeRate ?? DEFAULT_TAKER_FEE_RATE;
  const drop = Math.max(0, 1 / leverage - mmr - 2 * feeRate);
  const liquidationPrice =
    side === 'buy' ? price * (1 - drop) : price * (1 + drop);
  const fee = notional * feeRate;
  return { notional, margin, liquidationPrice, fee };
}

export const DEFAULT_TAKER_FEE_RATE = 0.0005;

export const DEFAULT_MAINTENANCE_MARGIN_RATE = 0.005;

export const PERP_MAX_QTY_SAFETY = 0.995;

export function maxPerpQuantity(params: {
  availableMargin: number;
  price: number;
  leverage: number;
  takerFeeRate?: number;
  marketOrder?: boolean;
  side?: 'buy' | 'sell';
  markPrice?: number;
}): number {
  const { availableMargin, price, leverage } = params;
  if (!(availableMargin > 0) || !(price > 0) || !(leverage > 0)) return 0;
  const px = params.marketOrder
    ? price * (1 + MARKET_ORDER_PRICE_BUFFER)
    : price;
  const feeRate = 2 * (params.takerFeeRate ?? MAX_QTY_TAKER_FEE_RATE);
  const gap =
    !params.marketOrder && params.side && params.markPrice !== undefined
      ? perpLimitMarkGapReserve({
          price,
          markPrice: params.markPrice,
          leverage,
          side: params.side,
        })
      : 0;
  const costPerUnit = px / leverage + px * feeRate + gap;
  if (!(costPerUnit > 0)) return 0;
  return (availableMargin * PERP_MAX_QTY_SAFETY) / costPerUnit;
}

export function perpLimitMarkGapReserve(params: {
  price: number;
  markPrice: number;
  leverage: number;
  side: 'buy' | 'sell';
}): number {
  const { price, markPrice, leverage, side } = params;
  if (!(price > 0) || !(markPrice > 0) || !(leverage > 0)) return 0;
  if (side === 'buy') return Math.max(0, price - markPrice);
  const loss = Math.max(0, markPrice - price);
  return loss + loss / leverage;
}

const MAX_QTY_TAKER_FEE_RATE = 0.0006;

const MARKET_ORDER_PRICE_BUFFER = 0.05;

export function perpQuantityForCost(params: {
  cost: number;
  price: number;
  leverage: number;
  takerFeeRate?: number;
}): number {
  const { cost, price, leverage } = params;
  if (!(cost > 0) || !(price > 0) || !(leverage > 0)) return 0;
  const feeRate = params.takerFeeRate ?? DEFAULT_TAKER_FEE_RATE;
  const costPerUnit = price / leverage + price * feeRate;
  if (!(costPerUnit > 0)) return 0;
  return cost / costPerUnit;
}

export function perpCostForQuantity(params: {
  quantity: number;
  price: number;
  leverage: number;
  takerFeeRate?: number;
}): number {
  const { quantity, price, leverage } = params;
  if (!(quantity > 0) || !(price > 0) || !(leverage > 0)) return 0;
  const feeRate = params.takerFeeRate ?? DEFAULT_TAKER_FEE_RATE;
  return quantity * (price / leverage + price * feeRate);
}

export function tpslAnchorPrice(
  side: 'buy' | 'sell',
  limitPrice: number | undefined,
  reference: number,
): number {
  if (limitPrice === undefined || !(limitPrice > 0)) return reference;
  if (!(reference > 0)) return limitPrice;
  return side === 'buy'
    ? Math.min(limitPrice, reference)
    : Math.max(limitPrice, reference);
}
