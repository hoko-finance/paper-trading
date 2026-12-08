import { schema } from '@hoko/db';
import { moveLineAnchors } from '@hoko/price-alerts';
import {
  PRICE_ALERT_FIRINGS_MAX,
  PRICE_ALERT_MAX_PER_USER,
  PRICE_ALERTS_VERSION_KEY,
  type PriceAlert,
  type PriceAlertCreateRequest,
  type PriceAlertDrawingAnchorsRequest,
  type PriceAlertDrawingRemoveRequest,
  type PriceAlertFiring,
  type PriceAlertImportResult,
  type PriceAlertListResult,
  priceAlert,
} from '@hoko/schemas';
import { and, asc, count, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from './db';
import { redis } from './redis';

const { priceAlerts, priceAlertFirings } = schema;

function rowOf(a: PriceAlert) {
  return {
    exchange: a.exchange,
    env: a.env,
    symbol: a.symbol,
    status: a.status,
    doc: a,
  };
}

function parseDoc(doc: unknown, id: string): PriceAlert | undefined {
  const r = priceAlert.safeParse(doc);
  if (r.success) return r.data;
  console.warn(`[price-alerts] stored alert ${id} fails the schema; skipped`);
  return undefined;
}

async function bumpVersion(): Promise<void> {
  await redis
    .incr(PRICE_ALERTS_VERSION_KEY)
    .catch((e: unknown) =>
      console.warn(
        `[price-alerts] version bump failed: ${e instanceof Error ? e.message : e}`,
      ),
    );
}

export async function listPriceAlerts(
  userId: string,
): Promise<PriceAlertListResult> {
  const [rows, firings] = await Promise.all([
    db
      .select({ id: priceAlerts.id, doc: priceAlerts.doc })
      .from(priceAlerts)
      .where(eq(priceAlerts.userId, userId))
      .orderBy(asc(priceAlerts.createdAt), asc(priceAlerts.id)),
    db
      .select()
      .from(priceAlertFirings)
      .where(eq(priceAlertFirings.userId, userId))
      .orderBy(desc(priceAlertFirings.firedAt))
      .limit(PRICE_ALERT_FIRINGS_MAX),
  ]);
  const alerts: PriceAlert[] = [];
  for (const r of rows) {
    const a = parseDoc(r.doc, r.id);
    if (a) alerts.push(a);
  }
  return {
    alerts,
    firings: firings.map(
      (f): PriceAlertFiring => ({
        id: f.id,
        alertId: f.alertId,
        firedAt: f.firedAt.getTime(),
        exchange: f.exchange as PriceAlertFiring['exchange'],
        env: f.env as PriceAlertFiring['env'],
        symbol: f.symbol,
        price: f.price,
        level: f.level,
        direction: f.direction === 'down' ? 'down' : 'up',
        late: f.late,
      }),
    ),
  };
}

async function countOf(userId: string): Promise<number> {
  const [r] = await db
    .select({ n: count() })
    .from(priceAlerts)
    .where(eq(priceAlerts.userId, userId));
  return r?.n ?? 0;
}

export type WriteResult =
  | { ok: true; alert: PriceAlert }
  | {
      ok: false;
      status: 404 | 409 | 422;
      error:
        | 'not_found'
        | 'limit_reached'
        | 'id_taken'
        | 'not_applicable'
        | 'invalid_alert';
    };

export async function createPriceAlert(
  userId: string,
  req: PriceAlertCreateRequest,
  now: number = Date.now(),
): Promise<WriteResult> {
  const parsed = priceAlert.safeParse({
    ...req,
    status: 'active',
    createdAt: now,
  });
  if (!parsed.success)
    return { ok: false, status: 422, error: 'invalid_alert' };
  const alert = parsed.data;
  const [have] = await db
    .select({ userId: priceAlerts.userId, doc: priceAlerts.doc })
    .from(priceAlerts)
    .where(eq(priceAlerts.id, alert.id));
  if (have) {
    if (have.userId !== userId)
      return { ok: false, status: 409, error: 'id_taken' };
    const existing = parseDoc(have.doc, alert.id);
    return existing
      ? { ok: true, alert: existing }
      : { ok: false, status: 409, error: 'id_taken' };
  }
  if ((await countOf(userId)) >= PRICE_ALERT_MAX_PER_USER)
    return { ok: false, status: 409, error: 'limit_reached' };
  const inserted = await db
    .insert(priceAlerts)
    .values({ id: alert.id, userId, ...rowOf(alert) })
    .onConflictDoNothing({ target: priceAlerts.id })
    .returning({ id: priceAlerts.id });
  if (inserted.length === 0) return createPriceAlert(userId, req, now);
  await bumpVersion();
  return { ok: true, alert };
}

export async function updatePriceAlert(
  userId: string,
  id: string,
  fn: (a: PriceAlert) => PriceAlert | null,
): Promise<WriteResult> {
  const r = await db.transaction(async (tx): Promise<WriteResult> => {
    const [row] = await tx
      .select({ doc: priceAlerts.doc })
      .from(priceAlerts)
      .where(and(eq(priceAlerts.id, id), eq(priceAlerts.userId, userId)))
      .for('update');
    if (!row) return { ok: false, status: 404, error: 'not_found' };
    const cur = parseDoc(row.doc, id);
    if (!cur) return { ok: false, status: 409, error: 'not_applicable' };
    const changed = fn(cur);
    if (!changed) return { ok: false, status: 409, error: 'not_applicable' };
    const parsed = priceAlert.safeParse({ ...changed, id: cur.id });
    if (!parsed.success)
      return { ok: false, status: 422, error: 'invalid_alert' };
    await tx
      .update(priceAlerts)
      .set({
        ...rowOf(parsed.data),
        revision: sql`${priceAlerts.revision} + 1`,
        updatedAt: new Date(),
      })
      .where(eq(priceAlerts.id, id));
    return { ok: true, alert: parsed.data };
  });
  if (r.ok) await bumpVersion();
  return r;
}

export async function deletePriceAlert(
  userId: string,
  id: string,
): Promise<void> {
  const gone = await db
    .delete(priceAlerts)
    .where(and(eq(priceAlerts.id, id), eq(priceAlerts.userId, userId)))
    .returning({ id: priceAlerts.id });
  if (gone.length > 0) await bumpVersion();
}

export async function importPriceAlerts(
  userId: string,
  alerts: readonly PriceAlert[],
): Promise<PriceAlertImportResult> {
  const out: PriceAlertImportResult = { added: [], existing: [], skipped: [] };
  if (alerts.length === 0) return out;
  const ids = [...new Set(alerts.map((a) => a.id))];
  const held = await db
    .select({ id: priceAlerts.id, userId: priceAlerts.userId })
    .from(priceAlerts)
    .where(inArray(priceAlerts.id, ids));
  const owner = new Map(held.map((h) => [h.id, h.userId]));
  let room = PRICE_ALERT_MAX_PER_USER - (await countOf(userId));
  const seen = new Set<string>();
  for (const a of alerts) {
    if (seen.has(a.id)) continue;
    seen.add(a.id);
    const o = owner.get(a.id);
    if (o === userId) {
      out.existing.push(a.id);
      continue;
    }
    if (o !== undefined || room <= 0) {
      out.skipped.push(a.id);
      continue;
    }
    const inserted = await db
      .insert(priceAlerts)
      .values({
        id: a.id,
        userId,
        ...rowOf(a),
        createdAt: new Date(a.createdAt),
      })
      .onConflictDoNothing({ target: priceAlerts.id })
      .returning({ id: priceAlerts.id });
    if (inserted.length > 0) {
      out.added.push(a.id);
      room -= 1;
    } else {
      out.existing.push(a.id);
    }
  }
  if (out.added.length > 0) await bumpVersion();
  return out;
}

function onDrawing(
  userId: string,
  scope: { env: string; symbol: string; drawingId: string },
) {
  return and(
    eq(priceAlerts.userId, userId),
    eq(priceAlerts.env, scope.env),
    eq(priceAlerts.symbol, scope.symbol),
    sql`${priceAlerts.doc} -> 'target' ->> 'kind' = 'line'`,
    sql`${priceAlerts.doc} -> 'target' ->> 'drawingId' = ${scope.drawingId}`,
  );
}

export async function moveDrawingAlerts(
  userId: string,
  req: PriceAlertDrawingAnchorsRequest,
): Promise<PriceAlert[]> {
  const extra = {
    ...(req.extend ? { extend: req.extend } : {}),
    ...(req.scale ? { scale: req.scale } : {}),
  };
  const moved = await db.transaction(async (tx) => {
    const rows = await tx
      .select({ id: priceAlerts.id, doc: priceAlerts.doc })
      .from(priceAlerts)
      .where(onDrawing(userId, req))
      .for('update');
    const out: PriceAlert[] = [];
    for (const r of rows) {
      const cur = parseDoc(r.doc, r.id);
      if (!cur) continue;
      const next = moveLineAnchors(cur, req.anchors, extra);
      if (!next) continue;
      const parsed = priceAlert.safeParse(next);
      if (!parsed.success) continue;
      await tx
        .update(priceAlerts)
        .set({
          ...rowOf(parsed.data),
          revision: sql`${priceAlerts.revision} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(priceAlerts.id, r.id));
      out.push(parsed.data);
    }
    return out;
  });
  if (moved.length > 0) await bumpVersion();
  return moved;
}

export async function removeDrawingAlerts(
  userId: string,
  req: PriceAlertDrawingRemoveRequest,
): Promise<PriceAlert[]> {
  const gone = await db
    .delete(priceAlerts)
    .where(onDrawing(userId, req))
    .returning({ id: priceAlerts.id, doc: priceAlerts.doc });
  if (gone.length > 0) await bumpVersion();
  return gone.flatMap((r) => parseDoc(r.doc, r.id) ?? []);
}

export async function clearPriceAlertFirings(userId: string): Promise<void> {
  await db
    .delete(priceAlertFirings)
    .where(eq(priceAlertFirings.userId, userId));
}
