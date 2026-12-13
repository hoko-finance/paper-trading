import type { Db, Tx } from '@hoko/db';
import { schema } from '@hoko/db';
import {
  BREAKEVEN_BACKSTOP_ROLE,
  breakevenBackstopArmed,
  breakevenBackstopKept,
  breakevenBackstopRetired,
  formatDecimal,
  isBreakevenBackstop,
  ladderRungsOf,
} from '@hoko/schemas';
import {
  childOrdersForLegs,
  closedSoFarForLegs,
  isLiveLegStatus,
  LIVE_LEG_STATUSES,
} from '@hoko/tpsl-domain';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from './db';

const { conditionalOrders } = schema;

export type BackstopRow = typeof conditionalOrders.$inferSelect;

export interface PositionScope {
  userId: string;
  accountId: string;
  symbol: string;
  side: 'long' | 'short';
  marginMode?: 'cross' | 'isolated' | undefined;
  marketType?: 'perp' | 'option';
}

export async function positionBackstops(
  handle: Db | Tx,
  scope: PositionScope,
): Promise<BackstopRow[]> {
  const rows = await handle.query.conditionalOrders.findMany({
    where: and(
      eq(conditionalOrders.userId, scope.userId),
      eq(conditionalOrders.exchangeAccountId, scope.accountId),
      eq(conditionalOrders.symbol, scope.symbol),
      eq(conditionalOrders.marketType, scope.marketType ?? 'perp'),
      eq(conditionalOrders.kind, 'sl'),
      inArray(conditionalOrders.status, ['pending', 'active']),
      sql`${conditionalOrders.spec}->>'role' = ${BREAKEVEN_BACKSTOP_ROLE}`,
    ),
  });
  return rows.filter((r) => {
    const spec = r.spec as {
      positionSide?: string;
      marginMode?: string;
    };
    if ((spec.positionSide ?? 'long') !== scope.side) return false;
    return (
      scope.marginMode === undefined ||
      spec.marginMode === undefined ||
      spec.marginMode === scope.marginMode
    );
  });
}

export async function orphanedBackstops(
  handle: Db | Tx,
  backstops: readonly BackstopRow[],
  leaving: ReadonlySet<string>,
): Promise<BackstopRow[]> {
  const groups = [
    ...new Set(backstops.flatMap((b) => (b.groupId ? [b.groupId] : []))),
  ];
  const legs = groups.length
    ? await handle.query.conditionalOrders.findMany({
        where: and(
          inArray(conditionalOrders.groupId, groups),
          inArray(conditionalOrders.kind, ['tp', 'sl']),
          inArray(conditionalOrders.status, [...LIVE_LEG_STATUSES]),
        ),
        columns: { id: true, groupId: true, spec: true },
      })
    : [];
  const staying = new Set(
    legs
      .filter((l) => !isBreakevenBackstop(l.spec) && !leaving.has(l.id))
      .map((l) => l.groupId),
  );
  return backstops.filter((b) => !b.groupId || !staying.has(b.groupId));
}

export async function cancelBackstops(
  handle: Db | Tx,
  rows: readonly BackstopRow[],
  reason: string,
): Promise<string[]> {
  const out: string[] = [];
  for (const r of rows) {
    const [gone] = await handle
      .update(conditionalOrders)
      .set({
        status: 'canceled',
        error: reason,
        revision: r.revision + 1,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(conditionalOrders.id, r.id),
          eq(conditionalOrders.revision, r.revision),
          inArray(conditionalOrders.status, ['pending', 'active']),
        ),
      )
      .returning({ id: conditionalOrders.id });
    if (gone) out.push(gone.id);
  }
  if (out.length) {
    console.log(
      `[audit] breakeven backstop canceled reason=${reason} legs=${out.join(',')} role=backstop`,
    );
  }
  return out;
}

export interface BackstopTpFacts {
  tpLive: boolean;
  tpChildInFlight: boolean;
  tpClosed: number;
}

export async function backstopTpFacts(
  groupIds: readonly string[],
): Promise<BackstopTpFacts> {
  if (!groupIds.length) {
    return { tpLive: false, tpChildInFlight: false, tpClosed: 0 };
  }
  const tps = await db.query.conditionalOrders.findMany({
    where: and(
      inArray(conditionalOrders.groupId, [...groupIds]),
      eq(conditionalOrders.kind, 'tp'),
    ),
    columns: { id: true, status: true },
  });
  const ids = tps.map((t) => t.id);
  const [children, closed] = await Promise.all([
    childOrdersForLegs(db, ids),
    closedSoFarForLegs(db, ids),
  ]);
  let tpClosed = 0;
  for (const n of closed.values()) tpClosed += n;
  return {
    tpLive: tps.some((t) => isLiveLegStatus(t.status)),
    tpChildInFlight: children.length > 0,
    tpClosed,
  };
}

export async function backstopUseful(
  b: Pick<BackstopRow, 'groupId' | 'spec' | 'state'>,
): Promise<boolean> {
  const backstop = { spec: b.spec, state: b.state };
  if (
    breakevenBackstopArmed(b.spec, b.state) ||
    b.state?.breakevenTpFilled === true
  ) {
    return true;
  }
  return !breakevenBackstopRetired({
    backstop,
    ...(await backstopTpFacts(b.groupId ? [b.groupId] : [])),
  });
}

export async function usefulBackstopLive(
  scope: PositionScope,
): Promise<boolean> {
  for (const b of await positionBackstops(db, scope)) {
    if (await backstopUseful(b)) return true;
  }
  return false;
}

