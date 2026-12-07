import { sql } from 'drizzle-orm';
import {
  check,
  jsonb,
  primaryKey,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { hoko } from './hoko';
import { users } from './users';

export const chartStates = hoko.table(
  'chart_states',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    key: text('key').notNull(),
    value: jsonb('value').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ name: 'chart_states_pk', columns: [t.userId, t.key] }),
    check('chart_states_key_len_chk', sql`char_length(${t.key}) <= 128`),
  ],
);
