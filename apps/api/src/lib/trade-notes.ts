import { schema } from '@hoko/db';
import {
  type ExchangeId,
  type MarketType,
  type TradeNoteDoc,
  type TradeNoteView,
  tradeNoteIsEmpty,
  tradeNotePlainText,
} from '@hoko/schemas';
import { and, desc, eq, inArray, or, sql } from 'drizzle-orm';
import { db } from './db';
import {
  decodeCursor,
  encodeCursor,
  keysetAfter,
  pageSize,
  type TimeRange,
  timeRange,
} from './keyset';
import { lotGroupsSql } from './position-groups';

const { orders, perpPlanOrderRequests, positionLots, tradeNotes } = schema;

export type NoteAnchor =
  | { kind: 'order'; orderId: string }
  | { kind: 'plan'; planRequestId: string }
  | { kind: 'lot'; lotId: string };

type NoteRow = typeof tradeNotes.$inferSelect;

function anchorColumn(a: NoteAnchor) {
  return a.kind === 'order'
    ? tradeNotes.orderId
    : a.kind === 'plan'
      ? tradeNotes.planRequestId
      : tradeNotes.anchorLotId;
}

function anchorId(a: NoteAnchor): string {
  return a.kind === 'order'
    ? a.orderId
    : a.kind === 'plan'
      ? a.planRequestId
      : a.lotId;
}

function toView(
  row: Pick<
    NoteRow,
    | 'id'
    | 'body'
    | 'createdAt'
    | 'updatedAt'
    | 'orderId'
    | 'planRequestId'
    | 'anchorLotId'
  >,
  kind: TradeNoteView['kind'],
  at: Date,
): TradeNoteView {
  return {
    id: row.id,
    kind,
    doc: row.body,
    at: at.getTime(),
    updatedAt: row.updatedAt.getTime(),
    ...(row.orderId ? { orderId: row.orderId } : {}),
    ...(row.planRequestId ? { planRequestId: row.planRequestId } : {}),
    ...(row.anchorLotId ? { anchorLotId: row.anchorLotId } : {}),
  };
}

async function ownedAnchorTime(
  userId: string,
  a: NoteAnchor,
): Promise<Date | undefined> {
  const [row] =
    a.kind === 'order'
      ? await db
          .select({ at: orders.createdAt })
          .from(orders)
          .where(and(eq(orders.id, a.orderId), eq(orders.userId, userId)))
      : a.kind === 'plan'
        ? await db
            .select({ at: perpPlanOrderRequests.createdAt })
            .from(perpPlanOrderRequests)
            .where(
              and(
                eq(perpPlanOrderRequests.id, a.planRequestId),
                eq(perpPlanOrderRequests.userId, userId),
              ),
            )
        : await db
            .select({ at: positionLots.openedAt })
            .from(positionLots)
            .where(
              and(
                eq(positionLots.id, a.lotId),
                eq(positionLots.userId, userId),
              ),
            );
  return row?.at;
}

export type PutNoteResult =
  | { ok: true; note?: TradeNoteView }
  | { ok: false; status: 404; error: 'not_found' };

export async function putTradeNote(
  userId: string,
  anchor: NoteAnchor,
  doc: TradeNoteDoc,
): Promise<PutNoteResult> {
  const anchorAt = await ownedAnchorTime(userId, anchor);
  if (!anchorAt) return { ok: false, status: 404, error: 'not_found' };
  const col = anchorColumn(anchor);
  if (tradeNoteIsEmpty(doc)) {
    await db
      .delete(tradeNotes)
      .where(and(eq(col, anchorId(anchor)), eq(tradeNotes.userId, userId)));
    return { ok: true };
  }
  const plain = tradeNotePlainText(doc);
  const [row] = await db
    .insert(tradeNotes)
    .values({
      userId,
      body: doc,
      plain,
      ...(anchor.kind === 'order'
        ? { orderId: anchor.orderId }
        : anchor.kind === 'plan'
          ? { planRequestId: anchor.planRequestId }
          : { anchorLotId: anchor.lotId }),
    })
    .onConflictDoUpdate({
      target: col,
      set: { body: doc, plain, updatedAt: sql`now()` },
      setWhere: eq(tradeNotes.userId, userId),
    })
    .returning();
  if (!row) return { ok: false, status: 404, error: 'not_found' };
  return {
    ok: true,
    note:
      anchor.kind === 'lot'
        ? toView(row, 'position', row.createdAt)
        : toView(row, 'open', anchorAt),
  };
}

