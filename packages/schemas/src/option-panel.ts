import { z } from 'zod';
import { position } from './account';
import { decimal, timestampMs } from './common';
import { conditionalStatus } from './conditional-order';
import { tpslRule } from './tpsl-template';
import { positionNoteFields } from './trade-note';

export const optionPanelTpslLeg = z.object({
  conditionalOrderId: z.uuid(),
  kind: z.enum(['tp', 'sl']),
  status: conditionalStatus,
  triggerPrice: decimal.optional(),
  stageIndex: z.number().int().nonnegative().optional(),
  ratioPct: decimal.optional(),
  revision: z.number().int(),
  inFlightChild: z.boolean().optional(),
  role: z.literal('breakevenBackstop').optional(),
});
export type OptionPanelTpslLeg = z.infer<typeof optionPanelTpslLeg>;

export const optionPanelTpslSummary = z.object({
  templateId: z.uuid().optional(),
  templateName: z.string().optional(),
  templateAdhoc: z.literal(true).optional(),
  templateVersion: z.number().int().optional(),
  custom: z.boolean().optional(),
  legs: z.array(optionPanelTpslLeg),
  exchangeAttached: z.boolean().optional(),
  canceled: z.boolean().optional(),
  amended: z.boolean().optional(),
  currentRules: z
    .object({
      takeProfit: tpslRule.optional(),
      stopLoss: tpslRule.optional(),
      breakevenAfterTp: z.boolean(),
    })
    .optional(),
});
export type OptionPanelTpslSummary = z.infer<typeof optionPanelTpslSummary>;

export const positionProtection = z.enum(['full', 'partial', 'none']);
export type PositionProtection = z.infer<typeof positionProtection>;

export const positionPartialReason = z.enum([
  'order_gaps',
  'within_order_partial',
]);

const legCoverage = z.object({
  baseQty: decimal,
  contracts: decimal.optional(),
});

export const positionCoverage = z.object({
  coveredBaseQty: decimal,
  totalBaseQty: decimal,
  coveredContracts: decimal.optional(),
  totalContracts: decimal.optional(),
  tp: legCoverage.optional(),
  sl: legCoverage.optional(),
  foreignPosition: z.boolean().optional(),
  orders: z
    .array(
      z.object({
        localOrderId: z.uuid(),
        filledBaseQty: decimal,
        anchorPremium: decimal.optional(),
        covered: z.boolean(),
        exchangeAttached: z.boolean().optional(),
        tpsl: optionPanelTpslSummary.optional(),
      }),
    )
    .optional(),
});
export type PositionCoverage = z.infer<typeof positionCoverage>;

export const optionPanelPosition = position.extend({
  accountId: z.uuid(),
  protection: positionProtection,
  partialReasons: z.array(positionPartialReason).optional(),
  coverage: positionCoverage.optional(),
  simulated: z.boolean(),
  ...positionNoteFields,
});
export type OptionPanelPosition = z.infer<typeof optionPanelPosition>;

export const tpslCancelResult = z.object({
  canceled: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
  inFlight: z.array(
    z.object({
      conditionalOrderId: z.uuid(),
      localOrderId: z.uuid(),
      symbol: z.string(),
      exchangeOrderId: z.string().optional(),
      price: decimal.optional(),
      quantity: decimal,
    }),
  ),
  canceledChildren: z.number().int().nonnegative().optional(),
  at: timestampMs,
});
export type TpslCancelResult = z.infer<typeof tpslCancelResult>;
