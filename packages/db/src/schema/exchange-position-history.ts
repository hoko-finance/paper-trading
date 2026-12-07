import {
  boolean,
  foreignKey,
  index,
  numeric,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { exchangeAccounts } from './exchange-accounts';
import { exchangeIdEnum, hoko } from './hoko';
import { users } from './users';

export const exchangePositionHistory = hoko.table(
  'exchange_position_history',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    exchangeAccountId: uuid('exchange_account_id').notNull(),
    exchange: exchangeIdEnum('exchange').notNull(),
    simulated: boolean('simulated').notNull().default(false),
    symbol: text('symbol').notNull(),
    recordKey: text('record_key').notNull(),
    side: text('side', { enum: ['long', 'short'] }).notNull(),
    marginMode: text('margin_mode', { enum: ['cross', 'isolated'] }).notNull(),
    closed: boolean('closed').notNull(),
    openedAt: timestamp('opened_at', { withTimezone: true }).notNull(),
    exchangeUpdatedAt: timestamp('exchange_updated_at', {
      withTimezone: true,
    }).notNull(),
    openQuantity: numeric('open_quantity'),
    closedQuantity: numeric('closed_quantity'),
    openAvgPrice: numeric('open_avg_price'),
    closeAvgPrice: numeric('close_avg_price'),
    pnl: numeric('pnl').notNull(),
    fee: numeric('fee').notNull(),
    funding: numeric('funding').notNull(),
    liquidationPenalty: numeric('liquidation_penalty'),
    netPnl: numeric('net_pnl'),
    currency: text('currency').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.exchangeAccountId],
      foreignColumns: [exchangeAccounts.id],
      name: 'exchange_position_history_account_fk',
    }),
    uniqueIndex('exchange_position_history_account_record_uq').on(
      t.exchangeAccountId,
      t.recordKey,
    ),
    index('exchange_position_history_pair_idx').on(
      t.exchangeAccountId,
      t.symbol,
      t.side,
      t.marginMode,
      t.openedAt,
    ),
  ],
);
