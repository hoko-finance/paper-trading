import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  jsonb,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { exchangeAccounts } from './exchange-accounts';
import { exchangeIdEnum, hoko } from './hoko';
import { users } from './users';

export interface PerpTpslAmendmentLegState {
  triggerPrice: string;
  source: 'last' | 'mark' | 'index';
  execution: 'market' | 'limit';
  orderPrice?: string;
  quantity?: string;
}

export const perpTpslAmendments = hoko.table(
  'perp_tpsl_amendments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    exchangeAccountId: uuid('exchange_account_id').notNull(),
    exchange: exchangeIdEnum('exchange').notNull(),
    simulated: boolean('simulated').notNull().default(false),
    symbol: text('symbol').notNull(),
    positionSide: text('position_side', { enum: ['long', 'short'] }),
    target: text('target', {
      enum: ['position_leg', 'order_attached', 'plan_attached'],
    }).notNull(),
    exchangeOrderId: text('exchange_order_id').notNull(),
    localOrderId: uuid('local_order_id'),
    legClientOrderId: text('leg_client_order_id'),
    leg: text('leg', { enum: ['takeProfit', 'stopLoss'] }).notNull(),
    before: jsonb('before').$type<PerpTpslAmendmentLegState>(),
    after: jsonb('after').$type<PerpTpslAmendmentLegState>(),
    outcome: text('outcome', { enum: ['accepted', 'ack_unknown'] }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.exchangeAccountId],
      foreignColumns: [exchangeAccounts.id],
      name: 'perp_tpsl_amendments_account_fk',
    }),
    check(
      'perp_tpsl_amendments_target_chk',
      sql`${t.target} in ('position_leg','order_attached','plan_attached')`,
    ),
    check(
      'perp_tpsl_amendments_outcome_chk',
      sql`${t.outcome} in ('accepted','ack_unknown')`,
    ),
    check(
      'perp_tpsl_amendments_leg_chk',
      sql`${t.leg} in ('takeProfit','stopLoss')`,
    ),
    index('perp_tpsl_amendments_account_symbol_idx').on(
      t.exchangeAccountId,
      t.symbol,
      t.createdAt.desc(),
    ),
  ],
);
