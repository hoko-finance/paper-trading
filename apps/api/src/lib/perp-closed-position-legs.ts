import { schema } from '@hoko/db';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from './db';
import { forgetPositionless, positionlessConfirmed } from './perp-plan';

const { conditionalOrders } = schema;

export async function reapClosedPositionPlatformLegs(args: {
  accountId: string;
  positionQty: ReadonlyMap<string, number>;
  now?: number;
}): Promise<string[]> {
  const rows = await db.query.conditionalOrders.findMany({
    where: and(
      eq(conditionalOrders.exchangeAccountId, args.accountId),
      eq(conditionalOrders.marketType, 'perp'),
      inArray(conditionalOrders.kind, ['tp', 'sl']),
      eq(conditionalOrders.status, 'active'),
      sql`not exists (
        select 1 from hoko.orders o
         where o.id = ${conditionalOrders.sourceOrderId}
           and o.status in ('pending', 'open', 'partiallyFilled'))`,
    ),
    columns: { id: true, symbol: true, spec: true, revision: true },
  });
  if (!rows.length) return [];
  const candidates = rows.map((r) => ({
    id: r.id,
    symbol: r.symbol,
    revision: r.revision,
    positionSide:
      (r.spec as { positionSide?: 'long' | 'short' }).positionSide ?? 'long',
  }));
  const doomed = await positionlessConfirmed(
    candidates,
    args.positionQty,
    args.now ?? Date.now(),
  );
  const out: string[] = [];
  for (const c of doomed) {
    const [gone] = await db
      .update(conditionalOrders)
      .set({
        status: 'canceled',
        error: 'position_closed',
        revision: c.revision + 1,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(conditionalOrders.id, c.id),
          eq(conditionalOrders.revision, c.revision),
          eq(conditionalOrders.status, 'active'),
        ),
      )
      .returning({ id: conditionalOrders.id });
    if (gone) {
      out.push(gone.id);
      await forgetPositionless(c.id);
    }
  }
  if (out.length) {
    console.log(
      `[audit] perp tpsl legs canceled: position side gone account=${args.accountId} legs=${out.join(',')}`,
    );
  }
  return out;
}
