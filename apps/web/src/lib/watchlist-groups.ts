import type { PerpWatchlist } from '@hoko/schemas';

export type Watchlist = PerpWatchlist;
export type WatchItem = Watchlist['items'][number];
export type WatchGroup = Watchlist['groups'][number];

export const EMPTY_WATCHLIST: Watchlist = {
  symbols: [],
  items: [],
  groups: [],
};

export function normalizeWatchlist(raw: {
  symbols: string[];
  items?: WatchItem[];
  groups?: WatchGroup[];
}): Watchlist {
  return {
    symbols: raw.symbols,
    items:
      raw.items ?? raw.symbols.map((symbol) => ({ symbol, groupId: null })),
    groups: raw.groups ?? [],
  };
}

export function arrange(
  items: readonly WatchItem[],
  groups: readonly WatchGroup[],
): Watchlist {
  const rank = new Map(groups.map((g, i) => [g.id, i]));
  const sorted = items
    .map((it, i) => {
      const known = it.groupId !== null && rank.has(it.groupId);
      return {
        it: known ? it : { ...it, groupId: null },
        b: known ? (rank.get(it.groupId as string) as number) : groups.length,
        i,
      };
    })
    .sort((a, b) => a.b - b.b || a.i - b.i)
    .map((x) => x.it);
  return {
    symbols: sorted.map((x) => x.symbol),
    items: sorted,
    groups: [...groups],
  };
}

export function withStar(
  w: Watchlist,
  symbol: string,
  starred: boolean,
  groupId: string | null = null,
): Watchlist {
  if (!starred)
    return arrange(
      w.items.filter((x) => x.symbol !== symbol),
      w.groups,
    );
  if (w.items.some((x) => x.symbol === symbol)) return w;
  return arrange([...w.items, { symbol, groupId }], w.groups);
}

export function withOrder(w: Watchlist, symbols: readonly string[]): Watchlist {
  const at = new Map(symbols.map((s, i) => [s, i]));
  const items = [...w.items].sort(
    (a, b) =>
      (at.get(a.symbol) ?? Number.MAX_SAFE_INTEGER) -
      (at.get(b.symbol) ?? Number.MAX_SAFE_INTEGER),
  );
  return arrange(items, w.groups);
}

export type MoveTarget = {
  symbol: string;
  groupId: string | null;
  before: string | null;
};

export function withMove(w: Watchlist, m: MoveTarget): Watchlist {
  if (!w.items.some((x) => x.symbol === m.symbol)) return w;
  const rest = w.items.filter((x) => x.symbol !== m.symbol);
  let at =
    m.before === null
      ? -1
      : rest.findIndex((x) => x.symbol === m.before && x.groupId === m.groupId);
  if (at < 0) {
    const last = rest.findLastIndex((x) => x.groupId === m.groupId);
    at = last >= 0 ? last + 1 : rest.length;
  }
  rest.splice(at, 0, { symbol: m.symbol, groupId: m.groupId });
  return arrange(rest, w.groups);
}

export function mergeGroupOrder(
  groups: readonly WatchGroup[],
  shownOrder: readonly string[],
): string[] {
  const shown = new Set(
    shownOrder.filter((id) => groups.some((g) => g.id === id)),
  );
  const queue = shownOrder.filter((id) => shown.has(id));
  return groups.map((g) =>
    shown.has(g.id) ? (queue.shift() as string) : g.id,
  );
}

export function withGroupOrder(
  w: Watchlist,
  ids: readonly string[],
): Watchlist {
  const byId = new Map(w.groups.map((g) => [g.id, g]));
  const groups = ids
    .map((id) => byId.get(id))
    .filter((g): g is WatchGroup => g !== undefined);
  for (const g of w.groups) if (!ids.includes(g.id)) groups.push(g);
  return arrange(w.items, groups);
}

export function withoutGroup(w: Watchlist, id: string): Watchlist {
  return arrange(
    w.items.map((x) => (x.groupId === id ? { ...x, groupId: null } : x)),
    w.groups.filter((g) => g.id !== id),
  );
}
