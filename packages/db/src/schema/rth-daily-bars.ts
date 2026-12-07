import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  numeric,
  primaryKey,
  smallint,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';
import { hoko } from './hoko';

export const rthDailyBars = hoko.table(
  'rth_daily_bars',
  {
    exchange: text('exchange').notNull(),
    env: text('env').notNull(),
    symbol: text('symbol').notNull(),
    priceType: text('price_type').notNull(),
    specId: text('spec_id').notNull(),
    day: date('day', { mode: 'string' }).notNull(),
    openTime: timestamp('open_time', {
      withTimezone: true,
      mode: 'date',
    }).notNull(),
    open: numeric('open'),
    high: numeric('high'),
    low: numeric('low'),
    close: numeric('close'),
    volume: numeric('volume'),
    empty: boolean('empty').notNull().default(false),
    spans: text('spans').notNull(),
    version: smallint('version').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({
      name: 'rth_daily_bars_pk',
      columns: [t.exchange, t.env, t.symbol, t.priceType, t.specId, t.day],
    }),
    check(
      'rth_daily_bars_ohlc_chk',
      sql`(${t.empty} and ${t.open} is null and ${t.close} is null) or (not ${t.empty} and ${t.open} is not null and ${t.high} is not null and ${t.low} is not null and ${t.close} is not null and ${t.volume} is not null)`,
    ),
  ],
);

export const rthDailySeries = hoko.table(
  'rth_daily_series',
  {
    exchange: text('exchange').notNull(),
    env: text('env').notNull(),
    symbol: text('symbol').notNull(),
    priceType: text('price_type').notNull(),
    specId: text('spec_id').notNull(),
    genesisAt: timestamp('genesis_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({
      name: 'rth_daily_series_pk',
      columns: [t.exchange, t.env, t.symbol, t.priceType, t.specId],
    }),
  ],
);
