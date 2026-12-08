import type { TradePlaybookDoc } from '@hoko/schemas';
import { index, jsonb, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { hoko } from './hoko';
import { users } from './users';

export const tradePlaybooks = hoko.table(
  'trade_playbooks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    title: text('title').notNull(),
    body: jsonb('body').$type<TradePlaybookDoc>().notNull(),
    plain: text('plain').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
  },
  (t) => [index('trade_playbooks_user_updated_idx').on(t.userId, t.updatedAt)],
);
