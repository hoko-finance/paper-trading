import { schema } from '@hoko/db';
import { and, inArray, type SQL } from 'drizzle-orm';
import { db } from './db';
import { type FillProgress, notifyInlineFill } from './notify-events';

const { orders } = schema;

export async function settleOrdersWithFillNotify(
  target: SQL | undefined,
  set: Partial<typeof orders.$inferInsert>,
  next: FillProgress,
): Promise<void> {
  const before = await db.select().from(orders).where(target);
  if (before.length === 0) return;
  const updated = await db
    .update(orders)
    .set(set)
    .where(
      and(
        target,
        inArray(
          orders.id,
          before.map((r) => r.id),
        ),
      ),
    )
    .returning({ id: orders.id });
  const advanced = new Set(updated.map((r) => r.id));
  for (const row of before) {
    if (advanced.has(row.id)) notifyInlineFill(row, next);
  }
}
