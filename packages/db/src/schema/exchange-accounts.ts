import type { ApiKeyCheckResult } from '@hoko/schemas';
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  integer,
  jsonb,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  exchangeAccountsCloudColumns,
  exchangeAccountsCloudExtraConfig,
} from './exchange-accounts-cloud-columns';
import { exchangeIdEnum, hoko } from './hoko';
import { users } from './users';

export const exchangeAccounts = hoko.table(
  'exchange_accounts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    exchange: exchangeIdEnum('exchange').notNull(),
    label: text('label'),
    simulated: boolean('simulated').notNull().default(false),
    status: text('status', { enum: ['active', 'invalid', 'unbound'] })
      .notNull()
      .default('active'),

    credentialsCiphertext: text('credentials_ciphertext').notNull(),
    dekCiphertext: text('dek_ciphertext').notNull(),
    kmsKeyId: text('kms_key_id').notNull(),
    apiKeyMasked: text('api_key_masked'),

    lastCheck: jsonb('last_check').$type<ApiKeyCheckResult>(),
    exchangeAccountRef: text('exchange_account_ref'),
    ...exchangeAccountsCloudColumns,
    brokerAffiliation: text('broker_affiliation', {
      enum: ['self', 'other', 'none', 'unknown'],
    }),
    ipWhitelisted: boolean('ip_whitelisted'),

    optionsSyncedAt: timestamp('options_synced_at', { withTimezone: true }),
    perpsSyncedAt: timestamp('perps_synced_at', { withTimezone: true }),
    perpsPositionsSyncedAt: timestamp('perps_positions_synced_at', {
      withTimezone: true,
    }),
    perpsFillsCursorAt: timestamp('perps_fills_cursor_at', {
      withTimezone: true,
    }),
    optionsFillsCursorAt: timestamp('options_fills_cursor_at', {
      withTimezone: true,
    }),
    perpsOrdersCursorAt: timestamp('perps_orders_cursor_at', {
      withTimezone: true,
    }),
    optionsOrdersCursorAt: timestamp('options_orders_cursor_at', {
      withTimezone: true,
    }),
    lotsCursorTs: timestamp('lots_cursor_ts', {
      withTimezone: true,
      precision: 3,
    }),
    lotsCursorFillId: uuid('lots_cursor_fill_id'),

    fundingCoveredFrom: timestamp('funding_covered_from', {
      withTimezone: true,
      precision: 3,
    }),
    fundingCoveredTo: timestamp('funding_covered_to', {
      withTimezone: true,
      precision: 3,
    }),

    authFaultCode: text('auth_fault_code', {
      enum: ['invalid_key', 'ip_rejected'],
    }),
    authFaultSince: timestamp('auth_fault_since', { withTimezone: true }),
    authFaultLastAt: timestamp('auth_fault_last_at', { withTimezone: true }),
    authFaultCount: integer('auth_fault_count').notNull().default(0),
    authFaultNotice: text('auth_fault_notice', {
      enum: ['sent', 'suppressed'],
    }),

    perpPositionMode: text('perp_position_mode', {
      enum: ['one_way', 'hedge'],
    }),
    perpPositionModeSince: timestamp('perp_position_mode_since', {
      withTimezone: true,
    }),

    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    unboundAt: timestamp('unbound_at', { withTimezone: true }),
  },
  (t) => [
    check(
      'exchange_accounts_perp_position_mode_chk',
      sql`${t.perpPositionMode} is null or ${t.perpPositionMode} in ('one_way','hedge')`,
    ),
    ...exchangeAccountsCloudExtraConfig(t),
    uniqueIndex('exchange_accounts_user_account_active_uq')
      .on(t.userId, t.exchange, t.simulated, t.exchangeAccountRef)
      .where(sql`${t.status} <> 'unbound'`),
  ],
);
