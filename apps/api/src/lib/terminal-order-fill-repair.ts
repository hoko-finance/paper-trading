import { schema } from '@hoko/db';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from './db';
import { notifyOrderFill } from './notify-events';

const { conditionalOrders, fills, orders } = schema;

type OrderStatus = (typeof orders.$inferSelect)['status'];

const REPAIRABLE_STATUSES = ['canceled', 'expired'] as const;

export interface TerminalFillRepair {
  filledQuantity: string;
  avgFillPrice: string | null;
  status: OrderStatus;
}

export function planTerminalFillRepair(
  row: { status: OrderStatus; quantity: string; filledQuantity: string },
  agg: { fillQty: string; fillAvgPx: string | null },
): TerminalFillRepair | null {
  if (!(REPAIRABLE_STATUSES as readonly string[]).includes(row.status)) {
    return null;
  }
  const fillQty = Number(agg.fillQty);
  if (!(fillQty > Number(row.filledQuantity))) return null;
  return {
    filledQuantity: agg.fillQty,
    avgFillPrice: agg.fillAvgPx,
    status: fillQty >= Number(row.quantity) ? 'filled' : row.status,
  };
}

export async function repairTerminalOrdersFromFills(
  orderIds: readonly string[],
): Promise<void> {
  const ids = [...new Set(orderIds)];
  if (ids.length === 0) return;
  try {
    const rows = await db.query.orders.findMany({
      where: and(
        inArray(orders.id, ids),
        inArray(orders.status, [...REPAIRABLE_STATUSES]),
      ),
    });
    if (rows.length === 0) return;
    const aggs = await db
      .select({
        orderId: fills.orderId,
        fillQty: sql<string>`sum(${fills.quantity})::text`,
        fillAvgPx: sql<
          string | null
        >`(sum(${fills.price} * ${fills.quantity}) / nullif(sum(${fills.quantity}), 0))::text`,
      })
      .from(fills)
      .where(
        inArray(
          fills.orderId,
          rows.map((r) => r.id),
        ),
      )
      .groupBy(fills.orderId);
    const byId = new Map(aggs.map((a) => [a.orderId, a]));

    for (const row of rows) {
      const agg = byId.get(row.id);
      if (!agg) continue;
      const fix = planTerminalFillRepair(row, agg);
      if (!fix) continue;
      const updated = await db
        .update(orders)
        .set({ ...fix, updatedAt: new Date() })
        .where(
          and(
            eq(orders.id, row.id),
            eq(orders.status, row.status),
            eq(orders.filledQuantity, row.filledQuantity),
          ),
        )
        .returning({ id: orders.id });
      if (updated.length === 0) continue;
      console.warn(
        `[fill-repair] terminal order corrected from fills order=${row.id} exOrdId=${row.exchangeOrderId ?? '-'} ${row.status}/${row.filledQuantity} → ${fix.status}/${fix.filledQuantity}`,
      );
      await notifyOrderFill(row, fix).catch(() => {});

      const revived = await db
        .update(conditionalOrders)
        .set({
          status: 'pending',
          error: null,
          revision: sql`${conditionalOrders.revision} + 1`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(conditionalOrders.sourceOrderId, row.id),
            eq(conditionalOrders.status, 'canceled'),
            eq(conditionalOrders.error, 'source_unfilled'),
          ),
        )
        .returning({ id: conditionalOrders.id });
      if (revived.length > 0) {
        console.warn(
          `[fill-repair] revived ${revived.length} protective leg(s) of order=${row.id}: ${revived.map((r) => r.id).join(',')}`,
        );
      }
    }
  } catch (e) {
    console.warn(
      `[fill-repair] failed orders=${ids.length}: ${e instanceof Error ? e.message : e}`,
    );
  }
}
