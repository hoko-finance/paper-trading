import { pgSchema } from 'drizzle-orm/pg-core';

export const hoko = pgSchema('hoko');

export const exchangeIdEnum = hoko.enum('exchange_id', [
  'okx',
  'bitget',
  'binance',
  'bybit',
  'deribit',
  'hyperliquid',
]);

export const marketTypeEnum = hoko.enum('market_type', [
  'spot',
  'perp',
  'option',
]);

export const orderStatusEnum = hoko.enum('order_status', [
  'pending',
  'open',
  'partiallyFilled',
  'filled',
  'canceled',
  'rejected',
  'expired',
]);

export const templateScopeEnum = hoko.enum('template_scope', [
  'option',
  'perp',
]);
export const templateModeEnum = hoko.enum('template_mode', [
  'novice',
  'pro',
  'all',
]);

export const conditionalKindEnum = hoko.enum('conditional_kind', [
  'tp',
  'sl',
  'entry',
  'timed_close',
]);
export const conditionalStatusEnum = hoko.enum('conditional_status', [
  'pending',
  'active',
  'triggered',
  'done',
  'canceled',
  'failed',
  'expired',
]);

export const notificationCategoryEnum = hoko.enum('notification_category', [
  'fill',
  'tpsl',
  'expiry',
  'liq',
  'copy',
  'market',
  'commission',
  'account',
  'price',
]);
