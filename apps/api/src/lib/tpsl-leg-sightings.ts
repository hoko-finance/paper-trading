import { schema } from '@hoko/db';
import type { PositionTpslLeg } from '@hoko/schemas';
import { and, eq, lt, sql } from 'drizzle-orm';
import type { db } from './db';

const { perpTpslLegSightings } = schema;

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export const SIGHTING_RETENTION_MS = 30 * 86_400_000;

export async function recordTpslLegSightings(
  tx: Tx,
  accountId: string,
  byPosition: ReadonlyMap<string, readonly PositionTpslLeg[] | null>,
  seenAt: Date,
): Promise<void> {
  const rows: (typeof perpTpslLegSightings.$inferInsert)[] = [];
  const seen = new Set<string>();
  for (const [key, legs] of byPosition) {
    if (!legs?.length) continue;
    const cut = key.lastIndexOf('|');
    const symbol = key.slice(0, cut);
    const side = key.slice(cut + 1);
    if (side !== 'long' && side !== 'short') continue;
    for (const l of legs) {
      const uk = `${symbol}|${side}|${l.leg}|${l.orderId}|${l.triggerPrice}`;
      if (seen.has(uk)) continue;
      seen.add(uk);
      rows.push({
        exchangeAccountId: accountId,
        symbol,
        positionSide: side,
        leg: l.leg,
        exchangeOrderId: l.orderId,
        triggerPrice: l.triggerPrice,
        orderPrice: l.orderPrice ?? null,
        firstSeenAt: seenAt,
        lastSeenAt: seenAt,
      });
    }
  }
  if (rows.length) {
    await tx
      .insert(perpTpslLegSightings)
      .values(rows)
      .onConflictDoUpdate({
        target: [
          perpTpslLegSightings.exchangeAccountId,
          perpTpslLegSightings.symbol,
          perpTpslLegSightings.positionSide,
          perpTpslLegSightings.leg,
          perpTpslLegSightings.exchangeOrderId,
          perpTpslLegSightings.triggerPrice,
        ],
        set: {
          lastSeenAt: sql`excluded.last_seen_at`,
          orderPrice: sql`excluded.order_price`,
        },
      });
  }
  await tx
    .delete(perpTpslLegSightings)
    .where(
      and(
        eq(perpTpslLegSightings.exchangeAccountId, accountId),
        lt(
          perpTpslLegSightings.lastSeenAt,
          new Date(seenAt.getTime() - SIGHTING_RETENTION_MS),
        ),
      ),
    );
}
