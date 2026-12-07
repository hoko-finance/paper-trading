import { schema } from '@hoko/db';
import { and, count, eq, ne, notInArray, sql } from 'drizzle-orm';
import type { db } from './db';

const { exchangeAccounts } = schema;

type Conn = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];
type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export async function lockUserBinding(tx: DbTx, userId: string): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`exchange-accounts:bind:${userId}`}, 0))`,
  );
}

export async function countBoundAccounts(
  conn: Conn,
  args: {
    userId: string;
    exchange: string;
    excludeIds?: readonly (string | undefined)[];
  },
): Promise<{ sameExchange: number; total: number }> {
  const exclude = (args.excludeIds ?? []).filter(
    (id): id is string => id !== undefined,
  );
  const rows = await conn
    .select({ exchange: exchangeAccounts.exchange, n: count() })
    .from(exchangeAccounts)
    .where(
      and(
        eq(exchangeAccounts.userId, args.userId),
        ne(exchangeAccounts.status, 'unbound'),
        ...(exclude.length ? [notInArray(exchangeAccounts.id, exclude)] : []),
      ),
    )
    .groupBy(exchangeAccounts.exchange);
  return {
    sameExchange: rows.find((r) => r.exchange === args.exchange)?.n ?? 0,
    total: rows.reduce((s, r) => s + r.n, 0),
  };
}
