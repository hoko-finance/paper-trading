import type { Position } from '@hoko/schemas';
import { jsonb, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { exchangeAccounts } from './exchange-accounts';
import { exchangeIdEnum, hoko } from './hoko';
import { users } from './users';

export const optionPositions = hoko.table(
  'option_positions',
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
    side: text('side', { enum: ['long', 'short'] }).notNull(),
    data: jsonb('data').$type<Position>().notNull(),
    syncedAt: timestamp('synced_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('option_positions_account_symbol_side_idx').on(
      t.exchangeAccountId,
      t.symbol,
      t.side,
    ),
  ],
);
