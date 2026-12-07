import {
  boolean,
  integer,
  jsonb,
  numeric,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { exchangeAccounts } from './exchange-accounts';
import { exchangeIdEnum, hoko } from './hoko';
import { users } from './users';

export const traders = hoko.table('traders', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id),
  displayName: text('display_name').notNull(),
  sourceExchange: exchangeIdEnum('source_exchange').notNull(),
  sourceExchangeAccountId: uuid('source_exchange_account_id')
    .notNull()
    .references(() => exchangeAccounts.id),
  profitShareBps: integer('profit_share_bps').notNull().default(0),
  stats: jsonb('stats'),
  status: text('status', { enum: ['active', 'paused', 'delisted'] })
    .notNull()
    .default('active'),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const copyFollows = hoko.table('copy_follows', {
  id: uuid('id').primaryKey().defaultRandom(),
  followerUserId: uuid('follower_user_id')
    .notNull()
    .references(() => users.id),
  traderId: uuid('trader_id')
    .notNull()
    .references(() => traders.id),
  exchangeAccountId: uuid('exchange_account_id')
    .notNull()
    .references(() => exchangeAccounts.id),
  mode: text('mode', { enum: ['native', 'synced'] }).notNull(),
  sizingMode: text('sizing_mode', {
    enum: ['fixed_amount', 'ratio'],
  }).notNull(),
  amount: numeric('amount'),
  ratio: numeric('ratio'),
  maxLossPerTrade: numeric('max_loss_per_trade'),
  maxDailyLoss: numeric('max_daily_loss'),
  autoStopLoss: boolean('auto_stop_loss').notNull().default(true),
  status: text('status', { enum: ['active', 'paused', 'terminated'] })
    .notNull()
    .default('active'),
  consecutiveFailures: integer('consecutive_failures').notNull().default(0),
  maxConsecutiveFailures: integer('max_consecutive_failures')
    .notNull()
    .default(3),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const copyExecutions = hoko.table('copy_executions', {
  id: uuid('id').primaryKey().defaultRandom(),
  followId: uuid('follow_id')
    .notNull()
    .references(() => copyFollows.id),
  leaderFillId: text('leader_fill_id').notNull(),
  symbol: text('symbol').notNull(),
  status: text('status', { enum: ['executed', 'failed', 'skipped'] }).notNull(),
  failReason: text('fail_reason'),
  executedOrderId: uuid('executed_order_id'),
  executedPrice: numeric('executed_price'),
  fee: numeric('fee'),
  pnl: numeric('pnl'),
  ts: timestamp('ts', { withTimezone: true }).notNull().defaultNow(),
});
