import { z } from 'zod';
import { decimal, timestampMs } from './common';
import { instrumentRef } from './exchange';

export const orderStatus = z.enum([
  'pending',
  'open',
  'partiallyFilled',
  'filled',
  'canceled',
  'rejected',
  'expired',
]);
export type OrderStatus = z.infer<typeof orderStatus>;

export const normalizedRejectReason = z.enum([
  'INSUFFICIENT_BALANCE',
  'MIN_SIZE_NOT_MET',
  'MAX_SIZE_EXCEEDED',
  'QTY_NOT_REPRESENTABLE',
  'PRICE_OUT_OF_RANGE',
  'LEVERAGE_EXCEEDED',
  'REDUCE_ONLY_CONFLICT',
  'REDUCE_ONLY_UNSUPPORTED',
  'INSTRUMENT_SUSPENDED',
  'INSTRUMENT_NOT_FOUND',
  'INVERSE_NOT_SUPPORTED',
  'DUPLICATE_CLIENT_ORDER_ID',
  'ACCOUNT_MODE_UNSUPPORTED',
  'PLAN_MARGIN_MODE_UNSUPPORTED',
  'AMEND_NO_CHANGE',
  'ACCOUNT_MODE_SWITCH_REQUIRES_CLEANUP',
  'ACCOUNT_MODE_SWITCH_NOT_ELIGIBLE',
  'TRIGGER_PRICE_INVALID',
  'OPTION_TRADING_NOT_ACTIVATED',
  'POSITION_NOT_FOUND',
  'MARGIN_ADJUST_EXCEEDED',
  'MARGIN_ADJUST_BLOCKED_BY_ORDERS',
  'UNKNOWN',
]);
export type NormalizedRejectReason = z.infer<typeof normalizedRejectReason>;

export const execKind = z.enum([
  'normal',
  'trigger',
  'liquidation',
  'adl',
  'delivery',
]);
export type ExecKind = z.infer<typeof execKind>;

export const positionEffect = z.enum(['open', 'close']);
export type PositionEffect = z.infer<typeof positionEffect>;

export const order = z.object({
  ref: instrumentRef,
  orderId: z.string(),
  clientOrderId: z.string(),
  side: z.enum(['buy', 'sell']),
  type: z.enum(['market', 'limit']),
  price: decimal.optional(),
  quantity: decimal,
  filledQuantity: decimal,
  avgFillPrice: decimal.optional(),
  status: orderStatus,
  rejectReason: normalizedRejectReason.optional(),
  reduceOnly: z.boolean(),
  marginMode: z.enum(['cross', 'isolated']).optional(),
  createdTs: timestampMs,
  updatedTs: timestampMs,
  algoClientOrderId: z.string().optional(),
  kind: execKind.optional(),
  triggerLeg: z.enum(['tp', 'sl']).optional(),
});
export type Order = z.infer<typeof order>;

export const fill = z.object({
  ref: instrumentRef,
  fillId: z.string(),
  orderId: z.string(),
  clientOrderId: z.string().optional(),
  side: z.enum(['buy', 'sell']),
  price: decimal,
  quantity: decimal,
  fee: decimal,
  feeCurrency: z.string(),
  liquidity: z.enum(['maker', 'taker']),
  ts: timestampMs,
  kind: execKind.optional(),
  effect: positionEffect.optional(),
  realizedPnl: decimal.optional(),
  realizedPnlCurrency: z.string().optional(),
  indexPrice: decimal.optional(),
});
export type Fill = z.infer<typeof fill>;
