import { type AnyPgColumn, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { hoko } from './hoko';
import { usersCloudColumns } from './users-cloud-columns';

export const users = hoko.table('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  privyDid: text('privy_did').notNull().unique(),
  email: text('email'),
  ...usersCloudColumns((): AnyPgColumn => users.id),
  termsVersion: text('terms_version'),
  termsAcceptedAt: timestamp('terms_accepted_at', { withTimezone: true }),
  lang: text('lang'),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});
