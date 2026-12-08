import type { PriceAlert } from '@hoko/schemas';
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { hoko } from './hoko';
import { users } from './users';

export const priceAlerts = hoko.table(
  'price_alerts',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    exchange: text('exchange').notNull(),
    env: text('env').notNull(),
    symbol: text('symbol').notNull(),
    status: text('status').notNull(),
    doc: jsonb('doc').$type<PriceAlert>().notNull(),
    revision: integer('revision').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('price_alerts_user_idx').on(t.userId),
    index('price_alerts_status_idx').on(t.status),
    check('price_alerts_env_chk', sql`${t.env} in ('live', 'demo')`),
    check(
      'price_alerts_status_chk',
      sql`${t.status} in ('active', 'paused', 'triggered', 'expired')`,
    ),
  ],
);

export const priceAlertFirings = hoko.table(
  'price_alert_firings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    alertId: uuid('alert_id').notNull(),
    firedAt: timestamp('fired_at', {
      withTimezone: true,
      precision: 3,
    }).notNull(),
    exchange: text('exchange').notNull(),
    env: text('env').notNull(),
    symbol: text('symbol').notNull(),
    price: doublePrecision('price').notNull(),
    level: doublePrecision('level').notNull(),
    direction: text('direction').notNull(),
    late: boolean('late').notNull().default(false),
  },
  (t) => [
    index('price_alert_firings_user_fired_idx').on(t.userId, t.firedAt),
    check(
      'price_alert_firings_direction_chk',
      sql`${t.direction} in ('up', 'down')`,
    ),
  ],
);
