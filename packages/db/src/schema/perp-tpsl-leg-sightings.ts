import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { exchangeAccounts } from './exchange-accounts';
import { hoko } from './hoko';

export const perpTpslLegSightings = hoko.table(
  'perp_tpsl_leg_sightings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    exchangeAccountId: uuid('exchange_account_id').notNull(),
    symbol: text('symbol').notNull(),
    positionSide: text('position_side', { enum: ['long', 'short'] }).notNull(),
    leg: text('leg', { enum: ['takeProfit', 'stopLoss'] }).notNull(),
    exchangeOrderId: text('exchange_order_id').notNull(),
    triggerPrice: text('trigger_price').notNull(),
    orderPrice: text('order_price'),
    firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).notNull(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull(),
  },
  (t) => [
    foreignKey({
      columns: [t.exchangeAccountId],
      foreignColumns: [exchangeAccounts.id],
      name: 'perp_tpsl_leg_sightings_account_fk',
    }),
    check(
      'perp_tpsl_leg_sightings_leg_chk',
      sql`${t.leg} in ('takeProfit','stopLoss')`,
    ),
    check(
      'perp_tpsl_leg_sightings_side_chk',
      sql`${t.positionSide} in ('long','short')`,
    ),
    uniqueIndex('perp_tpsl_leg_sightings_uq').on(
      t.exchangeAccountId,
      t.symbol,
      t.positionSide,
      t.leg,
      t.exchangeOrderId,
      t.triggerPrice,
    ),
    index('perp_tpsl_leg_sightings_account_seen_idx').on(
      t.exchangeAccountId,
      t.lastSeenAt,
    ),
  ],
);