export async function cancelOrphanedBackstops(
  scope: PositionScope,
  opts: {
    removedIds?: readonly string[];
    all?: boolean;
  } = {},
): Promise<string[]> {
  try {
    const orphans = await orphanedBackstops(
      db,
      await positionBackstops(db, scope),
      new Set(),
    );
    if (!orphans.length) return [];
    const doomed = opts.all
      ? orphans
      : await notKept(orphans, opts.removedIds ?? []);
    return doomed.length
      ? await cancelBackstops(db, doomed, 'backstop_orphaned')
      : [];
  } catch (e) {
    console.warn(
      `[perp-backstop] orphan cleanup failed account=${scope.accountId} symbol=${scope.symbol}: ${e instanceof Error ? e.message : e}`,
    );
    return [];
  }
}

async function notKept(
  orphans: readonly BackstopRow[],
  removedIds: readonly string[],
): Promise<BackstopRow[]> {
  const removedStops = removedIds.length
    ? await db.query.conditionalOrders.findMany({
        where: and(
          inArray(conditionalOrders.id, [...removedIds]),
          eq(conditionalOrders.kind, 'sl'),
        ),
        columns: { groupId: true, spec: true },
      })
    : [];
  const stopRemovedFrom = new Set(
    removedStops.flatMap((r) =>
      r.groupId && !isBreakevenBackstop(r.spec) ? [r.groupId] : [],
    ),
  );
  const out: BackstopRow[] = [];
  for (const b of orphans) {
    const kept = breakevenBackstopKept({
      userSpecs: [],
      backstop: { spec: b.spec, state: b.state },
      stopRemoved: b.groupId !== null && stopRemovedFrom.has(b.groupId),
      ...(await backstopTpFacts(b.groupId ? [b.groupId] : [])),
    });
    if (!kept) out.push(b);
  }
  return out;
}

export async function tpFilledRows(
  userId: string,
  ids: readonly string[],
): Promise<Set<string>> {
  const out = new Set<string>();
  if (!ids.length) return out;
  const rows = await db.query.conditionalOrders.findMany({
    where: and(
      inArray(conditionalOrders.id, [...ids]),
      eq(conditionalOrders.userId, userId),
    ),
    columns: { id: true, groupId: true, state: true },
  });
  const byGroup = new Map<string, string[]>();
  for (const r of rows) {
    if (
      r.state?.breakevenApplied === true ||
      r.state?.breakevenTpFilled === true
    ) {
      out.add(r.id);
    } else if (r.groupId) {
      byGroup.set(r.groupId, [...(byGroup.get(r.groupId) ?? []), r.id]);
    }
  }
  if (!byGroup.size) return out;
  const tps = await db.query.conditionalOrders.findMany({
    where: and(
      inArray(conditionalOrders.groupId, [...byGroup.keys()]),
      eq(conditionalOrders.userId, userId),
      eq(conditionalOrders.kind, 'tp'),
    ),
    columns: { id: true, groupId: true },
  });
  const closed = await closedSoFarForLegs(
    db,
    tps.map((t) => t.id),
  );
  for (const t of tps) {
    if (!((closed.get(t.id) ?? 0) > 0) || !t.groupId) continue;
    for (const id of byGroup.get(t.groupId) ?? []) out.add(id);
  }
  return out;
}

export async function ladderFilledRungs(
  userId: string,
  ids: readonly string[],
): Promise<string[]> {
  if (!ids.length) return [];
  const rows = await db.query.conditionalOrders.findMany({
    where: and(
      inArray(conditionalOrders.id, [...ids]),
      eq(conditionalOrders.userId, userId),
    ),
    columns: { groupId: true, state: true },
  });
  const out = new Set<string>();
  for (const r of rows)
    for (const p of r.state?.ladderFilledRungs ?? []) out.add(p);
  const groups = [
    ...new Set(rows.flatMap((r) => (r.groupId ? [r.groupId] : []))),
  ];
  if (groups.length) {
    const tps = await db.query.conditionalOrders.findMany({
      where: and(
        inArray(conditionalOrders.groupId, groups),
        eq(conditionalOrders.userId, userId),
        eq(conditionalOrders.kind, 'tp'),
      ),
      columns: { id: true, spec: true },
    });
    const closed = await closedSoFarForLegs(
      db,
      tps.map((t) => t.id),
    );
    for (const t of tps) {
      if (t.spec.kind !== 'tp' || t.spec.trailing) continue;
      const price = t.spec.trigger?.price;
      if (price && (closed.get(t.id) ?? 0) > 0) out.add(price);
    }
  }
  return [...out].sort((a, b) => Number(a) - Number(b));
}

export async function ladderRungsByGroup(
  userId: string,
  groupIds: readonly string[],
): Promise<Map<string, { price: string; filled: boolean }[]>> {
  const out = new Map<string, { price: string; filled: boolean }[]>();
  if (!groupIds.length) return out;
  const rows = await db.query.conditionalOrders.findMany({
    where: and(
      inArray(conditionalOrders.groupId, [...groupIds]),
      eq(conditionalOrders.userId, userId),
      inArray(conditionalOrders.kind, ['tp', 'sl']),
    ),
    columns: { id: true, groupId: true, kind: true, spec: true, state: true },
  });
  const tps = rows.filter((r) => r.kind === 'tp');
  const closed = await closedSoFarForLegs(
    db,
    tps.map((t) => t.id),
  );
  for (const g of new Set(groupIds)) {
    const inGroup = rows.filter((r) => r.groupId === g);
    const rungs = ladderRungsOf({
      tpRows: inGroup.filter((r) => r.kind === 'tp'),
      closedByTp: closed,
      carried: inGroup.map((r) => r.state?.ladderFilledRungs),
    });
    out.set(
      g,
      rungs.map((r) => ({
        price: formatDecimal(r.price, 12),
        filled: r.filled,
      })),
    );
  }
  return out;
}