export async function deleteTradeNote(
  userId: string,
  anchor: NoteAnchor,
): Promise<{ ok: true } | { ok: false; status: 404; error: 'not_found' }> {
  if (!(await ownedAnchorTime(userId, anchor))) {
    return { ok: false, status: 404, error: 'not_found' };
  }
  await db
    .delete(tradeNotes)
    .where(
      and(
        eq(anchorColumn(anchor), anchorId(anchor)),
        eq(tradeNotes.userId, userId),
      ),
    );
  return { ok: true };
}

const NOTE_AFTER_ORDER_TIMEOUT_MS = 3_000;

export async function saveNoteForPlacement(
  userId: string,
  target:
    | { orderId: string }
    | { planClientOrderId: string }
    | { none: string },
  doc: TradeNoteDoc | undefined,
  opts: { put?: typeof putTradeNote; timeoutMs?: number } = {},
): Promise<boolean | undefined> {
  if (!doc || tradeNoteIsEmpty(doc)) return undefined;
  if ('none' in target) return false;
  const put = opts.put ?? putTradeNote;
  const write = async (): Promise<boolean> => {
    let anchor: NoteAnchor;
    if ('orderId' in target) {
      anchor = { kind: 'order', orderId: target.orderId };
    } else {
      const [ledger] = await db
        .select({ id: perpPlanOrderRequests.id })
        .from(perpPlanOrderRequests)
        .where(
          and(
            eq(perpPlanOrderRequests.userId, userId),
            eq(perpPlanOrderRequests.clientOrderId, target.planClientOrderId),
          ),
        );
      if (!ledger) return false;
      anchor = { kind: 'plan', planRequestId: ledger.id };
    }
    return (await put(userId, anchor, doc)).ok;
  };
  const what = `user=${userId} target=${JSON.stringify(target)}`;
  const written = write().catch((e: unknown) => {
    console.error(
      `[trade-notes] note after placement failed ${what}: ${e instanceof Error ? `${e.name}: ${e.message}` : e}`,
    );
    return false;
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<false>((resolve) => {
    timer = setTimeout(() => {
      console.warn(`[trade-notes] note after placement timed out ${what}`);
      resolve(false);
    }, opts.timeoutMs ?? NOTE_AFTER_ORDER_TIMEOUT_MS);
  });
  try {
    return await Promise.race([written, timedOut]);
  } finally {
    clearTimeout(timer);
  }
}

export async function notesForOrders(
  userId: string,
  rows: readonly { id: string; createdAt: Date }[],
): Promise<Map<string, TradeNoteView>> {
  const out = new Map<string, TradeNoteView>();
  if (rows.length === 0) return out;
  const notes = await db
    .select()
    .from(tradeNotes)
    .where(
      and(
        eq(tradeNotes.userId, userId),
        inArray(
          tradeNotes.orderId,
          rows.map((r) => r.id),
        ),
      ),
    );
  const at = new Map(rows.map((r) => [r.id, r.createdAt]));
  for (const n of notes) {
    if (!n.orderId) continue;
    out.set(n.orderId, toView(n, 'open', at.get(n.orderId) ?? n.createdAt));
  }
  return out;
}

export interface PlanRowKey {
  accountId: string;
  planOrderId: string;
  clientOrderId?: string | undefined;
}

export async function notesForPlanRows(
  userId: string,
  rows: readonly PlanRowKey[],
): Promise<{ planRequestId?: string; note?: TradeNoteView }[]> {
  if (rows.length === 0) return [];
  const clientIds = rows
    .map((r) => r.clientOrderId)
    .filter((v): v is string => !!v);
  const planIds = rows.map((r) => r.planOrderId);
  const ledger = await db
    .select({
      id: perpPlanOrderRequests.id,
      accountId: perpPlanOrderRequests.exchangeAccountId,
      clientOrderId: perpPlanOrderRequests.clientOrderId,
      planOrderId: perpPlanOrderRequests.planOrderId,
      createdAt: perpPlanOrderRequests.createdAt,
    })
    .from(perpPlanOrderRequests)
    .where(
      and(
        eq(perpPlanOrderRequests.userId, userId),
        or(
          ...(clientIds.length
            ? [inArray(perpPlanOrderRequests.clientOrderId, clientIds)]
            : []),
          inArray(perpPlanOrderRequests.planOrderId, planIds),
        ),
      ),
    );
  const byClient = new Map(ledger.map((l) => [l.clientOrderId, l]));
  const byPlan = new Map(
    ledger
      .filter((l) => l.planOrderId)
      .map((l) => [`${l.accountId}:${l.planOrderId}`, l]),
  );
  const matched = rows.map(
    (r) =>
      (r.clientOrderId ? byClient.get(r.clientOrderId) : undefined) ??
      byPlan.get(`${r.accountId}:${r.planOrderId}`),
  );
  const ids = [
    ...new Set(matched.filter((m) => m !== undefined).map((m) => m.id)),
  ];
  const notes = ids.length
    ? await db
        .select()
        .from(tradeNotes)
        .where(
          and(
            eq(tradeNotes.userId, userId),
            inArray(tradeNotes.planRequestId, ids),
          ),
        )
    : [];
  const noteByLedger = new Map(notes.map((n) => [n.planRequestId, n]));
  return matched.map((m) => {
    if (!m) return {};
    const n = noteByLedger.get(m.id);
    return {
      planRequestId: m.id,
      ...(n ? { note: toView(n, 'open', m.createdAt) } : {}),
    };
  });
}

export interface PositionLotsKey {
  key: string;
  lotIds: readonly string[];
}

interface LotOrderRow {
  lot_id: string;
  order_id: string | null;
  order_at: Date | string | null;
  plan_request_id: string | null;
}

interface PositionNoteRow {
  id: string;
  body: TradeNoteDoc;
  created_at: Date | string;
  updated_at: Date | string;
  order_id: string | null;
  plan_request_id: string | null;
  anchor_lot_id: string | null;
  plan_at: Date | string | null;
}

const asDate = (v: Date | string): Date =>
  v instanceof Date ? v : new Date(v);

export async function notesForPositions(
  userId: string,
  positions: readonly PositionLotsKey[],
): Promise<Map<string, TradeNoteView[]>> {
  const out = new Map<string, TradeNoteView[]>();
  const lotIds = positions.flatMap((p) => p.lotIds);
  if (lotIds.length === 0) return out;
  const lotsCte = sql`
    lots as (
      select l.id as lot_id, l.order_id, o.created_at as order_at,
             o.plan_request_id
        from hoko.position_lots l
        left join hoko.orders o on o.id = l.order_id and o.user_id = ${userId}::uuid
       where l.user_id = ${userId}::uuid
         and l.id = any(${sql.param(lotIds)}::uuid[])
    )`;
  const [lotRows, noteRows] = (await Promise.all([
    db.execute(sql`with ${lotsCte}
      select lot_id::text as lot_id, order_id::text as order_id, order_at,
             plan_request_id::text as plan_request_id
        from lots`),
    db.execute(sql`with ${lotsCte}
      select n.id::text as id, n.body, n.created_at, n.updated_at,
             n.order_id::text as order_id,
             n.plan_request_id::text as plan_request_id,
             n.anchor_lot_id::text as anchor_lot_id,
             pr.created_at as plan_at
        from hoko.trade_notes n
        left join hoko.perp_plan_order_requests pr on pr.id = n.plan_request_id
       where n.user_id = ${userId}::uuid
         and (n.anchor_lot_id in (select lot_id from lots)
              or n.order_id in (select order_id from lots)
              or n.plan_request_id in (select plan_request_id from lots))`),
  ])) as unknown as [LotOrderRow[], PositionNoteRow[]];

  const lotById = new Map(lotRows.map((r) => [r.lot_id, r]));
  const byLot = new Map<string, PositionNoteRow>();
  const byOrder = new Map<string, PositionNoteRow>();
  const byPlan = new Map<string, PositionNoteRow>();
  for (const n of noteRows) {
    if (n.anchor_lot_id) byLot.set(n.anchor_lot_id, n);
    if (n.order_id) byOrder.set(n.order_id, n);
    if (n.plan_request_id) byPlan.set(n.plan_request_id, n);
  }
  const view = (
    n: PositionNoteRow,
    kind: TradeNoteView['kind'],
    at: Date,
  ): TradeNoteView =>
    toView(
      {
        id: n.id,
        body: n.body,
        createdAt: asDate(n.created_at),
        updatedAt: asDate(n.updated_at),
        orderId: n.order_id,
        planRequestId: n.plan_request_id,
        anchorLotId: n.anchor_lot_id,
      },
      kind,
      at,
    );

  for (const p of positions) {
    const notes: TradeNoteView[] = [];
    const seenOrders = new Set<string>();
    p.lotIds.forEach((lotId, i) => {
      const own = byLot.get(lotId);
      if (own) notes.push(view(own, 'position', asDate(own.created_at)));
      const lot = lotById.get(lotId);
      if (!lot?.order_id || seenOrders.has(lot.order_id)) return;
      seenOrders.add(lot.order_id);
      const kind = i === 0 ? 'open' : 'add';
      const onOrder = byOrder.get(lot.order_id);
      if (onOrder && lot.order_at) {
        notes.push(view(onOrder, kind, asDate(lot.order_at)));
      }
      const onPlan = lot.plan_request_id
        ? byPlan.get(lot.plan_request_id)
        : undefined;
      if (onPlan?.plan_at)
        notes.push(view(onPlan, kind, asDate(onPlan.plan_at)));
    });
    notes.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
    out.set(p.key, notes);
  }
  return out;
}

export function openPositionKey(
  accountId: string,
  symbol: string,
  side: 'long' | 'short',
  marginMode: 'cross' | 'isolated',
): string {
  return `${accountId}:${symbol}:${side}:${marginMode}`;
}

export interface OpenPositionNotes {
  anchorLotId: string;
  notes: TradeNoteView[];
}

interface OpenGroupRow {
  pid: string;
  account_id: string;
  symbol: string;
  side: 'long' | 'short';
  margin_mode: 'cross' | 'isolated';
  lot_ids: string[];
}

export async function openPositionNotes(
  userId: string,
  marketType: MarketType,
  accountIds: readonly string[],
): Promise<Map<string, OpenPositionNotes>> {
  const out = new Map<string, OpenPositionNotes>();
  if (accountIds.length === 0) return out;
  const where = sql`l.user_id = ${userId}::uuid
    and l.market_type = ${marketType}::hoko.market_type
    and l.exchange_account_id = any(${sql.param([...accountIds])}::uuid[])
    and exists (
      select 1 from hoko.position_lots o
       where o.exchange_account_id = l.exchange_account_id
         and o.symbol = l.symbol and o.side = l.side
         and o.margin_mode = l.margin_mode
         and o.market_type = l.market_type
         and o.remaining_qty::numeric > 0)`;
  const groups = (await db.execute(sql`
    with ${lotGroupsSql(where)}
    select pid::text as pid, acc::text as account_id, symbol, side,
           margin_mode, array_agg(id::text order by opened_at, id) as lot_ids
      from lp
     group by pid, acc, symbol, side, margin_mode
    having bool_or(ended_at is null)`)) as unknown as OpenGroupRow[];
  if (groups.length === 0) return out;
  const notes = await notesForPositions(
    userId,
    groups.map((g) => ({ key: g.pid, lotIds: g.lot_ids })),
  );
  for (const g of groups) {
    out.set(openPositionKey(g.account_id, g.symbol, g.side, g.margin_mode), {
      anchorLotId: g.pid,
      notes: notes.get(g.pid) ?? [],
    });
  }
  return out;
}

export function positionNoteFieldsFor(
  map: ReadonlyMap<string, OpenPositionNotes>,
  accountId: string,
  symbol: string,
  side: 'long' | 'short',
  marginMode: 'cross' | 'isolated' | undefined,
): { noteAnchorLotId?: string; notes?: TradeNoteView[] } {
  let hit: OpenPositionNotes | undefined;
  if (marginMode) {
    hit = map.get(openPositionKey(accountId, symbol, side, marginMode));
  } else {
    const both = (['cross', 'isolated'] as const)
      .map((m) => map.get(openPositionKey(accountId, symbol, side, m)))
      .filter((v) => v !== undefined);
    hit = both.length === 1 ? both[0] : undefined;
  }
  return hit ? { noteAnchorLotId: hit.anchorLotId, notes: hit.notes } : {};
}

export async function openPositionNotesSafe(
  userId: string,
  marketType: MarketType,
  accountIds: readonly string[],
): Promise<Map<string, OpenPositionNotes>> {
  try {
    return await openPositionNotes(userId, marketType, accountIds);
  } catch (e) {
    console.error(
      `[trade-notes] open position notes failed user=${userId} market=${marketType}: ${e instanceof Error ? `${e.name}: ${e.message}` : e}`,
    );
    return new Map();
  }
}

export interface TradeNoteListRow {
  id: string;
  anchor: 'order' | 'plan' | 'position';
  orderId?: string;
  planRequestId?: string;
  anchorLotId?: string;
  accountId: string;
  exchange: ExchangeId;
  marketType: MarketType;
  symbol: string;
  side?: 'long' | 'short';
  orderSide?: 'buy' | 'sell';
  text: string;
  doc: TradeNoteDoc;
  createdAt: number;
  updatedAt: number;
}

export async function listTradeNotes(
  userId: string,
  opts: {
    limit?: number;
    cursor?: string;
    exchange?: ExchangeId;
    marketType?: MarketType;
    symbol?: string;
  } & TimeRange = {},
): Promise<{ notes: TradeNoteListRow[]; nextCursor?: string }> {
  const limit = pageSize(opts.limit);
  const cursor = decodeCursor(opts.cursor);
  const o = orders;
  const p = perpPlanOrderRequests;
  const l = positionLots;
  const accountId = sql<string>`coalesce(${o.exchangeAccountId}, ${p.exchangeAccountId}, ${l.exchangeAccountId})`;
  const exchange = sql<ExchangeId>`coalesce(${o.exchange}, ${p.exchange}, ${l.exchange})`;
  const market = sql<MarketType>`coalesce(${o.marketType}, ${l.marketType}, case when ${p.id} is not null then 'perp'::hoko.market_type end)`;
  const symbol = sql<string>`coalesce(${o.symbol}, ${p.symbol}, ${l.symbol})`;
  const rows = await db
    .select({
      id: tradeNotes.id,
      body: tradeNotes.body,
      plain: tradeNotes.plain,
      createdAt: tradeNotes.createdAt,
      updatedAt: tradeNotes.updatedAt,
      orderId: tradeNotes.orderId,
      planRequestId: tradeNotes.planRequestId,
      anchorLotId: tradeNotes.anchorLotId,
      accountId,
      exchange,
      marketType: market,
      symbol,
      orderSide: o.side,
      lotSide: l.side,
    })
    .from(tradeNotes)
    .leftJoin(o, eq(o.id, tradeNotes.orderId))
    .leftJoin(p, eq(p.id, tradeNotes.planRequestId))
    .leftJoin(l, eq(l.id, tradeNotes.anchorLotId))
    .where(
      and(
        eq(tradeNotes.userId, userId),
        ...(opts.exchange
          ? [sql`${exchange} = ${opts.exchange}::hoko.exchange_id`]
          : []),
        ...(opts.marketType
          ? [sql`${market} = ${opts.marketType}::hoko.market_type`]
          : []),
        ...(opts.symbol ? [sql`${symbol} = ${opts.symbol}`] : []),
        ...timeRange(tradeNotes.createdAt, opts),
        ...(cursor
          ? [keysetAfter(tradeNotes.createdAt, tradeNotes.id, cursor)]
          : []),
      ),
    )
    .orderBy(desc(tradeNotes.createdAt), desc(tradeNotes.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    notes: page.map((r) => ({
      id: r.id,
      anchor: r.orderId ? 'order' : r.planRequestId ? 'plan' : 'position',
      ...(r.orderId ? { orderId: r.orderId } : {}),
      ...(r.planRequestId ? { planRequestId: r.planRequestId } : {}),
      ...(r.anchorLotId ? { anchorLotId: r.anchorLotId } : {}),
      accountId: r.accountId,
      exchange: r.exchange,
      marketType: r.marketType,
      symbol: r.symbol,
      ...(r.lotSide ? { side: r.lotSide } : {}),
      ...(r.orderSide ? { orderSide: r.orderSide } : {}),
      text: r.plain,
      doc: r.body,
      createdAt: r.createdAt.getTime(),
      updatedAt: r.updatedAt.getTime(),
    })),
    ...(rows.length > limit && last
      ? { nextCursor: encodeCursor(last.createdAt, last.id) }
      : {}),
  };
}
