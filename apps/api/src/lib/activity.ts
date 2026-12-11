import { schema } from '@hoko/db';
import type {
  ActivityFill,
  ActivityFillsResult,
  ActivityOrder,
  ActivityOrderHistoryResult,
  ActivityOrdersResult,
  ActivityTriggerOrdersResult,
  ConditionalOrderView,
  ExchangeId,
  FillAttribution,
  InstrumentRef,
  MarketType,
  OptionPanelTpslSummary,
  PerpTpslLeg,
  TradeNoteView,
} from '@hoko/schemas';
import { readPerpChase } from '@hoko/schemas';
import { and, desc, eq, inArray, notInArray, type SQL, sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import {
  type ActivityAccount,
  accountsMeta,
  findActiveAccounts,
} from './activity-meta';
import {
  listPanelConditionals,
  listTerminatedConditionalsPage,
} from './conditional-orders';
import { db } from './db';
import {
  livePlatformLegsByOrder,
  overlayPlanPlatformLegs,
} from './inflight-legs';
import {
  decodeCursor,
  encodeCursor,
  keysetAfter,
  pageSize,
  type TimeRange,
  timeRange,
} from './keyset';
import { loadOrderTpslSummaries } from './option-activity';
import { readFrozenTpslLegs } from './perp-order';
import { syncAllIfStale } from './portfolio-positions';
import { notesForOrders, notesForPlanRows } from './trade-notes';

const { fills, orders, perpPlanOrders } = schema;

const OPEN_STATUSES = ['pending', 'open', 'partiallyFilled'] as const;

export interface ActivityListOpts extends TimeRange {
  limit?: number;
  cursor?: string;
  marketType?: MarketType;
  symbol?: string;
  exchange?: ExchangeId;
}

function marketScope(opts: Pick<ActivityListOpts, 'marketType'>): {
  markets: MarketType[];
} {
  return { markets: opts.marketType ? [opts.marketType] : [] };
}

function pipelineScope(
  marketType: MarketType | undefined,
): 'perp' | 'option' | 'both' {
  return marketType === 'perp' || marketType === 'option' ? marketType : 'both';
}

function marketFilter(
  col: AnyPgColumn,
  markets: MarketType[],
): SQL | undefined {
  return markets.length ? inArray(col, markets) : undefined;
}

function refOf(
  exchange: ExchangeId,
  marketType: MarketType,
  symbol: string,
): InstrumentRef {
  return { exchange, marketType, symbol };
}

async function loadLastFillTimes(
  rows: (typeof orders.$inferSelect)[],
): Promise<Map<string, number>> {
  const ids = rows.filter((r) => Number(r.filledQuantity) > 0).map((r) => r.id);
  if (ids.length === 0) return new Map();
  const agg = await db
    .select({
      orderId: fills.orderId,
      lastTs: sql<Date | null>`max(${fills.ts})`,
    })
    .from(fills)
    .where(and(inArray(fills.orderId, ids), eq(fills.source, 'hoko')))
    .groupBy(fills.orderId);
  const out = new Map<string, number>();
  for (const r of agg) {
    if (!r.orderId || !r.lastTs) continue;
    const ts = new Date(r.lastTs).getTime();
    if (Number.isFinite(ts)) out.set(r.orderId, ts);
  }
  return out;
}

function toActivityOrder(
  row: typeof orders.$inferSelect,
  tpsl?: OptionPanelTpslSummary,
  filledTs?: number,
  livePerpTpsl?: PerpTpslLeg[],
  note?: TradeNoteView,
): ActivityOrder {
  return {
    accountId: row.exchangeAccountId,
    ref: refOf(row.exchange, row.marketType, row.symbol),
    orderId: row.exchangeOrderId ?? '',
    hasExchangeId: row.exchangeOrderId !== null,
    ...(row.exchangeCreatedAt
      ? { exchangeCreatedTs: row.exchangeCreatedAt.getTime() }
      : {}),
    localOrderId: row.id,
    clientOrderId: row.clientOrderId,
    side: row.side,
    type: row.type,
    ...(row.price !== null ? { price: row.price } : {}),
    quantity: row.quantity,
    filledQuantity: row.filledQuantity,
    ...(row.avgFillPrice !== null ? { avgFillPrice: row.avgFillPrice } : {}),
    status: row.status,
    reduceOnly: row.reduceOnly,
    simulated: row.simulated,
    ...(row.orderIntent
      ? { orderType: row.orderIntent as 'limit' | 'market' }
      : {}),
    ...(row.timeInForce
      ? { timeInForce: row.timeInForce as 'gtc' | 'ioc' | 'fok' | 'postOnly' }
      : {}),
    ...(row.ttlMinutes !== null ? { ttlMinutes: row.ttlMinutes } : {}),
    ...(tpsl ? { tpsl } : {}),
    ...(() => {
      if (row.marketType !== 'perp') return {};
      if (livePerpTpsl) {
        return livePerpTpsl.length ? { perpTpsl: livePerpTpsl } : {};
      }
      const legs = readFrozenTpslLegs(row.raw);
      return legs ? { perpTpsl: legs } : {};
    })(),
    ...(row.marketType === 'perp' &&
    (OPEN_STATUSES as readonly string[]).includes(row.status) &&
    readPerpChase(row.raw)
      ? { chasing: true }
      : {}),
    ...(row.marginMode ? { marginMode: row.marginMode } : {}),
    ...(row.leverage !== null ? { leverage: row.leverage } : {}),
    origin:
      row.origin === 'user' && row.conditionalOrderId ? 'engine' : row.origin,
    ...(row.execKind ? { kind: row.execKind as ActivityOrder['kind'] } : {}),
    createdTs: row.createdAt.getTime(),
    updatedTs: row.updatedAt.getTime(),
    ...(filledTs !== undefined ? { filledTs } : {}),
    ...(note ? { note } : {}),
  };
}

async function notesForOrdersSafe(
  userId: string,
  rows: readonly { id: string; createdAt: Date }[],
): Promise<Map<string, TradeNoteView>> {
  try {
    return await notesForOrders(userId, rows);
  } catch (e) {
    console.error(
      `[trade-notes] order notes failed user=${userId}: ${e instanceof Error ? `${e.name}: ${e.message}` : e}`,
    );
    return new Map();
  }
}

async function listOrdersPage(
  userId: string,
  scope: 'open' | 'history',
  opts: ActivityListOpts,
  accounts: ActivityAccount[],
): Promise<{ rows: ActivityOrder[]; nextCursor?: string }> {
  const limit = pageSize(opts.limit);
  const cursor = decodeCursor(opts.cursor);
  const { markets } = marketScope(opts);

  const rows = await db
    .select()
    .from(orders)
    .where(
      and(
        eq(orders.userId, userId),
        marketFilter(orders.marketType, markets),
        scope === 'open'
          ? inArray(orders.status, [...OPEN_STATUSES])
          : notInArray(orders.status, [...OPEN_STATUSES]),
        ...(scope === 'open'
          ? [
              inArray(
                orders.exchangeAccountId,
                accounts.map((a) => a.id),
              ),
            ]
          : []),
        ...(opts.symbol ? [eq(orders.symbol, opts.symbol)] : []),
        ...(opts.exchange ? [eq(orders.exchange, opts.exchange)] : []),
        ...timeRange(orders.createdAt, opts),
        ...(cursor ? [keysetAfter(orders.createdAt, orders.id, cursor)] : []),
      ),
    )
    .orderBy(desc(orders.createdAt), desc(orders.id))
    .limit(limit + 1);

  const page = rows.slice(0, limit);
  const summaryRows =
    scope === 'open' ? page.filter((r) => r.marketType === 'option') : [];
  const summaries = summaryRows.length
    ? await loadOrderTpslSummaries(summaryRows)
    : new Map<string, OptionPanelTpslSummary>();
  const fillTimes = await loadLastFillTimes(page);
  const liveLegs =
    scope === 'open'
      ? await livePlatformLegsByOrder(page)
      : new Map<string, PerpTpslLeg[]>();
  const notes = await notesForOrdersSafe(userId, page);
  const last = page.at(-1);
  return {
    rows: page.map((r) =>
      toActivityOrder(
        r,
        summaries.get(r.id),
        fillTimes.get(r.id),
        liveLegs.get(r.id),
        notes.get(r.id),
      ),
    ),
    ...(rows.length > limit && last
      ? { nextCursor: encodeCursor(last.createdAt, last.id) }
      : {}),
  };
}

export async function listActivityOpenOrders(
  userId: string,
  opts: ActivityListOpts,
): Promise<ActivityOrdersResult> {
  const accounts = await findActiveAccounts(userId);
  const scope = pipelineScope(opts.marketType);
  const meta = accountsMeta(accounts, scope);
  if (meta.error) {
    return { orders: [], ...meta };
  }
  syncAllIfStale(userId, scope);
  const { rows, nextCursor } = await listOrdersPage(
    userId,
    'open',
    opts,
    accounts,
  );
  return {
    orders: rows,
    ...meta,
    ...(nextCursor ? { nextCursor } : {}),
  };
}

export async function listActivityOrderHistory(
  userId: string,
  opts: ActivityListOpts & { includeConditionals?: boolean },
): Promise<ActivityOrderHistoryResult> {
  const accounts = await findActiveAccounts(userId);
  const scope = pipelineScope(opts.marketType);
  const { syncedAt, syncError, syncErrorDetail } = accountsMeta(
    accounts,
    scope,
  );
  syncAllIfStale(userId, scope);
  const meta = {
    ...(syncedAt !== undefined ? { syncedAt } : {}),
    ...(syncError ? { syncError } : {}),
    ...(syncErrorDetail ? { syncErrorDetail } : {}),
  };
  if (!opts.includeConditionals) {
    const { rows, nextCursor } = await listOrdersPage(
      userId,
      'history',
      opts,
      accounts,
    );
    return {
      orders: rows,
      ...meta,
      ...(nextCursor ? { nextCursor } : {}),
    };
  }

  const limit = pageSize(opts.limit);
  const cursor = decodeCursor(opts.cursor);
  const [orderPage, condPage] = await Promise.all([
    listOrdersPage(userId, 'history', { ...opts, limit }, accounts),
    listTerminatedConditionalsPage(userId, {
      limit,
      ...(cursor ? { cursor } : {}),
      ...(opts.marketType ? { marketType: opts.marketType } : {}),
      ...(opts.symbol ? { symbol: opts.symbol } : {}),
      ...(opts.exchange ? { exchange: opts.exchange } : {}),
      fromTs: opts.fromTs,
      toTs: opts.toTs,
    }),
  ]);
  type Merged =
    | { ts: number; id: string; order: ActivityOrder }
    | { ts: number; id: string; conditional: ConditionalOrderView };
  const merged: Merged[] = [
    ...orderPage.rows.map((o) => ({
      ts: o.createdTs,
      id: o.localOrderId,
      order: o,
    })),
    ...condPage.items.map((c) => ({
      ts: c.createdAt,
      id: c.id,
      conditional: c,
    })),
  ].sort((a, b) => b.ts - a.ts || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
  const page = merged.slice(0, limit);
  const last = page.at(-1);
  const hasMore =
    orderPage.nextCursor !== undefined ||
    condPage.hasMore ||
    merged.length > page.length;
  return {
    orders: page.flatMap((m) => ('order' in m ? [m.order] : [])),
    conditionals: page.flatMap((m) =>
      'conditional' in m ? [m.conditional] : [],
    ),
    ...meta,
    ...(hasMore && last
      ? { nextCursor: encodeCursor(new Date(last.ts), last.id) }
      : {}),
  };
}

function toActivityFill(row: typeof fills.$inferSelect): ActivityFill {
  return {
    accountId: row.exchangeAccountId,
    ref: refOf(row.exchange, row.marketType, row.symbol),
    fillId: row.exchangeFillId,
    orderId: row.exchangeOrderId ?? '',
    ...(row.orderId !== null ? { localOrderId: row.orderId } : {}),
    side: row.side,
    price: row.price,
    quantity: row.quantity,
    fee: row.fee,
    feeCurrency: row.feeCurrency,
    liquidity: row.liquidity,
    source: row.source,
    simulated: row.simulated,
    ...(row.execKind ? { kind: row.execKind as ActivityFill['kind'] } : {}),
    ...(row.positionEffect
      ? { effect: row.positionEffect as ActivityFill['effect'] }
      : {}),
    ...(row.exchangeRealizedPnl !== null
      ? {
          realizedPnl: row.exchangeRealizedPnl,
          ...(row.exchangeRealizedPnlCcy
            ? { realizedPnlCurrency: row.exchangeRealizedPnlCcy }
            : {}),
        }
      : {}),
    ts: row.ts.getTime(),
  };
}

export async function listActivityFills(
  userId: string,
  opts: ActivityListOpts & { attribution?: FillAttribution },
): Promise<ActivityFillsResult> {
  const attribution: FillAttribution = opts.attribution ?? 'hoko';
  const accounts = await findActiveAccounts(userId);
  const scope = pipelineScope(opts.marketType);
  const { syncedAt, syncError, syncErrorDetail } = accountsMeta(
    accounts,
    scope,
  );
  const { markets } = marketScope(opts);
  syncAllIfStale(userId, scope);

  const limit = pageSize(opts.limit);
  const cursor = decodeCursor(opts.cursor);
  const rows = await db
    .select()
    .from(fills)
    .where(
      and(
        eq(fills.userId, userId),
        marketFilter(fills.marketType, markets),
        ...(attribution === 'hoko' ? [eq(fills.source, 'hoko')] : []),
        ...(opts.symbol ? [eq(fills.symbol, opts.symbol)] : []),
        ...(opts.exchange ? [eq(fills.exchange, opts.exchange)] : []),
        ...timeRange(fills.ts, opts),
        ...(cursor ? [keysetAfter(fills.ts, fills.id, cursor)] : []),
      ),
    )
    .orderBy(desc(fills.ts), desc(fills.id))
    .limit(limit + 1);

  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    fills: page.map(toActivityFill),
    attribution,
    ...(syncedAt !== undefined ? { syncedAt } : {}),
    ...(syncError ? { syncError } : {}),
    ...(syncErrorDetail ? { syncErrorDetail } : {}),
    ...(rows.length > limit && last
      ? { nextCursor: encodeCursor(last.ts, last.id) }
      : {}),
  };
}

const TRIGGER_LIST_CAP = 200;

export async function listActivityTriggerOrders(
  userId: string,
  opts: Pick<ActivityListOpts, 'marketType' | 'symbol'> & {
    includeTerminated?: boolean;
  },
): Promise<ActivityTriggerOrdersResult> {
  const accounts = await findActiveAccounts(userId);
  const scope = pipelineScope(opts.marketType);
  const meta = accountsMeta(accounts, scope);
  if (!meta.error) syncAllIfStale(userId, scope);

  const wantExchangeSide = opts.marketType !== 'option' && !meta.error;
  const [planRows, platform] = await Promise.all([
    wantExchangeSide
      ? db
          .select()
          .from(perpPlanOrders)
          .where(
            and(
              eq(perpPlanOrders.userId, userId),
              inArray(
                perpPlanOrders.exchangeAccountId,
                accounts.map((a) => a.id),
              ),
              ...(opts.symbol ? [eq(perpPlanOrders.symbol, opts.symbol)] : []),
            ),
          )
          .orderBy(
            sql`${perpPlanOrders.exchangeCreatedAt} desc nulls last`,
            desc(perpPlanOrders.id),
          )
          .limit(TRIGGER_LIST_CAP + 1)
      : Promise.resolve([]),
    listPanelConditionals(userId, {
      limit: TRIGGER_LIST_CAP + 1,
      ...(opts.marketType ? { marketType: opts.marketType } : {}),
      ...(opts.symbol ? { symbol: opts.symbol } : {}),
      ...(opts.includeTerminated ? { includeTerminated: true } : {}),
    }),
  ]);

  const truncated =
    planRows.length > TRIGGER_LIST_CAP || platform.nextCursor !== undefined;

  const planView = await overlayPlanPlatformLegs(
    planRows.slice(0, TRIGGER_LIST_CAP),
  );
  const planNotes = await notesForPlanRows(
    userId,
    planView.map((r) => ({
      accountId: r.exchangeAccountId,
      planOrderId: r.planOrderId,
      clientOrderId: r.clientOrderId ?? undefined,
    })),
  ).catch((e: unknown) => {
    console.error(
      `[trade-notes] plan order notes failed user=${userId}: ${e instanceof Error ? `${e.name}: ${e.message}` : e}`,
    );
    return [];
  });
  return {
    exchangeSide: planView.map((r, i) => ({
      ...r.data,
      simulated: r.simulated,
      accountId: r.exchangeAccountId,
      ...planNotes[i],
    })),
    platformSide: platform.items.slice(0, TRIGGER_LIST_CAP),
    ...(platform.terminated.length
      ? { terminatedSide: platform.terminated }
      : {}),
    ...meta,
    ...(truncated ? { truncated: true } : {}),
  };
}
