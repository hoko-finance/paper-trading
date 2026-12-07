import { z } from 'zod';
import {
  CONDITIONAL_LIMIT_TTL_MINUTES,
  decimal,
  positiveDecimal,
  timestampMs,
} from './common';
import {
  exchangeId,
  instrumentRef,
  optionSettle,
  optionUnderlying,
  tradeAccountId,
} from './exchange';
import { orderStatus } from './order';
import { storedOptionStrategy, templateMode } from './tpsl-template';
import { tradeNoteOrderField } from './trade-note';

export const styleTier = z.enum(['steady', 'balanced', 'aggressive']);
export type StyleTier = z.infer<typeof styleTier>;

export const DELTA_RANGE_BY_TIER: Record<
  StyleTier,
  { min: string; max: string }
> = {
  steady: { min: '0.45', max: '0.55' },
  balanced: { min: '0.30', max: '0.45' },
  aggressive: { min: '0.20', max: '0.30' },
};

export const expiryChoice = z.enum([
  'today',
  '1d',
  '2d',
  '3d',
  '4d',
  '5d',
  '7d',
]);
export type ExpiryChoice = z.infer<typeof expiryChoice>;

export const DEFAULT_TIER_BY_EXPIRY: Record<ExpiryChoice, StyleTier> = {
  today: 'steady',
  '1d': 'steady',
  '2d': 'balanced',
  '3d': 'balanced',
  '4d': 'balanced',
  '5d': 'balanced',
  '7d': 'balanced',
};

export const noviceMatchRequest = z.object({
  exchange: exchangeId,
  accountId: tradeAccountId,
  underlying: optionUnderlying,
  settle: optionSettle,
  direction: z.enum(['up', 'down']),
  expiryTs: timestampMs,
  tier: styleTier,
  budget: positiveDecimal,
  budgetCcy: z.enum(['usd', 'coin']),
});
export type NoviceMatchRequest = z.infer<typeof noviceMatchRequest>;

export const matchRejectionReason = z.enum([
  'BUDGET_BELOW_MIN_SIZE',
  'LIQUIDITY_FILTER_FAILED',
  'TIER_FILTER_FAILED',
  'BREAKEVEN_CHECK_FAILED',
  'NO_EXPIRY_AVAILABLE',
]);
export type MatchRejectionReason = z.infer<typeof matchRejectionReason>;

export const noviceMatchCard = z.object({
  ref: instrumentRef,
  strike: decimal,
  expiryTs: timestampMs,
  delta: decimal,
  spreadPct: decimal,
  openInterest: decimal,
  quantity: decimal,
  baseQty: decimal,
  unitPremium: decimal,
  estPremium: decimal,
  feeEst: decimal,
  maxLoss: decimal,
  leverage: decimal,
  lambda: decimal,
  breakevenPrice: decimal,
  breakevenMovePct: decimal,
  riskLevel: z.enum(['low', 'medium', 'high']),
  rationale: z.string(),
});
export type NoviceMatchCard = z.infer<typeof noviceMatchCard>;

export const noviceMatchResult = z.discriminatedUnion('matched', [
  z.object({
    matched: z.literal(true),
    spot: decimal,
    impliedExpectedMovePct: decimal.optional(),
    cards: z.array(noviceMatchCard).min(1).max(3),
    auditId: z.uuid(),
  }),
  z.object({
    matched: z.literal(false),
    spot: decimal.optional(),
    impliedExpectedMovePct: decimal.optional(),
    reason: matchRejectionReason,
    minBudget: decimal.optional(),
    suggestions: z.array(
      z.object({
        kind: z.enum([
          'increase_budget',
          'change_expiry',
          'change_tier',
          'switch_exchange',
        ]),
        label: z.string(),
      }),
    ),
    auditId: z.uuid(),
  }),
]);
export type NoviceMatchResult = z.infer<typeof noviceMatchResult>;

export const novicePriceOption = z.enum(['ask_chase', 'best', 'bid', 'custom']);

const customPriceFilled = (req: {
  priceOption?: string | undefined;
  customPrice?: string | undefined;
}) => {
  if (req.priceOption !== 'custom') return true;
  const n = Number(req.customPrice);
  return req.customPrice !== undefined && Number.isFinite(n) && n > 0;
};
const customPriceIssue = {
  message: '选择自定义价格时需填写大于 0 的委托价',
  path: ['customPrice'],
};

export const noviceOrderRequest = z
  .object({
    match: noviceMatchRequest,
    auditId: z.uuid(),
    symbol: z.string(),
    priceOption: novicePriceOption,
    customPrice: decimal.optional(),
    ttlMinutes: z.number().int().positive().optional(),
    templateId: z.uuid().optional(),
    ...tradeNoteOrderField,
  })
  .refine(customPriceFilled, customPriceIssue);
export type NoviceOrderRequest = z.infer<typeof noviceOrderRequest>;

