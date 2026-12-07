import { sql } from 'drizzle-orm';
import {
  check,
  integer,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { hoko } from './hoko';
import { users } from './users';

export const watchlistItems = hoko.table(
  'watchlist_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    scope: text('scope').notNull(),
    symbol: text('symbol').notNull(),
    sortKey: integer('sort_key'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('watchlist_items_user_scope_symbol_uq').on(
      t.userId,
      t.scope,
      t.symbol,
    ),
    check('watchlist_items_scope_chk', sql`${t.scope} in ('perp')`),
  ],
);
