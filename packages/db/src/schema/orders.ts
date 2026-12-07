import type { OrderTpslSnapshot } from '@hoko/schemas';
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  numeric,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { exchangeAccounts } from './exchange-accounts';
import { exchangeIdEnum, hoko, marketTypeEnum, orderStatusEnum } from './hoko';
import { tpslTemplates } from './tpsl-templates';
import { users } from './users';

export const orders = hoko.table(
  'orders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    exchangeAccountId: uuid('exchange_account_id')
      .notNull()
      .references(() => exchangeAccounts.id),
    exchange: exchangeIdEnum('exchange').notNull(),
    simulated: boolean('simulated').notNull().default(false),
    marketType: marketTypeEnum('market_type').notNull(),
    symbol: text('symbol').notNull(),
    exchangeOrderId: text('exchange_order_id'),
    clientOrderId: text('client_order_id').notNull().unique(),
    side: text('side', { enum: ['buy', 'sell'] }).notNull(),
    type: text('type', { enum: ['market', 'limit'] }).notNull(),
    price: numeric('price'),
    quantity: numeric('quantity').notNull(),
    filledQuantity: numeric('filled_quantity').notNull().default('0'),
    avgFillPrice: numeric('avg_fill_price'),
    status: orderStatusEnum('status').notNull().default('pending'),
    rejectReason: text('reject_reason'),
    reduceOnly: boolean('reduce_only').notNull().default(false),

    marginMode: text('margin_mode', { enum: ['cross', 'isolated'] }),
    leverage: integer('leverage'),

    templateId: uuid('template_id').references(() => tpslTemplates.id),
    templateVersion: integer('template_version'),
    tpsl: jsonb('tpsl').$type<OrderTpslSnapshot>(),

    matchRecordId: uuid('match_record_id'),
    ttlMinutes: integer('ttl_minutes'),

    raw: jsonb('raw'),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    exchangeCreatedAt: timestamp('exchange_created_at', { withTimezone: true }),

    timeInForce: text('time_in_force'),
    orderIntent: text('order_intent'),
    requestDigest: text('request_digest'),
    conditionalOrderId: uuid('conditional_order_id'),

    origin: text('origin', { enum: ['user', 'engine', 'exchange'] })
      .notNull()
      .default('user'),
    execKind: text('exec_kind'),
    parentOrderId: uuid('parent_order_id'),
    planRequestId: uuid('plan_request_id'),
  },
  (t) => [
    check(
      'orders_time_in_force_chk',
      sql`${t.timeInForce} is null or ${t.timeInForce} in ('gtc','ioc','fok','postOnly')`,
    ),
    check(
      'orders_order_intent_chk',
      sql`${t.orderIntent} is null or ${t.orderIntent} in ('limit','market')`,
    ),
    check(
      'orders_margin_mode_chk',
      sql`${t.marginMode} is null or ${t.marginMode} in ('cross','isolated')`,
    ),
    check(
      'orders_leverage_chk',
      sql`${t.leverage} is null or ${t.leverage} > 0`,
    ),
    check(
      'orders_origin_chk',
      sql`${t.origin} in ('user','engine','exchange')`,
    ),
    check(
      'orders_exec_kind_chk',
      sql`${t.execKind} is null or ${t.execKind} in ('normal','trigger','liquidation','adl','delivery')`,
    ),
    uniqueIndex('orders_plan_request_uq')
      .on(t.planRequestId)
      .where(sql`${t.planRequestId} is not null`),
    index('orders_parent_order_idx')
      .on(t.parentOrderId)
      .where(sql`${t.parentOrderId} is not null`),
    index('orders_conditional_order_idx')
      .on(t.conditionalOrderId)
      .where(sql`${t.conditionalOrderId} is not null`),
    index('orders_template_idx')
      .on(t.templateId)
      .where(sql`${t.templateId} is not null`),
    index('orders_account_market_status_idx').on(
      t.exchangeAccountId,
      t.marketType,
      t.status,
    ),
    index('orders_user_market_open_idx')
      .on(t.userId, t.marketType, t.createdAt.desc(), t.id.desc())
      .where(sql`${t.status} in ('pending','open','partiallyFilled')`),
    index('orders_user_market_created_idx').on(
      t.userId,
      t.marketType,
      t.createdAt.desc(),
      t.id.desc(),
    ),
    index('orders_user_created_idx').on(
      t.userId,
      t.createdAt.desc(),
      t.id.desc(),
    ),
    uniqueIndex('orders_match_record_pending_uq')
      .on(t.matchRecordId)
      .where(
        sql`${t.matchRecordId} is not null and ${t.status} not in ('rejected','canceled')`,
      ),
  ],
);

export const fills = hoko.table(
  'fills',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id').references(() => orders.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    exchangeAccountId: uuid('exchange_account_id')
      .notNull()
      .references(() => exchangeAccounts.id),
    exchange: exchangeIdEnum('exchange').notNull(),
    marketType: marketTypeEnum('market_type').notNull(),
    symbol: text('symbol').notNull(),
    side: text('side', { enum: ['buy', 'sell'] }).notNull(),
    simulated: boolean('simulated').notNull().default(false),
    exchangeFillId: text('exchange_fill_id').notNull(),
    exchangeOrderId: text('exchange_order_id'),
    price: numeric('price').notNull(),
    quantity: numeric('quantity').notNull(),
    fee: numeric('fee').notNull(),
    feeCurrency: text('fee_currency').notNull(),
    liquidity: text('liquidity', { enum: ['maker', 'taker'] }).notNull(),
    source: text('source', { enum: ['hoko', 'external'] })
      .notNull()
      .default('hoko'),
    reduceOnly: boolean('reduce_only'),
    marginMode: text('margin_mode', { enum: ['cross', 'isolated'] }),
    execKind: text('exec_kind'),
    positionEffect: text('position_effect'),
    exchangeRealizedPnl: numeric('exchange_realized_pnl'),
    exchangeRealizedPnlCcy: text('exchange_realized_pnl_ccy'),
    indexPrice: numeric('index_price'),
    ts: timestamp('ts', { withTimezone: true }).notNull(),
  },
  (t) => [
    uniqueIndex('fills_account_symbol_fill_uq').on(
      t.exchangeAccountId,
      t.symbol,
      t.exchangeFillId,
    ),
    index('fills_user_market_ts_idx').on(
      t.userId,
      t.marketType,
      t.ts.desc(),
      t.id.desc(),
    ),
    index('fills_user_ts_idx').on(t.userId, t.ts.desc(), t.id.desc()),
    index('fills_order_idx').on(t.orderId),
    index('fills_account_ts_idx').on(t.exchangeAccountId, t.ts, t.id),
    check(
      'fills_exec_kind_chk',
      sql`${t.execKind} is null or ${t.execKind} in ('normal','trigger','liquidation','adl','delivery')`,
    ),
    check(
      'fills_position_effect_chk',
      sql`${t.positionEffect} is null or ${t.positionEffect} in ('open','close')`,
    ),
    check(
      'fills_margin_mode_chk',
      sql`${t.marginMode} is null or ${t.marginMode} in ('cross','isolated')`,
    ),
  ],
);
