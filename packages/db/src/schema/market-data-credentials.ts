import type {
  MarketDataEntitlements,
  MarketDataProvider,
  MarketDataRouting,
} from '@hoko/schemas';
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  jsonb,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { hoko } from './hoko';
import { users } from './users';

export const marketDataCredentials = hoko.table(
  'market_data_credentials',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    provider: text('provider').$type<MarketDataProvider>().notNull(),

    credentialsCiphertext: text('credentials_ciphertext').notNull(),
    dekCiphertext: text('dek_ciphertext').notNull(),
    kmsKeyId: text('kms_key_id').notNull(),

    keyHint: text('key_hint').notNull(),
    verifiedAt: timestamp('verified_at', { withTimezone: true }).notNull(),
    entitlements: jsonb('entitlements')
      .$type<MarketDataEntitlements>()
      .notNull()
      .default({}),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('market_data_credentials_user_provider_uq').on(
      t.userId,
      t.provider,
    ),
    check(
      'market_data_credentials_provider_ck',
      sql`${t.provider} in ('alpaca', 'massive')`,
    ),
  ],
);

export const marketDataSettings = hoko.table('market_data_settings', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  routing: jsonb('routing').$type<MarketDataRouting>().notNull().default({}),
  yahooEnabled: boolean('yahoo_enabled').notNull().default(false),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});
