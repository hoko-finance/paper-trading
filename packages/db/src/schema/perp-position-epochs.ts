import { sql } from 'drizzle-orm';
import { boolean, check, text, timestamp } from 'drizzle-orm/pg-core';
import { hoko } from './hoko';

export const perpPositionEpochs = hoko.table(
  'perp_position_epochs',
  {
    positionKey: text('position_key').primaryKey(),
    epoch: timestamp('epoch', { withTimezone: true, precision: 3 }).notNull(),
    held: boolean('held').notNull().default(true),
    origin: text('origin', { enum: ['hoko', 'external', 'legacy'] }).notNull(),
    anchorThreadKey: text('anchor_thread_key'),
  },
  (t) => [
    check(
      'perp_position_epochs_origin_chk',
      sql`${t.origin} in ('hoko','external','legacy')`,
    ),
    check(
      'perp_position_epochs_anchor_chk',
      sql`${t.origin} <> 'hoko' or ${t.anchorThreadKey} is not null`,
    ),
  ],
);