export const proPriceOption = z.enum(['ask', 'bid', 'mark', 'custom']);

export const proOrderType = z.enum(['limit', 'market']);
export type ProOrderType = z.infer<typeof proOrderType>;

export const proTimeInForce = z.enum(['gtc', 'ioc', 'fok', 'postOnly']);
export type ProTimeInForce = z.infer<typeof proTimeInForce>;

export const entryTriggerSource = z.enum([
  'index',
  'premium',
  'premium_last',
  'last',
]);
export type EntryTriggerSource = z.infer<typeof entryTriggerSource>;

export const entryTriggerExecution = z.enum(['limit', 'market']);
export type EntryTriggerExecution = z.infer<typeof entryTriggerExecution>;

export const proEntryTrigger = z.strictObject({
  source: entryTriggerSource,
  price: positiveDecimal,
  execution: entryTriggerExecution.optional(),
});
export type ProEntryTrigger = z.infer<typeof proEntryTrigger>;

export const MARKET_LIMIT_DEFAULT_TTL_MINUTES = 3;

export function effectiveMarketLimit(req: {
  orderType?: ProOrderType | undefined;
  entryTrigger?: { execution?: EntryTriggerExecution | undefined } | undefined;
}): boolean {
  return req.orderType === 'market' || req.entryTrigger?.execution === 'market';
}

export function effectiveTtlMinutes(req: {
  orderType?: ProOrderType | undefined;
  ttlMinutes?: number | null | undefined;
  entryTrigger?: { execution?: EntryTriggerExecution | undefined } | undefined;
}): number | null | undefined {
  if (req.ttlMinutes !== undefined) return req.ttlMinutes;
  if (effectiveMarketLimit(req)) return MARKET_LIMIT_DEFAULT_TTL_MINUTES;
  return req.entryTrigger ? CONDITIONAL_LIMIT_TTL_MINUTES : undefined;
}

export const proOrderRequest = z
  .object({
    exchange: exchangeId,
    accountId: tradeAccountId,
    underlying: optionUnderlying,
    settle: optionSettle,
    expiryTs: timestampMs,
    symbol: z.string(),
    priceOption: proPriceOption.optional(),
    customPrice: decimal.optional(),
    quantity: decimal,
    orderType: proOrderType.optional(),
    timeInForce: proTimeInForce.optional(),
    ttlMinutes: z.number().int().positive().nullable().optional(),
    templateId: z.uuid().optional(),
    entryTrigger: proEntryTrigger.optional(),
    closeAt: timestampMs.optional(),
    cancelConflicts: z.boolean().optional(),
    ...tradeNoteOrderField,
  })
  .refine(customPriceFilled, customPriceIssue)
  .refine(
    (r) =>
      r.orderType !== 'market' ||
      (r.priceOption === undefined &&
        r.customPrice === undefined &&
        r.timeInForce === undefined),
    {
      message: '市价委托不接受价格模式/自定义价/有效机制',
      path: ['orderType'],
    },
  )
  .refine(
    (r) =>
      !(
        (r.timeInForce === 'ioc' || r.timeInForce === 'fok') &&
        r.ttlMinutes !== undefined &&
        r.ttlMinutes !== null
      ),
    { message: 'IOC/FOK 委托不设有效期', path: ['ttlMinutes'] },
  )
  .refine((r) => !(r.entryTrigger && r.orderType === 'market'), {
    message: '计划委托的市价执行请用 entryTrigger.execution',
    path: ['orderType'],
  })
  .refine((r) => !(r.entryTrigger && r.timeInForce !== undefined), {
    message: '计划委托不支持有效机制（到价代发恒 GTC）',
    path: ['timeInForce'],
  })
  .refine(
    (r) =>
      r.entryTrigger?.execution !== 'market' ||
      (r.priceOption === undefined && r.customPrice === undefined),
    {
      message: '市价执行不接受价格模式/自定义价',
      path: ['priceOption'],
    },
  )
  .refine(
    (r) =>
      effectiveMarketLimit(r) ||
      r.orderType === 'market' ||
      r.priceOption !== undefined,
    { message: '需选择委托价格模式', path: ['priceOption'] },
  );
export type ProOrderRequest = z.infer<typeof proOrderRequest>;

export const noviceOrderTpslLeg = z.object({
  leg: z.enum(['takeProfit', 'stopLoss']),
  triggerPrice: decimal,
  orderPrice: decimal.optional(),
});

export const noviceOrderTpslDeferred = z.object({
  leg: z.enum(['takeProfit', 'stopLoss']),
  reason: z.enum([
    'cross_instrument_source',
    'premium_last_source',
    'absolute_trigger_price',
    'staged_execution',
    'trailing_execution',
    'sl_beyond_max_loss',
    'native_attach_unsupported',
    'market_execution',
    'breakeven_requires_platform',
    'carrier_exclusive',
    'entry_trigger_order',
    'post_attach',
    'rule_unusable',
    'platform_create_failed',
  ]),
});

