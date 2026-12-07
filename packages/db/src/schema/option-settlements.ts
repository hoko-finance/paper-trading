import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  jsonb,
  numeric,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { exchangeAccounts } from './exchange-accounts';
import { exchangeIdEnum, hoko } from './hoko';
import { users } from './users';

export const optionSettlements = hoko.table(
  'option_settlements',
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
    symbol: text('symbol').notNull(),
    side: text('side', { enum: ['long', 'short'] }),
    quantity: numeric('quantity'),
    settlementPrice: numeric('settlement_price'),
    indexPrice: numeric('index_price'),
    pnl: numeric('pnl').notNull(),
    pnlCurrency: text('pnl_currency').notNull(),
    exchangeRecordId: text('exchange_record_id').notNull(),
    settledAt: timestamp('settled_at', { withTimezone: true }).notNull(),
    raw: jsonb('raw'),
    lotStatus: text('lot_status', { enum: ['applied', 'skipped'] }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    check(
      'option_settlements_lot_status_chk',
      sql`${t.lotStatus} is null or ${t.lotStatus} in ('applied','skipped')`,
    ),
    uniqueIndex('option_settlements_account_record_uq').on(
      t.exchangeAccountId,
      t.exchangeRecordId,
    ),
    index('option_settlements_user_settled_idx').on(
      t.userId,
      t.settledAt.desc(),
      t.id.desc(),
    ),
  ],
);
