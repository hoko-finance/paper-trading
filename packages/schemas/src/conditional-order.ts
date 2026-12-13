import { z } from 'zod';
import { decimal, positiveDecimal, timestampMs } from './common';
import {
  exchangeId,
  marketType,
  optionSettle,
  optionUnderlying,
} from './exchange';
import { proPriceOption } from './option-match';
import {
  isValidLimitOffset,
  optionTpslRules,
  templateMode,
  tpslRule,
} from './tpsl-template';

export const conditionalKind = z.enum(['tp', 'sl', 'entry', 'timed_close']);
export type ConditionalKind = z.infer<typeof conditionalKind>;

export const conditionalStatus = z.enum([
  'pending',
  'active',
  'triggered',
  'done',
  'canceled',
  'failed',
  'expired',
]);
export type ConditionalStatus = z.infer<typeof conditionalStatus>;

export const conditionalTriggerSource = z.enum([
  'premium',
  'premium_last',
  'underlying',
  'spot',
  'perp',
  'last',
  'mark',
  'index',
  'bid',
  'ask',
  'askbid',
  'mid',
]);
export type ConditionalTriggerSource = z.infer<typeof conditionalTriggerSource>;

const PERP_TRIGGER_SOURCES = ['last', 'mark', 'index'] as const;

export function isPerpTriggerSource(
  source: ConditionalTriggerSource | undefined,
): source is 'last' | 'mark' | 'index' {
  return (PERP_TRIGGER_SOURCES as readonly string[]).includes(source ?? '');
}

export function perpLegTriggerSource(
  source: ConditionalTriggerSource | undefined,
): 'last' | 'mark' | 'index' {
  return source === 'last' || source === 'index' ? source : 'mark';
}

export const conditionalTrigger = z.object({
  source: conditionalTriggerSource,
  direction: z.enum(['risesTo', 'fallsTo']),
  price: positiveDecimal,
  refPrice: decimal.optional(),
  basis: z.enum(['index', 'mark']).optional(),
  absolute: z.literal(true).optional(),
});
export type ConditionalTrigger = z.infer<typeof conditionalTrigger>;

export const legTrigger = conditionalTrigger.extend({
  price: positiveDecimal.optional(),
});
export type LegTrigger = z.infer<typeof legTrigger>;

export const conditionalExecution = z
  .object({
    type: z.enum(['market', 'limit']),
    limitOffsetPct: decimal.optional(),
    limitOffsetAbs: positiveDecimal.optional(),
  })
  .refine(
    (e) => e.limitOffsetPct === undefined || e.limitOffsetAbs === undefined,
    { message: '限价偏移的百分比与绝对值形态互斥' },
  )
  .refine(
    (e) =>
      e.limitOffsetPct === undefined || isValidLimitOffset(e.limitOffsetPct),
    { message: '限价偏移需大于 -100% 且小于 100%' },
  );
export type ConditionalExecution = z.infer<typeof conditionalExecution>;

export const conditionalTrailing = z
  .object({
    activationPrice: positiveDecimal,
    callbackPct: positiveDecimal.optional(),
    callbackAbs: positiveDecimal.optional(),
    hardStopPrice: positiveDecimal.optional(),
  })
  .refine(
    (t) => (t.callbackPct === undefined) !== (t.callbackAbs === undefined),
    {
      message: '回调幅度需在百分比与绝对值中二选一',
    },
  );
export type ConditionalTrailing = z.infer<typeof conditionalTrailing>;

const legBase = {
  trigger: legTrigger.optional(),
  execution: conditionalExecution,
  ratioPct: positiveDecimal,
  trailing: conditionalTrailing.optional(),
  anchorPremium: positiveDecimal,
  stageIndex: z.number().int().nonnegative().optional(),
  positionSide: z.enum(['long', 'short']).optional(),
  marginMode: z.enum(['cross', 'isolated']).optional(),
  baseQty: positiveDecimal.optional(),
  baseManualClosed: decimal.optional(),
  baseLotId: z.uuid().optional(),
};

export const entryOrderSnapshot = z
  .object({
    underlying: optionUnderlying,
    settle: optionSettle,
    expiryTs: timestampMs,
    symbol: z.string(),
    priceOption: proPriceOption.optional(),
    customPrice: decimal.optional(),
    quantity: positiveDecimal,
    execution: z.enum(['limit', 'taker_limit']).optional(),
    ttlMinutes: z.number().int().positive().optional(),
    cancelConflicts: z.boolean().optional(),
    template: z
      .object({
        id: z.uuid(),
        version: z.number().int(),
        name: z.string().optional(),
        mode: templateMode.optional(),
        takeProfit: tpslRule.optional(),
        stopLoss: tpslRule.optional(),
        breakevenAfterTp: z.boolean(),
        optionRules: optionTpslRules.optional(),
      })
      .optional(),
  })
  .refine((o) => o.execution === 'taker_limit' || o.priceOption !== undefined, {
    message: '限价执行需带价格模式',
    path: ['priceOption'],
  });
export type EntryOrderSnapshot = z.infer<typeof entryOrderSnapshot>;

export const conditionalSpec = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('tp'), ...legBase }),
  z.object({
    kind: z.literal('sl'),
    ...legBase,
    breakevenAfterTp: z.boolean().optional(),
    breakevenMode: z.literal('ladder').optional(),
    role: z.literal('breakevenBackstop').optional(),
  }),
  z.object({
    kind: z.literal('entry'),
    trigger: conditionalTrigger,
    order: entryOrderSnapshot,
  }),
  z.object({ kind: z.literal('timed_close') }),
]);
export type ConditionalSpec = z.infer<typeof conditionalSpec>;