export const tpslSkippedStage = z.object({
  leg: z.enum(['takeProfit', 'stopLoss']),
  stage: z.number().int().positive(),
  reason: z.enum(['price_crossed', 'invalid_price']),
});
export type TpslSkippedStage = z.infer<typeof tpslSkippedStage>;

export function isTpslLegProtected(
  reason: z.infer<typeof noviceOrderTpslDeferred>['reason'],
): boolean {
  return reason !== 'rule_unusable' && reason !== 'platform_create_failed';
}

export const orderTpslAmendment = z.object({
  at: timestampMs,
  kind: z.enum([
    'tpsl_attached_later',
    'leg_amended',
    'leg_canceled',
    'tpsl_canceled',
    'template_rebound',
    'anchor_recomputed',
    'template_edited_sync',
    'exchange_side_canceled',
  ]),
  actor: z.enum(['user', 'system']),
  templateId: z.uuid().optional(),
  templateVersion: z.number().int().optional(),
  to: z.union([z.uuid(), z.literal('custom')]).optional(),
  legIds: z.array(z.uuid()).optional(),
  childOrderIds: z.array(z.string()).optional(),
  runId: z.uuid().optional(),
  fromVersion: z.number().int().optional(),
  toVersion: z.number().int().optional(),
  reason: z.string().optional(),
});
export type OrderTpslAmendment = z.infer<typeof orderTpslAmendment>;

export const orderTpslSnapshot = z.object({
  templateId: z.uuid().optional(),
  templateVersion: z.number().int().optional(),
  name: z.string().optional(),
  mode: templateMode.optional(),
  rules: storedOptionStrategy,
  anchorPremium: decimal,
  origin: z.enum(['direct', 'entry_trigger', 'post_attach']),
  anchorSource: z.enum(['avg_fill', 'order_price']).optional(),
  amendments: z.array(orderTpslAmendment).optional(),
  currentTemplate: z
    .union([
      z.object({ id: z.uuid(), version: z.number().int() }),
      z.literal('custom'),
    ])
    .optional(),
  currentRules: storedOptionStrategy.optional(),
  attached: z.array(noviceOrderTpslLeg),
  deferred: z.array(noviceOrderTpslDeferred),
});
export type OrderTpslSnapshot = z.infer<typeof orderTpslSnapshot>;

export const orderTpslSnapshotChecked = orderTpslSnapshot
  .refine((s) => s.origin !== 'post_attach' || s.anchorSource !== undefined, {
    message: '补挂快照必须记录锚点来源',
    path: ['anchorSource'],
  })
  .refine(
    (s) =>
      s.templateId !== undefined ||
      (s.currentTemplate !== undefined &&
        (s.currentTemplate !== 'custom' || s.currentRules !== undefined)),
    {
      message: '无模板归因的快照必须记录当前态归因（自定义还须带规则原文）',
      path: ['currentTemplate'],
    },
  );

export function anchorSourceOf(
  snapshot: Pick<OrderTpslSnapshot, 'origin' | 'anchorSource'>,
): 'avg_fill' | 'order_price' {
  return snapshot.anchorSource ?? 'order_price';
}

export const conflictOrderRef = z.object({
  exchangeOrderId: z.string(),
  price: decimal.optional(),
  remnant: decimal.optional(),
  protective: z.boolean().optional(),
});
export type ConflictOrderRef = z.infer<typeof conflictOrderRef>;

export const noviceOrderResult = z.object({
  orderId: z.uuid(),
  clientOrderId: z.string(),
  exchangeOrderId: z.string(),
  ref: instrumentRef,
  side: z.enum(['buy', 'sell']),
  type: z.literal('limit'),
  price: decimal,
  quantity: decimal,
  baseQty: decimal,
  status: orderStatus,
  simulated: z.boolean(),
  filledQuantity: decimal.optional(),
  avgFillPrice: decimal.optional(),
  canceledConflicts: z.number().int().nonnegative().optional(),
  canceledConflictOrders: z.array(conflictOrderRef).optional(),
  skippedProtective: z.array(conflictOrderRef).optional(),
  orderType: proOrderType.optional(),
  timeInForce: proTimeInForce.optional(),
  ttlMinutes: z.number().int().positive().optional(),
  tpsl: z
    .object({
      templateId: z.uuid(),
      templateVersion: z.number().int(),
      attached: z.array(noviceOrderTpslLeg),
      deferred: z.array(noviceOrderTpslDeferred),
      skippedStages: z.array(tpslSkippedStage).optional(),
    })
    .optional(),
});
export type NoviceOrderResult = z.infer<typeof noviceOrderResult>;
export type NoviceOrderTpslLeg = z.infer<typeof noviceOrderTpslLeg>;
export type NoviceOrderTpslDeferred = z.infer<typeof noviceOrderTpslDeferred>;
