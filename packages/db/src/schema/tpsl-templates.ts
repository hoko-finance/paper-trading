import type { PerpTpslRule, TpslRule } from '@hoko/schemas';
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { hoko, templateModeEnum, templateScopeEnum } from './hoko';
import { users } from './users';

export const tpslTemplates = hoko.table(
  'tpsl_templates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    name: text('name').notNull(),
    scope: templateScopeEnum('scope').notNull(),
    mode: templateModeEnum('mode').notNull().default('all'),
    takeProfit: jsonb('take_profit').$type<TpslRule>(),
    stopLoss: jsonb('stop_loss').$type<TpslRule>(),
    rules: jsonb('rules').$type<PerpTpslRule[]>(),
    triggerPriceType: text('trigger_price_type'),
    tpTriggerPriceType: text('tp_trigger_price_type'),
    slTriggerPriceType: text('sl_trigger_price_type'),
    breakevenAfterTp: boolean('breakeven_after_tp').notNull().default(false),
    trailingStop: boolean('trailing_stop').notNull().default(false),
    laddered: boolean('laddered').notNull().default(false),
    selectedByDefault: boolean('selected_by_default').notNull().default(false),
    adhoc: boolean('adhoc').notNull().default(false),
    isDefault: boolean('is_default').notNull().default(false),
    version: integer('version').notNull().default(1),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('tpsl_templates_user_default_uq')
      .on(t.userId, t.scope)
      .where(sql`${t.isDefault} and ${t.deletedAt} is null`),
    index('tpsl_templates_user_adhoc_created_idx')
      .on(t.userId, t.adhoc, t.createdAt)
      .where(sql`${t.deletedAt} is null`),
    check(
      'tpsl_templates_trigger_price_type_chk',
      sql`${t.triggerPriceType} is null or ${t.triggerPriceType} in ('last','mark','index')`,
    ),
    check(
      'tpsl_templates_tp_trigger_price_type_chk',
      sql`${t.tpTriggerPriceType} is null or ${t.tpTriggerPriceType} in ('last','mark','index')`,
    ),
    check(
      'tpsl_templates_sl_trigger_price_type_chk',
      sql`${t.slTriggerPriceType} is null or ${t.slTriggerPriceType} in ('last','mark','index')`,
    ),
  ],
);