export const conditionalSpecHistoryEntry = z.object({
  at: timestampMs,
  actor: z.enum(['user', 'system']),
  reason: z.enum([
    'manual_amend',
    'template_rebound',
    'template_edited',
    'fill_rescale',
  ]),
  fromRevision: z.number().int(),
  fields: z.array(z.string()).optional(),
  prevSpec: z.unknown().optional(),
  runId: z.uuid().optional(),
});
export type ConditionalSpecHistoryEntry = z.infer<
  typeof conditionalSpecHistoryEntry
>;

export const conditionalState = z.object({
  trailingActivated: z.boolean().optional(),
  trailingExtreme: decimal.optional(),
  breakevenApplied: z.boolean().optional(),
  breakevenProvisional: z.boolean().optional(),
  breakevenTpFilled: z.boolean().optional(),
  ladderFilledRungs: z.array(decimal).optional(),
  ladderRungApplied: z.number().int().positive().optional(),
  breakevenFloor: decimal.optional(),
  manualOverrideFields: z.array(z.string()).optional(),
  lastRescaledAvgPrice: decimal.optional(),
  attempts: z.number().int().optional(),
  carriedAttempt: z.number().int().optional(),
  lastError: z.string().optional(),
});
export type ConditionalState = z.infer<typeof conditionalState>;

export const proOrderScheduledResult = z.object({
  scheduled: z.literal(true),
  conditionalId: z.uuid(),
  timedCloseId: z.uuid().optional(),
  exchange: exchangeId,
  symbol: z.string(),
  quantity: decimal,
  trigger: conditionalTrigger,
  closeAt: timestampMs.optional(),
  simulated: z.boolean(),
  templateId: z.uuid().optional(),
});
export type ProOrderScheduledResult = z.infer<typeof proOrderScheduledResult>;

export const conditionalAmendRequest = z.object({
  expectedRevision: z.number().int().nonnegative(),
  triggerSource: z.enum(['last', 'mark', 'index']).optional(),
  triggerPrice: positiveDecimal.optional(),
  direction: z.enum(['risesTo', 'fallsTo']).optional(),
  execution: conditionalExecution.optional(),
  ratioPct: positiveDecimal.optional(),
  trailing: z
    .object({
      activationPrice: positiveDecimal.optional(),
      callbackPct: positiveDecimal.optional(),
      callbackAbs: positiveDecimal.optional(),
      hardStopPrice: positiveDecimal.nullable().optional(),
    })
    .optional(),
  triggerAt: timestampMs.optional(),
  order: z
    .object({
      priceOption: proPriceOption.optional(),
      customPrice: positiveDecimal.optional(),
      quantity: positiveDecimal.optional(),
    })
    .optional(),
});
export type ConditionalAmendRequest = z.infer<typeof conditionalAmendRequest>;

export const conditionalOrderView = z.object({
  id: z.uuid(),
  exchange: exchangeId,
  accountId: z.uuid(),
  simulated: z.boolean(),
  symbol: z.string(),
  marketType,
  groupId: z.uuid().optional(),
  sourceOrderId: z.uuid().optional(),
  scope: z.enum(['order', 'position']).optional(),
  planRequestId: z.uuid().optional(),
  planOrder: z
    .object({
      triggerPrice: decimal,
      triggerDirection: z.enum(['risesTo', 'fallsTo']).optional(),
      side: z.enum(['buy', 'sell']).optional(),
    })
    .optional(),
  kind: conditionalKind,
  status: conditionalStatus,
  positionSide: z.enum(['long', 'short']).optional(),
  trigger: conditionalTrigger.optional(),
  triggerAt: timestampMs.optional(),
  execution: conditionalExecution.optional(),
  quantity: decimal.optional(),
  entryOrder: z
    .object({
      priceOption: proPriceOption.optional(),
      customPrice: decimal.optional(),
      execution: z.enum(['limit', 'taker_limit']).optional(),
    })
    .optional(),
  expiresAt: timestampMs.optional(),
  createdAt: timestampMs,
  error: z.string().optional(),
  revision: z.number().int().optional(),
  amendedAt: timestampMs.optional(),
  trailing: conditionalTrailing.optional(),
  trailingExtreme: decimal.optional(),
  baseQty: decimal.optional(),
  sourceFilledQty: decimal.optional(),
  closedQty: decimal.optional(),
  groupClosedQty: decimal.optional(),
  effectiveTriggerPrice: decimal.optional(),
  breakevenFloorPrice: decimal.optional(),
  userTriggerPrice: decimal.optional(),
  breakevenAfterTp: z.boolean().optional(),
  breakevenMode: z.literal('ladder').optional(),
  ladderRungApplied: z.number().int().positive().optional(),
  ladderRungs: z
    .array(z.object({ price: decimal, filled: z.boolean() }))
    .optional(),
  ladderAnchorPrice: decimal.optional(),
  role: z.literal('breakevenBackstop').optional(),
  backstopRetired: z.literal(true).optional(),
  breakevenTpFilled: z.literal(true).optional(),
});
export type ConditionalOrderView = z.infer<typeof conditionalOrderView>;
