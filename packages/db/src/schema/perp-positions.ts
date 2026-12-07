import type {
  Position,
  PositionTpslLeg,
  TriggeredTpslOrder,
} from '@hoko/schemas';
import { jsonb, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { exchangeAccounts } from './exchange-accounts';
import { exchangeIdEnum, hoko } from './hoko';
import { users } from './users';

export const perpPositions = hoko.table(
  'perp_positions',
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
    marginMode: text('margin_mode', { enum: ['cross', 'isolated'] })
      .notNull()
      .default('cross'),
    data: jsonb('data').$type<Position>().notNull(),
    tpsl: jsonb('tpsl').$type<PositionTpslLeg[]>(),
    triggeredTpsl: jsonb('triggered_tpsl').$type<TriggeredTpslOrder[]>(),
    syncedAt: timestamp('synced_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('perp_positions_account_symbol_side_mode_idx').on(
      t.exchangeAccountId,
      t.symbol,
      t.side,
      t.marginMode,
    ),
  ],
);
