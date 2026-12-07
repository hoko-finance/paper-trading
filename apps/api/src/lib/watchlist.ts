import { schema } from '@hoko/db';
import { WATCHLIST_MAX } from '@hoko/schemas';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { db } from './db';

const { watchlistItems } = schema;

const WATCHLIST_SCOPE = 'perp';

type Conn = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

const mine = (userId: string) =>
  and(
    eq(watchlistItems.userId, userId),
    eq(watchlistItems.scope, WATCHLIST_SCOPE),
  );

export async function listWatchlist(
  userId: string,
  conn: Conn = db,
): Promise<string[]> {
  const rows = await conn
    .select({ symbol: watchlistItems.symbol })
    .from(watchlistItems)
    .where(mine(userId))
    .orderBy(
      sql`${watchlistItems.sortKey} asc nulls first`,
      desc(watchlistItems.createdAt),
      desc(watchlistItems.id),
    );
  return rows.map((r) => r.symbol);
}

export async function setWatchlistItem(
  userId: string,
  symbol: string,
  starred: boolean,
): Promise<{ ok: true } | { ok: false; error: 'watchlist_full' }> {
  if (!starred) {
    await db
      .delete(watchlistItems)
      .where(and(mine(userId), eq(watchlistItems.symbol, symbol)));
    return { ok: true };
  }
  return db.transaction(async (tx) => {
    const rows = await tx
      .select({ symbol: watchlistItems.symbol })
      .from(watchlistItems)
      .where(mine(userId))
      .for('update');
    if (rows.some((r) => r.symbol === symbol)) return { ok: true };
    if (rows.length >= WATCHLIST_MAX) {
      return { ok: false, error: 'watchlist_full' };
    }
    await tx
      .insert(watchlistItems)
      .values({
        userId,
        scope: WATCHLIST_SCOPE,
        symbol,
        sortKey: sql`(select coalesce(max(sort_key), -1) + 1
                        from ${watchlistItems}
                       where user_id = ${userId}
                         and scope = ${WATCHLIST_SCOPE})`,
      })
      .onConflictDoNothing({
        target: [
          watchlistItems.userId,
          watchlistItems.scope,
          watchlistItems.symbol,
        ],
      });
    return { ok: true };
  });
}

export async function reorderWatchlist(
  userId: string,
  symbols: readonly string[],
): Promise<
  | { ok: true; symbols: string[] }
  | { ok: false; error: 'watchlist_changed'; symbols: string[] }
> {
  return db.transaction(async (tx) => {
    const stored = await tx
      .select({ symbol: watchlistItems.symbol })
      .from(watchlistItems)
      .where(mine(userId))
      .orderBy(asc(watchlistItems.id))
      .for('update');
    const have = new Set(stored.map((r) => r.symbol));
    const same =
      have.size === symbols.length && symbols.every((s) => have.has(s));
    if (!same) {
      return {
        ok: false,
        error: 'watchlist_changed',
        symbols: await listWatchlist(userId, tx),
      };
    }
    if (symbols.length > 0) {
      const arr = sql`array[${sql.join(
        symbols.map((s) => sql`${s}`),
        sql`, `,
      )}]::text[]`;
      await tx.execute(sql`
        update ${watchlistItems} w
           set sort_key = v.ord - 1
          from unnest(${arr}) with ordinality as v(symbol, ord)
         where w.user_id = ${userId}
           and w.scope = ${WATCHLIST_SCOPE}
           and w.symbol = v.symbol`);
    }
    return { ok: true, symbols: await listWatchlist(userId, tx) };
  });
}
