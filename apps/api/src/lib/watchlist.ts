import { schema } from '@hoko/db';
import {
  type PerpWatchlist,
  WATCHLIST_GROUPS_MAX,
  WATCHLIST_MAX,
  watchlistGroupNameKey,
  watchlistGroupNameProblem,
} from '@hoko/schemas';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { db } from './db';

const { watchlistItems, watchlistGroups } = schema;

const WATCHLIST_SCOPE = 'perp';

type Conn = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

const mine = (userId: string) =>
  and(
    eq(watchlistItems.userId, userId),
    eq(watchlistItems.scope, WATCHLIST_SCOPE),
  );

const myGroups = (userId: string) =>
  and(
    eq(watchlistGroups.userId, userId),
    eq(watchlistGroups.scope, WATCHLIST_SCOPE),
  );

async function lockUser(tx: Tx, userId: string): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`watchlist:${userId}`}, 0))`,
  );
}

export async function readWatchlist(
  userId: string,
  conn: Conn = db,
): Promise<PerpWatchlist> {
  const groups = await conn
    .select({ id: watchlistGroups.id, name: watchlistGroups.name })
    .from(watchlistGroups)
    .where(myGroups(userId))
    .orderBy(asc(watchlistGroups.sortKey), asc(watchlistGroups.createdAt));
  const rows = await conn
    .select({
      symbol: watchlistItems.symbol,
      groupId: watchlistItems.groupId,
    })
    .from(watchlistItems)
    .where(mine(userId))
    .orderBy(
      sql`${watchlistItems.sortKey} asc nulls first`,
      desc(watchlistItems.createdAt),
      desc(watchlistItems.id),
    );
  const rank = new Map(groups.map((g, i) => [g.id, i]));
  const bucket = (id: string | null) =>
    id !== null && rank.has(id) ? (rank.get(id) as number) : groups.length;
  const items = rows
    .map((r, i) => ({
      symbol: r.symbol,
      groupId: r.groupId !== null && rank.has(r.groupId) ? r.groupId : null,
      b: bucket(r.groupId),
      i,
    }))
    .sort((a, b) => a.b - b.b || a.i - b.i)
    .map(({ symbol, groupId }) => ({ symbol, groupId }));
  return { symbols: items.map((x) => x.symbol), items, groups };
}

export async function listWatchlist(
  userId: string,
  conn: Conn = db,
): Promise<string[]> {
  return (await readWatchlist(userId, conn)).symbols;
}

async function groupExists(
  tx: Tx,
  userId: string,
  groupId: string,
): Promise<boolean> {
  const [g] = await tx
    .select({ id: watchlistGroups.id })
    .from(watchlistGroups)
    .where(and(myGroups(userId), eq(watchlistGroups.id, groupId)));
  return g !== undefined;
}

const nextItemKey = (userId: string) =>
  sql`(select coalesce(max(sort_key), -1) + 1
         from ${watchlistItems}
        where user_id = ${userId}
          and scope = ${WATCHLIST_SCOPE})`;

export async function setWatchlistItem(
  userId: string,
  symbol: string,
  starred: boolean,
  groupId: string | null = null,
): Promise<
  | { ok: true }
  | { ok: false; error: 'watchlist_full' | 'watchlist_group_not_found' }
> {
  if (!starred) {
    await db
      .delete(watchlistItems)
      .where(and(mine(userId), eq(watchlistItems.symbol, symbol)));
    return { ok: true };
  }
  return db.transaction(async (tx) => {
    await lockUser(tx, userId);
    const rows = await tx
      .select({ symbol: watchlistItems.symbol })
      .from(watchlistItems)
      .where(mine(userId));
    if (rows.some((r) => r.symbol === symbol)) return { ok: true };
    if (rows.length >= WATCHLIST_MAX) {
      return { ok: false, error: 'watchlist_full' };
    }
    if (groupId !== null && !(await groupExists(tx, userId, groupId))) {
      return { ok: false, error: 'watchlist_group_not_found' };
    }
    await tx
      .insert(watchlistItems)
      .values({
        userId,
        scope: WATCHLIST_SCOPE,
        symbol,
        groupId,
        sortKey: nextItemKey(userId),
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

async function writeItemOrder(
  tx: Tx,
  userId: string,
  symbols: readonly string[],
): Promise<void> {
  if (symbols.length === 0) return;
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

export async function reorderWatchlist(
  userId: string,
  symbols: readonly string[],
): Promise<
  | { ok: true; symbols: string[] }
  | { ok: false; error: 'watchlist_changed'; symbols: string[] }
> {
  return db.transaction(async (tx) => {
    await lockUser(tx, userId);
    const stored = await tx
      .select({ symbol: watchlistItems.symbol })
      .from(watchlistItems)
      .where(mine(userId));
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
    await writeItemOrder(tx, userId, symbols);
    return { ok: true, symbols: await listWatchlist(userId, tx) };
  });
}

export async function moveWatchlistItem(
  userId: string,
  symbol: string,
  groupId: string | null,
  before: string | null,
): Promise<
  | { ok: true }
  | { ok: false; error: 'watchlist_changed' | 'watchlist_group_not_found' }
> {
  return db.transaction(async (tx) => {
    await lockUser(tx, userId);
    const current = await readWatchlist(userId, tx);
    if (!current.symbols.includes(symbol)) {
      return { ok: false, error: 'watchlist_changed' };
    }
    if (groupId !== null && !current.groups.some((g) => g.id === groupId)) {
      return { ok: false, error: 'watchlist_group_not_found' };
    }
    const rest = current.items.filter((x) => x.symbol !== symbol);
    let at =
      before === null
        ? -1
        : rest.findIndex((x) => x.symbol === before && x.groupId === groupId);
    if (at < 0) {
      const last = rest.findLastIndex((x) => x.groupId === groupId);
      at = last >= 0 ? last + 1 : rest.length;
    }
    rest.splice(at, 0, { symbol, groupId });
    await tx
      .update(watchlistItems)
      .set({ groupId })
      .where(and(mine(userId), eq(watchlistItems.symbol, symbol)));
    await writeItemOrder(
      tx,
      userId,
      rest.map((x) => x.symbol),
    );
    return { ok: true };
  });
}

type GroupNameError =
  | 'watchlist_group_name_reserved'
  | 'watchlist_group_name_taken'
  | 'watchlist_group_name_invalid';

function nameError(
  name: string,
  groups: readonly { id: string; name: string }[],
  selfId?: string,
): GroupNameError | null {
  switch (watchlistGroupNameProblem(name, groups, selfId)) {
    case null:
      return null;
    case 'reserved':
      return 'watchlist_group_name_reserved';
    case 'taken':
      return 'watchlist_group_name_taken';
    default:
      return 'watchlist_group_name_invalid';
  }
}

async function groupsOf(tx: Tx, userId: string) {
  return tx
    .select({
      id: watchlistGroups.id,
      name: watchlistGroups.name,
      sortKey: watchlistGroups.sortKey,
    })
    .from(watchlistGroups)
    .where(myGroups(userId))
    .orderBy(asc(watchlistGroups.sortKey), asc(watchlistGroups.createdAt));
}

export async function createWatchlistGroup(
  userId: string,
  name: string,
  symbol?: string,
): Promise<
  | { ok: true; id: string }
  | {
      ok: false;
      error: GroupNameError | 'watchlist_groups_full' | 'watchlist_full';
    }
> {
  return db.transaction(async (tx) => {
    await lockUser(tx, userId);
    const groups = await groupsOf(tx, userId);
    const bad = nameError(name, groups);
    if (bad) return { ok: false, error: bad };
    if (groups.length >= WATCHLIST_GROUPS_MAX) {
      return { ok: false, error: 'watchlist_groups_full' };
    }
    let starred = false;
    if (symbol !== undefined) {
      const rows = await tx
        .select({ symbol: watchlistItems.symbol })
        .from(watchlistItems)
        .where(mine(userId));
      starred = rows.some((r) => r.symbol === symbol);
      if (!starred && rows.length >= WATCHLIST_MAX) {
        return { ok: false, error: 'watchlist_full' };
      }
    }
    const first = groups[0]?.sortKey ?? 0;
    const [g] = await tx
      .insert(watchlistGroups)
      .values({
        userId,
        scope: WATCHLIST_SCOPE,
        name: name.trim(),
        nameKey: watchlistGroupNameKey(name),
        sortKey: first - 1,
      })
      .returning({ id: watchlistGroups.id });
    if (!g) throw new Error('watchlist group insert returned no row');
    if (symbol !== undefined) {
      if (starred) {
        await tx
          .update(watchlistItems)
          .set({ groupId: g.id, sortKey: nextItemKey(userId) })
          .where(and(mine(userId), eq(watchlistItems.symbol, symbol)));
      } else {
        await tx.insert(watchlistItems).values({
          userId,
          scope: WATCHLIST_SCOPE,
          symbol,
          groupId: g.id,
          sortKey: nextItemKey(userId),
        });
      }
    }
    return { ok: true, id: g.id };
  });
}

export async function renameWatchlistGroup(
  userId: string,
  id: string,
  name: string,
): Promise<
  | { ok: true }
  | { ok: false; error: GroupNameError | 'watchlist_group_not_found' }
> {
  return db.transaction(async (tx) => {
    await lockUser(tx, userId);
    const groups = await groupsOf(tx, userId);
    if (!groups.some((g) => g.id === id)) {
      return { ok: false, error: 'watchlist_group_not_found' };
    }
    const bad = nameError(name, groups, id);
    if (bad) return { ok: false, error: bad };
    await tx
      .update(watchlistGroups)
      .set({ name: name.trim(), nameKey: watchlistGroupNameKey(name) })
      .where(and(myGroups(userId), eq(watchlistGroups.id, id)));
    return { ok: true };
  });
}

export async function deleteWatchlistGroup(
  userId: string,
  id: string,
): Promise<{ ok: true }> {
  await db.transaction(async (tx) => {
    await lockUser(tx, userId);
    await tx
      .delete(watchlistGroups)
      .where(and(myGroups(userId), eq(watchlistGroups.id, id)));
  });
  return { ok: true };
}

export async function reorderWatchlistGroups(
  userId: string,
  ids: readonly string[],
): Promise<{ ok: true } | { ok: false; error: 'watchlist_changed' }> {
  return db.transaction(async (tx) => {
    await lockUser(tx, userId);
    const stored = await groupsOf(tx, userId);
    const have = new Set(stored.map((g) => g.id));
    if (have.size !== ids.length || !ids.every((id) => have.has(id))) {
      return { ok: false, error: 'watchlist_changed' };
    }
    if (ids.length > 0) {
      const arr = sql`array[${sql.join(
        ids.map((id) => sql`${id}`),
        sql`, `,
      )}]::uuid[]`;
      await tx.execute(sql`
        update ${watchlistGroups} g
           set sort_key = v.ord - 1
          from unnest(${arr}) with ordinality as v(id, ord)
         where g.user_id = ${userId}
           and g.scope = ${WATCHLIST_SCOPE}
           and g.id = v.id`);
    }
    return { ok: true };
  });
}
