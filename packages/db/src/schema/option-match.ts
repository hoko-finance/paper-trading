import type {
  MatchRejectionReason,
  NoviceMatchCard,
  NoviceMatchRequest,
} from '@hoko/schemas';
import { jsonb, numeric, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { hoko } from './hoko';
import { users } from './users';

export const optionMatchRecords = hoko.table('option_match_records', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id),
  request: jsonb('request').$type<NoviceMatchRequest>().notNull(),
  candidates: jsonb('candidates').notNull(),
  cards: jsonb('cards').$type<NoviceMatchCard[]>(),
  selected: jsonb('selected').$type<NoviceMatchCard>(),
  rejectionReason: text('rejection_reason').$type<MatchRejectionReason>(),
  scoringParams: jsonb('scoring_params').notNull(),
  impliedExpectedMovePct: numeric('implied_expected_move_pct'),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});
