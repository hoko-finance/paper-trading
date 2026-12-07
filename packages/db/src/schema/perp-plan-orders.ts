import type { PerpPlanOrder } from '@hoko/schemas';
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  jsonb,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { exchangeAccounts } from './exchange-accounts';
import { exchangeIdEnum, hoko } from './hoko';
import { users } from './users';

export const perpPlanOrderRequests = hoko.table(
  'perp_plan_order_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    exchangeAccountId: uuid('exchange_account_id')
      .notNull()
      .references(() => exchangeAccounts.id),
    exchange: exchangeIdEnum('exchange').notNull(),
    symbol: text('symbol').notNull(),
    clientOrderId: text('client_order_id').notNull().unique(),
    requestDigest: text('request_digest').notNull(),
    request: jsonb('request'),
    planOrderId: text('plan_order_id'),
    status: text('status', {
      enum: ['pending', 'placed', 'rejected', 'ack_unknown', 'triggered'],
    })
      .notNull()
      .default('pending'),
    result: jsonb('result'),
    error: text('error'),
    ocoGroupId: uuid('oco_group_id'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    check(
      'perp_plan_order_requests_status_chk',
      sql`${t.status} in ('pending','placed','rejected','ack_unknown','triggered')`,
    ),
    index('perp_plan_order_requests_unknown_idx')
      .on(t.exchangeAccountId, t.createdAt)
      .where(sql`${t.status} in ('pending','ack_unknown')`),
    index('perp_plan_order_requests_plan_order_id_idx')
      .on(t.userId, t.planOrderId)
      .where(sql`${t.planOrderId} is not null`),
    index('perp_plan_order_requests_oco_idx')
      .on(t.exchangeAccountId, t.ocoGroupId)
      .where(sql`${t.ocoGroupId} is not null`),
  ],
);

export const perpPlanOrders = hoko.table(
  'perp_plan_orders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    exchangeAccountId: uuid('exchange_account_id')
      .notNull()
      .references(() => exchangeAccounts.id),
    exchange: exchangeIdEnum('exchange').notNull(),
    symbol: text('symbol').notNull(),
    planOrderId: text('plan_order_id').notNull(),
    clientOrderId: text('client_order_id'),
    simulated: boolean('simulated').notNull().default(false),
    data: jsonb('data').$type<PerpPlanOrder>().notNull(),
    exchangeCreatedAt: timestamp('exchange_created_at', { withTimezone: true }),
    syncedAt: timestamp('synced_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('perp_plan_orders_account_plan_id_uq').on(
      t.exchangeAccountId,
      t.planOrderId,
    ),
    index('perp_plan_orders_user_created_idx').on(
      t.userId,
      t.exchangeCreatedAt.desc(),
      t.id.desc(),
    ),
  ],
);
