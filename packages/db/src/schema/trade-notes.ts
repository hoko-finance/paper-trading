import type { TradeNoteDoc } from '@hoko/schemas';
import { sql } from 'drizzle-orm';
import {
  check,
  index,
  jsonb,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { hoko } from './hoko';
import { orders } from './orders';
import { perpPlanOrderRequests } from './perp-plan-orders';
import { positionLots } from './position-lots';
import { users } from './users';

export const tradeNotes = hoko.table(
  'trade_notes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    orderId: uuid('order_id')
      .unique('trade_notes_order_uq')
      .references(() => orders.id, { onDelete: 'cascade' }),
    planRequestId: uuid('plan_request_id')
      .unique('trade_notes_plan_request_uq')
      .references(() => perpPlanOrderRequests.id, { onDelete: 'cascade' }),
    anchorLotId: uuid('anchor_lot_id')
      .unique('trade_notes_anchor_lot_uq')
      .references(() => positionLots.id, { onDelete: 'cascade' }),
    body: jsonb('body').$type<TradeNoteDoc>().notNull(),
    plain: text('plain').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    check(
      'trade_notes_one_anchor_chk',
      sql`num_nonnulls(${t.orderId}, ${t.planRequestId}, ${t.anchorLotId}) = 1`,
    ),
    index('trade_notes_user_created_idx').on(
      t.userId,
      t.createdAt.desc(),
      t.id.desc(),
    ),
  ],
);
