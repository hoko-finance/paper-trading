import type { ApiKeyScope } from '@hoko/schemas';
import { index, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { hoko } from './hoko';
import { users } from './users';

export const oauthClients = hoko.table(
  'oauth_clients',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    clientId: text('client_id').notNull(),
    kind: text('kind').$type<'cimd' | 'dcr'>().notNull(),
    clientName: text('client_name').notNull(),
    clientUri: text('client_uri'),
    redirectUris: text('redirect_uris').array().notNull(),
    registeredIp: text('registered_ip'),
    registeredUserAgent: text('registered_user_agent'),
    metadataFetchedAt: timestamp('metadata_fetched_at', { withTimezone: true }),
    metadataExpiresAt: timestamp('metadata_expires_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [uniqueIndex('oauth_clients_client_id_uq').on(t.clientId)],
);

export const oauthAuthRequests = hoko.table(
  'oauth_auth_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    clientPk: uuid('client_pk')
      .notNull()
      .references(() => oauthClients.id, { onDelete: 'cascade' }),
    redirectUri: text('redirect_uri').notNull(),
    state: text('state'),
    codeChallenge: text('code_challenge').notNull(),
    resource: text('resource').notNull(),
    requestedScopes: text('requested_scopes').array().notNull(),
    status: text('status')
      .$type<'pending' | 'approved' | 'denied' | 'exchanged'>()
      .notNull(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
    grantedScopes: text('granted_scopes').array().$type<ApiKeyScope[]>(),
    codeHash: text('code_hash'),
    codeExpiresAt: timestamp('code_expires_at', { withTimezone: true }),
    grantId: uuid('grant_id').references(() => oauthGrants.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (t) => [
    uniqueIndex('oauth_auth_requests_code_hash_uq').on(t.codeHash),
    index('oauth_auth_requests_expires_idx').on(t.expiresAt),
  ],
);

export const oauthGrants = hoko.table(
  'oauth_grants',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    clientPk: uuid('client_pk')
      .notNull()
      .references(() => oauthClients.id, { onDelete: 'cascade' }),
    scopes: text('scopes').array().$type<ApiKeyScope[]>().notNull(),
    resource: text('resource').notNull(),
    redirectUri: text('redirect_uri').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revokedReason: text('revoked_reason').$type<
      'user' | 'refresh_reuse' | 'code_reuse' | 'client_revoke' | 'superseded'
    >(),
  },
  (t) => [index('oauth_grants_user_idx').on(t.userId)],
);

export const oauthTokens = hoko.table(
  'oauth_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    grantId: uuid('grant_id')
      .notNull()
      .references(() => oauthGrants.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<'access' | 'refresh'>().notNull(),
    tokenHash: text('token_hash').notNull(),
    scopes: text('scopes').array().$type<ApiKeyScope[]>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    rotatedAt: timestamp('rotated_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('oauth_tokens_token_hash_uq').on(t.tokenHash),
    index('oauth_tokens_grant_idx').on(t.grantId),
  ],
);
