import type {
  ConditionalSpec,
  ConditionalSpecHistoryEntry,
  ConditionalState,
} from '@hoko/schemas';
import { sql } from 'drizzle-orm';
import {
  foreignKey,
  index,
  integer,
  jsonb,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { exchangeAccounts } from './exchange-accounts';
import {
  conditionalKindEnum,
  conditionalStatusEnum,
  exchangeIdEnum,
  hoko,
  marketTypeEnum,
} from './hoko';
import { orders } from './orders';
import { perpPlanOrderRequests } from './perp-plan-orders';
import { users } from './users';

export const conditionalOrders = hoko.table(
  'conditional_orders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    exchangeAccountId: uuid('exchange_account_id')
      .notNull()
      .references(() => exchangeAccounts.id),
    exchange: exchangeIdEnum('exchange').notNull(),
    marketType: marketTypeEnum('market_type').notNull(),
    symbol: text('symbol').notNull(),
    kind: conditionalKindEnum('kind').notNull(),
    status: conditionalStatusEnum('status').notNull().default('pending'),
    sourceOrderId: uuid('source_order_id').references(() => orders.id),
    planRequestId: uuid('plan_request_id'),
    groupId: uuid('group_id'),
    clientOrderId: text('client_order_id').notNull().unique(),
    spec: jsonb('spec').$type<ConditionalSpec>().notNull(),
    state: jsonb('state').$type<ConditionalState>(),
    triggerAt: timestamp('trigger_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    triggeredOrderId: uuid('triggered_order_id').references(() => orders.id),
    clientRef: text('client_ref'),
    requestDigest: text('request_digest'),
    revision: integer('revision').notNull().default(0),
    amendedAt: timestamp('amended_at', { withTimezone: true }),
    specHistory: jsonb('spec_history').$type<ConditionalSpecHistoryEntry[]>(),
    error: text('error'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('conditional_orders_status_idx').on(t.status),
    index('conditional_orders_source_order_idx').on(t.sourceOrderId),
    foreignKey({
      columns: [t.planRequestId],
      foreignColumns: [perpPlanOrderRequests.id],
      name: 'conditional_orders_plan_request_fk',
    }),
    index('conditional_orders_plan_request_idx')
      .on(t.planRequestId)
      .where(sql`${t.planRequestId} is not null`),
    uniqueIndex('conditional_orders_client_ref_uq')
      .on(t.clientRef)
      .where(sql`${t.clientRef} is not null`),
    uniqueIndex('conditional_orders_group_kind_uq')
      .on(t.groupId, t.kind)
      .where(sql`${t.kind} in ('entry','timed_close')`),
  ],
);
