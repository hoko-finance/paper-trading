import type { TpslRule } from '@hoko/schemas';
import { sql } from 'drizzle-orm';
import {
  index,
  integer,
  jsonb,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { hoko } from './hoko';
import { orders } from './orders';
import { tpslTemplates } from './tpsl-templates';
import { users } from './users';

export const templatePropagations = hoko.table(
  'template_propagations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    templateId: uuid('template_id')
      .notNull()
      .references(() => tpslTemplates.id),
    fromVersion: integer('from_version').notNull(),
    toVersion: integer('to_version').notNull(),
    targetRules: jsonb('target_rules')
      .$type<{
        name: string;
        mode: 'novice' | 'pro' | 'all';
        scope: 'option' | 'perp';
        takeProfit?: TpslRule | null;
        stopLoss?: TpslRule | null;
        breakevenAfterTp: boolean;
      }>()
      .notNull(),
    status: text('status').notNull().default('pending'),
    leaseOwner: text('lease_owner'),
    leaseToken: text('lease_token'),
    leaseExpiresAt: timestamp('lease_expires_at', { withTimezone: true }),
    epoch: integer('epoch').notNull().default(0),
    attempt: integer('attempt').notNull().default(0),
    error: text('error'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('template_propagations_active_uq')
      .on(t.templateId)
      .where(sql`${t.status} in ('pending','running','partial')`),
    index('template_propagations_status_idx').on(t.status),
  ],
);

export const templatePropagationItems = hoko.table(
  'template_propagation_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    runId: uuid('run_id')
      .notNull()
      .references(() => templatePropagations.id),
    localOrderId: uuid('local_order_id')
      .notNull()
      .references(() => orders.id),
    status: text('status').notNull().default('pending'),
    frozenMode: text('frozen_mode').notNull(),
    fromVersion: integer('from_version').notNull(),
    fromRules: jsonb('from_rules'),
    sourceSpecHash: text('source_spec_hash'),
    skippedLegs:
      jsonb('skipped_legs').$type<
        { conditionalOrderId: string; reason: string }[]
      >(),
    error: text('error'),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('template_propagation_items_run_order_uq').on(
      t.runId,
      t.localOrderId,
    ),
    index('template_propagation_items_run_status_idx').on(t.runId, t.status),
  ],
);
