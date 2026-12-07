import { schema } from '@hoko/db';
import { and, count, eq, gte, isNull, sql } from 'drizzle-orm';
import type { db } from './db';

const { tpslTemplates } = schema;

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export const MAX_ADHOC_TEMPLATES_PER_24H = 200;

export function recentAdhocCountQuery(tx: Tx, userId: string) {
  return tx
    .select({ n: count() })
    .from(tpslTemplates)
    .where(
      and(
        eq(tpslTemplates.userId, userId),
        eq(tpslTemplates.adhoc, true),
        gte(tpslTemplates.createdAt, sql`now() - interval '24 hours'`),
        isNull(tpslTemplates.deletedAt),
      ),
    );
}

export async function adhocQuotaExhausted(
  tx: Tx,
  userId: string,
  limit: number = MAX_ADHOC_TEMPLATES_PER_24H,
): Promise<boolean> {
  const [row] = await recentAdhocCountQuery(tx, userId);
  return (row?.n ?? 0) >= limit;
}
