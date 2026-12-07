import type { Db, Tx } from '@hoko/db';
import {
  paperEquitySnapshots,
  paperFills,
  paperLedger,
  paperLiquidityConsumption,
  paperMarketCursors,
  paperOptionSettlements,
  paperOrders,
  paperPositions,
  paperWallets,
} from '@hoko/db/paper';
import {
  applyFill,
  applyOptionFill,
  type ConsumedLevel,
  coinOpeningEntries,
  type Liquidity,
  ledgerEntry,
  type OrderSide,
  PAPER_CURRENCIES,
  PAPER_INITIAL_BALANCE,
  PAPER_INITIAL_COIN_BALANCES,
  PAPER_QUOTE,
  type PaperCoinCurrency,
  type PaperCurrency,
  type PaperLedgerEntry,
  type PaperPosition,
  type PaperTriggerSource,
  type PositionSide,
  pruneConsumed,
  roundMoney,
  startEpoch,
  type TriggerDirection,
} from '@hoko/paper-exchange';
import { type OrderStatus, type PerpMarginMode, QTY_DP } from '@hoko/schemas';
import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  lte,
  sql,
} from 'drizzle-orm';

type Conn = Db | Tx;

export type PaperSource = 'okx' | 'bitget' | 'deribit';

export function isPaperSource(s: string): s is PaperSource {
  return s === 'okx' || s === 'bitget' || s === 'deribit';
}

export type PaperMarketType = 'perp' | 'option';

export const PAPER_LIVE_ORDER_STATUSES = [
  'pending',
  'open',
  'partiallyFilled',
] as const satisfies readonly OrderStatus[];

export interface PaperWallet {
  id: string;
  userId: string;
  epoch: number;
  initialBalance: number;
  initialCoins: Record<PaperCoinCurrency, number>;
  resetAt: Date | null;
}

export type PaperOrderKind =
  | 'regular'
  | 'plan'
  | 'attached_tpsl'
  | 'position_tpsl';

export interface NewPaperOrder {
  source: PaperSource;
  symbol: string;
  marketType?: PaperMarketType;
  clientOrderId: string;
  kind: PaperOrderKind;
  side: OrderSide;
  orderType: 'market' | 'limit';
  timeInForce?: 'gtc' | 'ioc' | 'fok' | 'post_only' | null;
  price?: number | null;
  quantity: number | null;
  triggerPrice?: number | null;
  triggerSource?: PaperTriggerSource | null;
  triggerDirection?: TriggerDirection | null;
  tpslRole?: 'tp' | 'sl' | null;
  parentOrderId?: string | null;
  reduceOnly?: boolean;
  leverage: number;
  marginMode: PerpMarginMode;
  status: OrderStatus;
  statusReason?: string | null;
}

export interface StoredPaperOrder extends Required<NewPaperOrder> {
  id: string;
  walletId: string;
  epoch: number;
  filledQuantity: number;
  avgFillPrice: number | null;
  fee: number;
  triggeredAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface StoredPaperPosition {
  id: string;
  walletId: string;
  epoch: number;
  source: PaperSource;
  symbol: string;
  marketType: PaperMarketType;
  position: PaperPosition;
  realizedPnl: number;
  openedAt: Date;
}

export interface StoredPaperFill {
  id: string;
  walletId: string;
  epoch: number;
  orderId: string;
  positionId: string | null;
  source: PaperSource;
  symbol: string;
  marketType: PaperMarketType;
  side: OrderSide;
  price: number;
  qty: number;
  fee: number;
  liquidity: Liquidity;
  refMid: number | null;
  realizedPnl: number;
  ts: Date;
}

function num(v: string): number {
  return Number(v);
}

function numOrNull(v: string | null): number | null {
  return v === null ? null : Number(v);
}

function dec(n: number): string {
  if (!Number.isFinite(n))
    throw new RangeError(`paper store: ${n} is not finite`);
  return String(n);
}

function decOrNull(n: number | null | undefined): string | null {
  return n === null || n === undefined ? null : dec(n);
}

function roundQty(n: number): number {
  const r = Number(n.toFixed(QTY_DP));
  return r === 0 ? 0 : r;
}

function asCurrency(c: string): PaperCurrency {
  if (!(PAPER_CURRENCIES as readonly string[]).includes(c)) {
    throw new Error(`paper store: unexpected currency '${c}'`);
  }
  return c as PaperCurrency;
}

function toLedgerEntry(r: typeof paperLedger.$inferSelect): PaperLedgerEntry {
  return {
    epoch: r.epoch,
    type: r.type,
    amount: num(r.amount),
    currency: asCurrency(r.currency),
    key: r.key,
    ...(r.instrument === null ? {} : { instrument: r.instrument }),
    ts: r.ts.getTime(),
  };
}

function asSource(s: string): PaperSource {
  if (!isPaperSource(s)) {
    throw new Error(`paper store: unexpected source '${s}'`);
  }
  return s;
}

function toWallet(row: typeof paperWallets.$inferSelect): PaperWallet {
  return {
    id: row.id,
    userId: row.userId,
    epoch: row.epoch,
    initialBalance: num(row.initialBalance),
    initialCoins: { BTC: num(row.initialBtc), ETH: num(row.initialEth) },
    resetAt: row.resetAt,
  };
}

function toOrder(row: typeof paperOrders.$inferSelect): StoredPaperOrder {
  return {
    id: row.id,
    walletId: row.walletId,
    epoch: row.epoch,
    source: asSource(row.source),
    symbol: row.symbol,
    marketType: row.marketType,
    clientOrderId: row.clientOrderId,
    kind: row.kind,
    side: row.side,
    orderType: row.orderType,
    timeInForce: row.timeInForce,
    price: numOrNull(row.price),
    quantity: numOrNull(row.quantity),
    triggerPrice: numOrNull(row.triggerPrice),
    triggerSource: row.triggerSource,
    triggerDirection: row.triggerDirection,
    tpslRole: row.tpslRole,
    parentOrderId: row.parentOrderId,
    reduceOnly: row.reduceOnly,
    leverage: num(row.leverage),
    marginMode: row.marginMode,
    status: row.status,
    statusReason: row.statusReason,
    filledQuantity: num(row.filledQuantity),
    avgFillPrice: numOrNull(row.avgFillPrice),
    fee: num(row.fee),
    triggeredAt: row.triggeredAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toPosition(
  row: typeof paperPositions.$inferSelect,
): StoredPaperPosition {
  return {
    id: row.id,
    walletId: row.walletId,
    epoch: row.epoch,
    source: asSource(row.source),
    symbol: row.symbol,
    marketType: row.marketType,
    position: {
      side: row.side,
      qty: num(row.qty),
      entryPrice: num(row.entryPrice),
      marginMode: row.marginMode,
      leverage: num(row.leverage),
      isolatedMargin: num(row.isolatedMargin),
    },
    realizedPnl: num(row.realizedPnl),
    openedAt: row.openedAt,
  };
}

function toFill(row: typeof paperFills.$inferSelect): StoredPaperFill {
  return {
    id: row.id,
    walletId: row.walletId,
    epoch: row.epoch,
    orderId: row.orderId,
    positionId: row.positionId,
    source: asSource(row.source),
    symbol: row.symbol,
    marketType: row.marketType,
    side: row.side,
    price: num(row.price),
    qty: num(row.qty),
    fee: num(row.fee),
    liquidity: row.liquidity,
    refMid: numOrNull(row.refMid),
    realizedPnl: num(row.realizedPnl),
    ts: row.ts,
  };
}

export function paperInstrumentKey(
  source: PaperSource,
  symbol: string,
): string {
  return `${source}:${symbol}`;
}

async function createWalletIfMissing(
  tx: Tx,
  userId: string,
  now: number,
): Promise<void> {
  const { epoch, entry } = startEpoch(null, now, PAPER_INITIAL_BALANCE);
  const [created] = await tx
    .insert(paperWallets)
    .values({
      userId,
      epoch,
      initialBalance: dec(PAPER_INITIAL_BALANCE),
      initialBtc: dec(PAPER_INITIAL_COIN_BALANCES.BTC),
      initialEth: dec(PAPER_INITIAL_COIN_BALANCES.ETH),
    })
    .onConflictDoNothing({ target: paperWallets.userId })
    .returning({ id: paperWallets.id });
  if (created) {
    await insertLedger(tx, created.id, entry, {});
    for (const coin of coinOpeningEntries(
      epoch,
      now,
      PAPER_INITIAL_COIN_BALANCES,
    )) {
      await insertLedger(tx, created.id, coin, {});
    }
  }
}

async function ensureCoinOpening(
  tx: Tx,
  wallet: PaperWallet,
  now: number,
  opts: { locked: boolean },
): Promise<void> {
  const want = (w: PaperWallet) =>
    coinOpeningEntries(w.epoch, now, w.initialCoins);
  const missing = async (w: PaperWallet) => {
    const entries = want(w);
    if (entries.length === 0) return entries;
    const have = await tx
      .select({ key: paperLedger.key })
      .from(paperLedger)
      .where(
        and(
          eq(paperLedger.walletId, w.id),
          inArray(
            paperLedger.key,
            entries.map((e) => e.key),
          ),
        ),
      );
    const got = new Set(have.map((r) => r.key));
    return entries.filter((e) => !got.has(e.key));
  };
  let target = wallet;
  let todo = await missing(target);
  if (todo.length === 0) return;
  if (!opts.locked) {
    const [row] = await tx
      .select()
      .from(paperWallets)
      .where(eq(paperWallets.id, wallet.id))
      .for('update');
    if (!row) return;
    target = toWallet(row);
    todo = await missing(target);
  }
  for (const coin of todo) await insertLedger(tx, target.id, coin, {});
}

export async function ensureWallet(
  db: Db,
  userId: string,
  now = Date.now(),
): Promise<PaperWallet> {
  return db.transaction(async (tx) => {
    await createWalletIfMissing(tx, userId, now);
    const wallet = await readWallet(tx, userId);
    if (!wallet) throw new Error('paper store: wallet vanished after insert');
    await ensureCoinOpening(tx, wallet, now, { locked: false });
    return wallet;
  });
}

export async function withWalletLock<T>(
  db: Db,
  userId: string,
  fn: (tx: Tx, wallet: PaperWallet) => Promise<T>,
  opts: { now?: number } = {},
): Promise<T> {
  return db.transaction(async (tx) => {
    await createWalletIfMissing(tx, userId, opts.now ?? Date.now());
    const [row] = await tx
      .select()
      .from(paperWallets)
      .where(eq(paperWallets.userId, userId))
      .for('update');
    if (!row) throw new Error('paper store: wallet vanished after insert');
    const wallet = toWallet(row);
    await ensureCoinOpening(tx, wallet, opts.now ?? Date.now(), {
      locked: true,
    });
    return fn(tx, wallet);
  });
}

export async function readWallet(
  conn: Conn,
  userId: string,
): Promise<PaperWallet | null> {
  const [row] = await conn
    .select()
    .from(paperWallets)
    .where(eq(paperWallets.userId, userId));
  return row ? toWallet(row) : null;
}

async function insertLedger(
  tx: Conn,
  walletId: string,
  entry: PaperLedgerEntry,
  refs: { fillId?: string; positionId?: string },
): Promise<boolean> {
  const inserted = await tx
    .insert(paperLedger)
    .values({
      walletId,
      epoch: entry.epoch,
      type: entry.type,
      amount: dec(entry.amount),
      currency: entry.currency,
      key: entry.key,
      instrument: entry.instrument ?? null,
      fillId: refs.fillId ?? null,
      positionId: refs.positionId ?? null,
      ts: new Date(entry.ts),
    })
    .onConflictDoNothing({ target: [paperLedger.walletId, paperLedger.key] })
    .returning({ id: paperLedger.id });
  return inserted.length > 0;
}

export async function appendLedger(
  tx: Tx,
  wallet: PaperWallet,
  entry: PaperLedgerEntry,
  refs: { fillId?: string; positionId?: string } = {},
): Promise<boolean> {
  if (entry.epoch !== wallet.epoch) {
    throw new Error(
      `paper store: ledger entry for epoch ${entry.epoch}, wallet is in epoch ${wallet.epoch}`,
    );
  }
  return insertLedger(tx, wallet.id, entry, refs);
}

export async function readBalance(
  conn: Conn,
  walletId: string,
  epoch: number,
  currency: PaperCurrency = PAPER_QUOTE,
): Promise<number> {
  const [row] = await conn
    .select({ sum: sql<string>`coalesce(sum(${paperLedger.amount}), 0)::text` })
    .from(paperLedger)
    .where(
      and(
        eq(paperLedger.walletId, walletId),
        eq(paperLedger.epoch, epoch),
        eq(paperLedger.currency, currency),
      ),
    );
  return roundMoney(Number(row?.sum ?? 0));
}

export async function readBalances(
  conn: Conn,
  walletId: string,
  epoch: number,
): Promise<Record<PaperCurrency, number>> {
  const rows = await conn
    .select({
      currency: paperLedger.currency,
      sum: sql<string>`coalesce(sum(${paperLedger.amount}), 0)::text`,
    })
    .from(paperLedger)
    .where(
      and(eq(paperLedger.walletId, walletId), eq(paperLedger.epoch, epoch)),
    )
    .groupBy(paperLedger.currency);
  const out = Object.fromEntries(PAPER_CURRENCIES.map((c) => [c, 0])) as Record<
    PaperCurrency,
    number
  >;
  for (const r of rows) out[asCurrency(r.currency)] = roundMoney(Number(r.sum));
  return out;
}

export async function readLedger(
  conn: Conn,
  walletId: string,
  epoch: number,
): Promise<PaperLedgerEntry[]> {
  const rows = await conn
    .select()
    .from(paperLedger)
    .where(
      and(eq(paperLedger.walletId, walletId), eq(paperLedger.epoch, epoch)),
    )
    .orderBy(asc(paperLedger.ts), asc(paperLedger.createdAt));
  return rows.map(toLedgerEntry);
}

export type PlaceOrderResult =
  | { ok: true; order: StoredPaperOrder }
  | { ok: false; reason: 'duplicate_client_order_id' };

export async function placeOrder(
  tx: Tx,
  wallet: PaperWallet,
  input: NewPaperOrder,
): Promise<PlaceOrderResult> {
  const [row] = await tx
    .insert(paperOrders)
    .values({
      walletId: wallet.id,
      epoch: wallet.epoch,
      source: input.source,
      symbol: input.symbol,
      marketType: input.marketType ?? 'perp',
      clientOrderId: input.clientOrderId,
      kind: input.kind,
      side: input.side,
      orderType: input.orderType,
      timeInForce: input.timeInForce ?? null,
      price: decOrNull(input.price),
      quantity: decOrNull(input.quantity),
      triggerPrice: decOrNull(input.triggerPrice),
      triggerSource: input.triggerSource ?? null,
      triggerDirection: input.triggerDirection ?? null,
      tpslRole: input.tpslRole ?? null,
      parentOrderId: input.parentOrderId ?? null,
      reduceOnly: input.reduceOnly ?? false,
      leverage: dec(input.leverage),
      marginMode: input.marginMode,
      status: input.status,
      statusReason: input.statusReason ?? null,
    })
    .onConflictDoNothing({
      target: [paperOrders.walletId, paperOrders.clientOrderId],
    })
    .returning();
  return row
    ? { ok: true, order: toOrder(row) }
    : { ok: false, reason: 'duplicate_client_order_id' };
}

export async function setOrderStatus(
  tx: Tx,
  wallet: PaperWallet,
  orderId: string,
  status: OrderStatus,
  opts: { reason?: string | null; triggeredAt?: Date } = {},
): Promise<StoredPaperOrder | null> {
  const [row] = await tx
    .update(paperOrders)
    .set({
      status,
      ...(opts.reason === undefined ? {} : { statusReason: opts.reason }),
      ...(opts.triggeredAt ? { triggeredAt: opts.triggeredAt } : {}),
      updatedAt: sql`now()`,
    })
    .where(
      and(
        eq(paperOrders.id, orderId),
        eq(paperOrders.walletId, wallet.id),
        inArray(paperOrders.status, PAPER_LIVE_ORDER_STATUSES),
      ),
    )
    .returning();
  return row ? toOrder(row) : null;
}

export async function readOrder(
  conn: Conn,
  walletId: string,
  orderId: string,
): Promise<StoredPaperOrder | null> {
  const [row] = await conn
    .select()
    .from(paperOrders)
    .where(
      and(eq(paperOrders.id, orderId), eq(paperOrders.walletId, walletId)),
    );
  return row ? toOrder(row) : null;
}

export async function readOpenOrders(
  conn: Conn,
  wallet: Pick<PaperWallet, 'id' | 'epoch'>,
  opts: { marketType?: PaperMarketType } = {},
): Promise<StoredPaperOrder[]> {
  const rows = await conn
    .select()
    .from(paperOrders)
    .where(
      and(
        eq(paperOrders.walletId, wallet.id),
        eq(paperOrders.epoch, wallet.epoch),
        inArray(paperOrders.status, PAPER_LIVE_ORDER_STATUSES),
        eq(paperOrders.marketType, opts.marketType ?? 'perp'),
      ),
    )
    .orderBy(asc(paperOrders.createdAt));
  return rows.map(toOrder);
}

export async function readOpenPositions(
  conn: Conn,
  walletId: string,
  opts: { marketType?: PaperMarketType } = {},
): Promise<StoredPaperPosition[]> {
  const rows = await conn
    .select()
    .from(paperPositions)
    .where(
      and(
        eq(paperPositions.walletId, walletId),
        isNull(paperPositions.closedAt),
        eq(paperPositions.marketType, opts.marketType ?? 'perp'),
      ),
    )
    .orderBy(asc(paperPositions.openedAt));
  return rows.map(toPosition);
}

async function readOpenPosition(
  tx: Tx,
  walletId: string,
  source: PaperSource,
  symbol: string,
): Promise<StoredPaperPosition | null> {
  const [row] = await tx
    .select()
    .from(paperPositions)
    .where(
      and(
        eq(paperPositions.walletId, walletId),
        eq(paperPositions.source, source),
        eq(paperPositions.symbol, symbol),
        isNull(paperPositions.closedAt),
      ),
    );
  return row ? toPosition(row) : null;
}

export interface PaperFillInput {
  id: string;
  orderId: string;
  price: number;
  qty: number;
  fee: number;
  liquidity: Liquidity;
  refMid?: number | null;
  ts: number;
}

export type RecordFillResult =
  | { applied: false }
  | {
      applied: true;
      fill: StoredPaperFill;
      order: StoredPaperOrder;
      position: StoredPaperPosition | null;
      realizedPnl: number;
      closedQty: number;
      openedQty: number;
      isolatedMarginDelta: number;
    };

export async function recordFill(
  tx: Tx,
  wallet: PaperWallet,
  input: PaperFillInput,
): Promise<RecordFillResult> {
  const order = await readOrder(tx, wallet.id, input.orderId);
  if (!order) {
    throw new Error(`paper store: order ${input.orderId} not in this wallet`);
  }
  if (
    !(PAPER_LIVE_ORDER_STATUSES as readonly string[]).includes(order.status)
  ) {
    throw new Error(
      `paper store: fill ${input.id} on ${order.status} order ${order.id}`,
    );
  }
  const filledQuantity = roundQty(order.filledQuantity + input.qty);
  if (order.quantity !== null && filledQuantity > order.quantity) {
    throw new Error(
      `paper store: fill ${input.id} overfills order ${order.id} (${filledQuantity} > ${order.quantity})`,
    );
  }
  const ts = new Date(input.ts);

  const [fillRow] = await tx
    .insert(paperFills)
    .values({
      id: input.id,
      walletId: wallet.id,
      epoch: wallet.epoch,
      orderId: order.id,
      source: order.source,
      symbol: order.symbol,
      side: order.side,
      price: dec(input.price),
      qty: dec(input.qty),
      fee: dec(input.fee),
      liquidity: input.liquidity,
      refMid: decOrNull(input.refMid),
      ts,
    })
    .onConflictDoNothing({ target: paperFills.id })
    .returning();
  if (!fillRow) return { applied: false };

  const prev = await readOpenPosition(
    tx,
    wallet.id,
    order.source,
    order.symbol,
  );
  const result = applyFill(
    prev?.position ?? null,
    { side: order.side, qty: input.qty, price: input.price },
    { marginMode: order.marginMode, leverage: order.leverage },
  );

  const flipped =
    prev !== null &&
    result.position !== null &&
    result.position.side !== prev.position.side;
  let positionRow: typeof paperPositions.$inferSelect | null = null;

  if (prev && (result.position === null || flipped)) {
    await tx
      .update(paperPositions)
      .set({
        qty: '0',
        isolatedMargin: '0',
        realizedPnl: dec(roundMoney(prev.realizedPnl + result.realizedPnl)),
        closedAt: ts,
        closeReason: flipped ? 'flipped' : 'closed',
        updatedAt: sql`now()`,
      })
      .where(eq(paperPositions.id, prev.id));
  } else if (prev && result.position) {
    const [row] = await tx
      .update(paperPositions)
      .set(
        positionValues(result.position, prev.realizedPnl + result.realizedPnl),
      )
      .where(eq(paperPositions.id, prev.id))
      .returning();
    positionRow = row ?? null;
  }
  if (result.position && (prev === null || flipped)) {
    const [row] = await tx
      .insert(paperPositions)
      .values({
        walletId: wallet.id,
        epoch: wallet.epoch,
        source: order.source,
        symbol: order.symbol,
        openedAt: ts,
        ...positionValues(result.position, 0),
      })
      .returning();
    positionRow = row ?? null;
  }

  const fillPositionId = positionRow?.id ?? prev?.id ?? null;
  const [updatedFill] = await tx
    .update(paperFills)
    .set({
      positionId: fillPositionId,
      realizedPnl: dec(result.realizedPnl),
    })
    .where(eq(paperFills.id, input.id))
    .returning();

  const instrument = paperInstrumentKey(order.source, order.symbol);
  if (input.fee > 0) {
    await insertLedger(
      tx,
      wallet.id,
      ledgerEntry({
        epoch: wallet.epoch,
        type: 'fee',
        amount: -input.fee,
        ref: input.id,
        instrument,
        ts: input.ts,
      }),
      {
        fillId: input.id,
        ...(fillPositionId ? { positionId: fillPositionId } : {}),
      },
    );
  }
  if (result.closedQty > 0 && prev) {
    await insertLedger(
      tx,
      wallet.id,
      ledgerEntry({
        epoch: wallet.epoch,
        type: 'realized',
        amount: result.realizedPnl,
        ref: input.id,
        instrument,
        ts: input.ts,
      }),
      { fillId: input.id, positionId: prev.id },
    );
  }

  const avgFillPrice =
    (order.filledQuantity * (order.avgFillPrice ?? 0) +
      input.qty * input.price) /
    filledQuantity;
  const status: OrderStatus =
    order.quantity === null || filledQuantity >= order.quantity
      ? 'filled'
      : 'partiallyFilled';
  const [orderRow] = await tx
    .update(paperOrders)
    .set({
      filledQuantity: dec(filledQuantity),
      avgFillPrice: dec(avgFillPrice),
      fee: dec(roundMoney(order.fee + input.fee)),
      status,
      updatedAt: sql`now()`,
    })
    .where(eq(paperOrders.id, order.id))
    .returning();
  if (!updatedFill || !orderRow) {
    throw new Error('paper store: fill / order row vanished inside the lock');
  }

  return {
    applied: true,
    fill: toFill(updatedFill),
    order: toOrder(orderRow),
    position: positionRow ? toPosition(positionRow) : null,
    realizedPnl: result.realizedPnl,
    closedQty: result.closedQty,
    openedQty: result.openedQty,
    isolatedMarginDelta: result.isolatedMarginDelta,
  };
}

export type RecordOptionFillResult =
  | { applied: false }
  | {
      applied: true;
      fill: StoredPaperFill;
      order: StoredPaperOrder;
      position: StoredPaperPosition | null;
      realizedPnl: number;
    };

export async function recordOptionFill(
  tx: Tx,
  wallet: PaperWallet,
  input: PaperFillInput & { currency: PaperCoinCurrency },
): Promise<RecordOptionFillResult> {
  const order = await readOrder(tx, wallet.id, input.orderId);
  if (!order) {
    throw new Error(`paper store: order ${input.orderId} not in this wallet`);
  }
  if (order.marketType !== 'option') {
    throw new Error(`paper store: ${order.id} is not an option order`);
  }
  if (
    !(PAPER_LIVE_ORDER_STATUSES as readonly string[]).includes(order.status)
  ) {
    throw new Error(
      `paper store: fill ${input.id} on ${order.status} order ${order.id}`,
    );
  }
  const filledQuantity = roundQty(order.filledQuantity + input.qty);
  if (order.quantity !== null && filledQuantity > order.quantity) {
    throw new Error(
      `paper store: fill ${input.id} overfills order ${order.id} (${filledQuantity} > ${order.quantity})`,
    );
  }
  const ts = new Date(input.ts);

  const [fillRow] = await tx
    .insert(paperFills)
    .values({
      id: input.id,
      walletId: wallet.id,
      epoch: wallet.epoch,
      orderId: order.id,
      source: order.source,
      symbol: order.symbol,
      marketType: 'option',
      side: order.side,
      price: dec(input.price),
      qty: dec(input.qty),
      fee: dec(input.fee),
      liquidity: input.liquidity,
      refMid: decOrNull(input.refMid),
      ts,
    })
    .onConflictDoNothing({ target: paperFills.id })
    .returning();
  if (!fillRow) return { applied: false };

  const prev = await readOpenPosition(
    tx,
    wallet.id,
    order.source,
    order.symbol,
  );
  const result = applyOptionFill(
    prev
      ? { qty: prev.position.qty, entryPrice: prev.position.entryPrice }
      : null,
    { side: order.side, qty: input.qty, price: input.price },
  );

  let positionRow: typeof paperPositions.$inferSelect | null = null;
  const realized = roundMoney((prev?.realizedPnl ?? 0) + result.realizedPnl);
  if (prev && result.position === null) {
    await tx
      .update(paperPositions)
      .set({
        qty: '0',
        realizedPnl: dec(realized),
        closedAt: ts,
        closeReason: 'closed',
        updatedAt: sql`now()`,
      })
      .where(eq(paperPositions.id, prev.id));
  } else if (prev && result.position) {
    const [row] = await tx
      .update(paperPositions)
      .set({
        qty: dec(result.position.qty),
        entryPrice: dec(result.position.entryPrice),
        realizedPnl: dec(realized),
        updatedAt: sql`now()`,
      })
      .where(eq(paperPositions.id, prev.id))
      .returning();
    positionRow = row ?? null;
  } else if (result.position) {
    const [row] = await tx
      .insert(paperPositions)
      .values({
        walletId: wallet.id,
        epoch: wallet.epoch,
        source: order.source,
        symbol: order.symbol,
        marketType: 'option',
        side: 'long',
        qty: dec(result.position.qty),
        entryPrice: dec(result.position.entryPrice),
        marginMode: 'cross',
        leverage: '1',
        isolatedMargin: '0',
        realizedPnl: '0',
        openedAt: ts,
      })
      .returning();
    positionRow = row ?? null;
  }

  const fillPositionId = positionRow?.id ?? prev?.id ?? null;
  const [updatedFill] = await tx
    .update(paperFills)
    .set({
      positionId: fillPositionId,
      realizedPnl: dec(result.realizedPnl),
    })
    .where(eq(paperFills.id, input.id))
    .returning();

  const instrument = paperInstrumentKey(order.source, order.symbol);
  const refs = {
    fillId: input.id,
    ...(fillPositionId ? { positionId: fillPositionId } : {}),
  };
  await insertLedger(
    tx,
    wallet.id,
    ledgerEntry({
      epoch: wallet.epoch,
      type: 'premium',
      amount: result.premium,
      ref: input.id,
      instrument,
      ts: input.ts,
      currency: input.currency,
    }),
    refs,
  );
  if (input.fee > 0) {
    await insertLedger(
      tx,
      wallet.id,
      ledgerEntry({
        epoch: wallet.epoch,
        type: 'fee',
        amount: -input.fee,
        ref: input.id,
        instrument,
        ts: input.ts,
        currency: input.currency,
      }),
      refs,
    );
  }

  const avgFillPrice =
    (order.filledQuantity * (order.avgFillPrice ?? 0) +
      input.qty * input.price) /
    filledQuantity;
  const status: OrderStatus =
    order.quantity === null || filledQuantity >= order.quantity
      ? 'filled'
      : 'partiallyFilled';
  const [orderRow] = await tx
    .update(paperOrders)
    .set({
      filledQuantity: dec(filledQuantity),
      avgFillPrice: dec(avgFillPrice),
      fee: dec(roundMoney(order.fee + input.fee)),
      status,
      updatedAt: sql`now()`,
    })
    .where(eq(paperOrders.id, order.id))
    .returning();
  if (!updatedFill || !orderRow) {
    throw new Error('paper store: fill / order row vanished inside the lock');
  }
  return {
    applied: true,
    fill: toFill(updatedFill),
    order: toOrder(orderRow),
    position: positionRow ? toPosition(positionRow) : null,
    realizedPnl: result.realizedPnl,
  };
}

export interface OpenOptionPosition {
  wallet: PaperWallet;
  position: StoredPaperPosition;
}

export async function readOpenOptionPositionsAll(
  conn: Conn,
): Promise<OpenOptionPosition[]> {
  const rows = await conn
    .select({ p: paperPositions, w: paperWallets })
    .from(paperPositions)
    .innerJoin(
      paperWallets,
      and(
        eq(paperWallets.id, paperPositions.walletId),
        eq(paperWallets.epoch, paperPositions.epoch),
      ),
    )
    .where(
      and(
        isNull(paperPositions.closedAt),
        eq(paperPositions.marketType, 'option'),
      ),
    );
  return rows.map((r) => ({
    wallet: toWallet(r.w),
    position: toPosition(r.p),
  }));
}

export interface LiveOptionOrder {
  wallet: PaperWallet;
  order: StoredPaperOrder;
}

export async function readLiveOptionOrdersAll(
  conn: Conn,
): Promise<LiveOptionOrder[]> {
  const rows = await conn
    .select({ o: paperOrders, w: paperWallets })
    .from(paperOrders)
    .innerJoin(
      paperWallets,
      and(
        eq(paperWallets.id, paperOrders.walletId),
        eq(paperWallets.epoch, paperOrders.epoch),
      ),
    )
    .where(
      and(
        inArray(paperOrders.status, PAPER_LIVE_ORDER_STATUSES),
        eq(paperOrders.marketType, 'option'),
      ),
    )
    .orderBy(asc(paperOrders.createdAt));
  return rows.map((r) => ({ wallet: toWallet(r.w), order: toOrder(r.o) }));
}

export interface OptionSettlementInput {
  positionId: string;
  currency: PaperCoinCurrency;
  deliveryPrice: number;
  gross: number;
  fee: number;
  ts: number;
}

export interface StoredOptionSettlement {
  positionId: string;
  source: PaperSource;
  symbol: string;
  currency: PaperCoinCurrency;
  qty: number;
  deliveryPrice: number;
  gross: number;
  fee: number;
  ts: Date;
}

export type RecordOptionSettlementResult =
  | { applied: false }
  | {
      applied: true;
      settlement: StoredOptionSettlement;
      position: StoredPaperPosition;
    };

export async function recordOptionSettlement(
  tx: Tx,
  wallet: PaperWallet,
  input: OptionSettlementInput,
): Promise<RecordOptionSettlementResult> {
  const [row] = await tx
    .select()
    .from(paperPositions)
    .where(
      and(
        eq(paperPositions.id, input.positionId),
        eq(paperPositions.walletId, wallet.id),
        eq(paperPositions.epoch, wallet.epoch),
        eq(paperPositions.marketType, 'option'),
        isNull(paperPositions.closedAt),
      ),
    );
  if (!row) return { applied: false };
  const position = toPosition(row);
  const ts = new Date(input.ts);
  const [settled] = await tx
    .insert(paperOptionSettlements)
    .values({
      positionId: position.id,
      walletId: wallet.id,
      epoch: wallet.epoch,
      source: position.source,
      symbol: position.symbol,
      currency: input.currency,
      qty: dec(position.position.qty),
      deliveryPrice: dec(input.deliveryPrice),
      gross: dec(input.gross),
      fee: dec(input.fee),
      ts,
    })
    .onConflictDoNothing({ target: paperOptionSettlements.positionId })
    .returning();
  if (!settled) return { applied: false };

  const cost = position.position.qty * position.position.entryPrice;
  const realized = roundMoney(position.realizedPnl + input.gross - cost);
  const [closed] = await tx
    .update(paperPositions)
    .set({
      qty: '0',
      realizedPnl: dec(realized),
      closedAt: ts,
      closeReason: 'expired',
      updatedAt: sql`now()`,
    })
    .where(eq(paperPositions.id, position.id))
    .returning();
  const instrument = paperInstrumentKey(position.source, position.symbol);
  await insertLedger(
    tx,
    wallet.id,
    ledgerEntry({
      epoch: wallet.epoch,
      type: 'settlement',
      amount: input.gross,
      ref: position.id,
      instrument,
      ts: input.ts,
      currency: input.currency,
    }),
    { positionId: position.id },
  );
  if (input.fee > 0) {
    await insertLedger(
      tx,
      wallet.id,
      ledgerEntry({
        epoch: wallet.epoch,
        type: 'fee',
        amount: -input.fee,
        ref: `settle:${position.id}`,
        instrument,
        ts: input.ts,
        currency: input.currency,
      }),
      { positionId: position.id },
    );
  }
  if (!closed) {
    throw new Error('paper store: position vanished inside the lock');
  }
  return {
    applied: true,
    settlement: toSettlement(settled),
    position: toPosition(closed),
  };
}

function toSettlement(
  r: typeof paperOptionSettlements.$inferSelect,
): StoredOptionSettlement {
  return {
    positionId: r.positionId,
    source: asSource(r.source),
    symbol: r.symbol,
    currency: asCurrency(r.currency) as PaperCoinCurrency,
    qty: num(r.qty),
    deliveryPrice: num(r.deliveryPrice),
    gross: num(r.gross),
    fee: num(r.fee),
    ts: r.ts,
  };
}

export async function readOptionSettlements(
  conn: Conn,
  walletId: string,
  epoch: number,
  filter: { since: Date; source?: PaperSource },
): Promise<StoredOptionSettlement[]> {
  const rows = await conn
    .select()
    .from(paperOptionSettlements)
    .where(
      and(
        eq(paperOptionSettlements.walletId, walletId),
        eq(paperOptionSettlements.epoch, epoch),
        gte(paperOptionSettlements.ts, filter.since),
        ...(filter.source
          ? [eq(paperOptionSettlements.source, filter.source)]
          : []),
      ),
    )
    .orderBy(asc(paperOptionSettlements.ts));
  return rows.map(toSettlement);
}

function positionValues(p: PaperPosition, realizedPnl: number) {
  return {
    side: p.side satisfies PositionSide,
    qty: dec(p.qty),
    entryPrice: dec(p.entryPrice),
    marginMode: p.marginMode,
    leverage: dec(p.leverage),
    isolatedMargin: dec(p.isolatedMargin),
    realizedPnl: dec(roundMoney(realizedPnl)),
    updatedAt: sql`now()`,
  };
}

export async function readFills(
  conn: Conn,
  walletId: string,
  epoch: number,
  opts: { limit?: number } = {},
): Promise<StoredPaperFill[]> {
  const rows = await conn
    .select()
    .from(paperFills)
    .where(and(eq(paperFills.walletId, walletId), eq(paperFills.epoch, epoch)))
    .orderBy(desc(paperFills.ts), desc(paperFills.id))
    .limit(opts.limit ?? 100);
  return rows.map(toFill);
}

export interface ResetResult {
  wallet: PaperWallet;
  canceledOrders: number;
  closedPositions: number;
}

export async function resetWallet(
  db: Db,
  userId: string,
  now = Date.now(),
): Promise<ResetResult> {
  return withWalletLock(
    db,
    userId,
    async (tx, wallet) => {
      const at = new Date(now);
      const canceled = await tx
        .update(paperOrders)
        .set({
          status: 'canceled',
          statusReason: 'reset',
          updatedAt: sql`now()`,
        })
        .where(
          and(
            eq(paperOrders.walletId, wallet.id),
            inArray(paperOrders.status, PAPER_LIVE_ORDER_STATUSES),
          ),
        )
        .returning({ id: paperOrders.id });
      const closed = await tx
        .update(paperPositions)
        .set({
          qty: '0',
          isolatedMargin: '0',
          closedAt: at,
          closeReason: 'reset',
          updatedAt: sql`now()`,
        })
        .where(
          and(
            eq(paperPositions.walletId, wallet.id),
            isNull(paperPositions.closedAt),
          ),
        )
        .returning({ id: paperPositions.id });
      const { epoch, entry } = startEpoch(
        wallet.epoch,
        now,
        wallet.initialBalance,
      );
      const [row] = await tx
        .update(paperWallets)
        .set({ epoch, resetAt: at, updatedAt: sql`now()` })
        .where(eq(paperWallets.id, wallet.id))
        .returning();
      if (!row) throw new Error('paper store: wallet vanished inside the lock');
      await insertLedger(tx, wallet.id, entry, {});
      const next = toWallet(row);
      for (const coin of coinOpeningEntries(epoch, now, next.initialCoins)) {
        await insertLedger(tx, wallet.id, coin, {});
      }
      return {
        wallet: toWallet(row),
        canceledOrders: canceled.length,
        closedPositions: closed.length,
      };
    },
    { now },
  );
}

export async function lockLiquidity(
  tx: Tx,
  source: PaperSource,
  symbol: string,
  now: number,
): Promise<ConsumedLevel[]> {
  await tx
    .insert(paperLiquidityConsumption)
    .values({ source, symbol, consumed: [] })
    .onConflictDoNothing();
  const [row] = await tx
    .select({ consumed: paperLiquidityConsumption.consumed })
    .from(paperLiquidityConsumption)
    .where(
      and(
        eq(paperLiquidityConsumption.source, source),
        eq(paperLiquidityConsumption.symbol, symbol),
      ),
    )
    .for('update');
  const consumed: ConsumedLevel[] = row?.consumed ?? [];
  return pruneConsumed(consumed, now);
}

export async function saveLiquidity(
  tx: Tx,
  source: PaperSource,
  symbol: string,
  consumed: readonly ConsumedLevel[],
  now: number,
): Promise<void> {
  const pruned: ConsumedLevel[] = pruneConsumed(consumed, now);
  await tx
    .update(paperLiquidityConsumption)
    .set({ consumed: pruned, updatedAt: sql`now()` })
    .where(
      and(
        eq(paperLiquidityConsumption.source, source),
        eq(paperLiquidityConsumption.symbol, symbol),
      ),
    );
}

export async function advanceMarketCursor(
  conn: Conn,
  source: PaperSource,
  symbol: string,
  ts: number,
): Promise<void> {
  const at = new Date(ts);
  await conn
    .insert(paperMarketCursors)
    .values({ source, symbol, cursorTs: at })
    .onConflictDoUpdate({
      target: [paperMarketCursors.source, paperMarketCursors.symbol],
      set: {
        cursorTs: sql`greatest(${paperMarketCursors.cursorTs}, excluded.cursor_ts)`,
        updatedAt: sql`now()`,
      },
    });
}

export async function readMarketCursor(
  conn: Conn,
  source: PaperSource,
  symbol: string,
): Promise<number | null> {
  const [row] = await conn
    .select({ cursorTs: paperMarketCursors.cursorTs })
    .from(paperMarketCursors)
    .where(
      and(
        eq(paperMarketCursors.source, source),
        eq(paperMarketCursors.symbol, symbol),
      ),
    );
  return row ? row.cursorTs.getTime() : null;
}

export async function recordEquitySnapshot(
  conn: Conn,
  wallet: Pick<PaperWallet, 'id' | 'epoch'>,
  point: { ts: number; balance: number; equity: number; unrealizedPnl: number },
): Promise<void> {
  await conn
    .insert(paperEquitySnapshots)
    .values({
      walletId: wallet.id,
      epoch: wallet.epoch,
      ts: new Date(point.ts),
      balance: dec(point.balance),
      equity: dec(point.equity),
      unrealizedPnl: dec(point.unrealizedPnl),
    })
    .onConflictDoNothing();
}

export async function readOrderByClientOrderId(
  conn: Conn,
  walletId: string,
  clientOrderId: string,
): Promise<StoredPaperOrder | null> {
  const [row] = await conn
    .select()
    .from(paperOrders)
    .where(
      and(
        eq(paperOrders.walletId, walletId),
        eq(paperOrders.clientOrderId, clientOrderId),
      ),
    );
  return row ? toOrder(row) : null;
}

export async function readChildOrders(
  conn: Conn,
  walletId: string,
  parentOrderId: string,
): Promise<StoredPaperOrder[]> {
  const rows = await conn
    .select()
    .from(paperOrders)
    .where(
      and(
        eq(paperOrders.walletId, walletId),
        eq(paperOrders.parentOrderId, parentOrderId),
      ),
    )
    .orderBy(asc(paperOrders.createdAt));
  return rows.map(toOrder);
}

export async function readOrdersByIds(
  conn: Conn,
  walletId: string,
  ids: readonly string[],
): Promise<StoredPaperOrder[]> {
  if (ids.length === 0) return [];
  const rows = await conn
    .select()
    .from(paperOrders)
    .where(
      and(
        eq(paperOrders.walletId, walletId),
        inArray(paperOrders.id, [...ids]),
      ),
    );
  return rows.map(toOrder);
}

export async function readOrdersUpdatedSince(
  conn: Conn,
  wallet: Pick<PaperWallet, 'id' | 'epoch'>,
  since: Date,
  opts: {
    source?: PaperSource;
    marketType?: PaperMarketType;
    limit?: number;
  } = {},
): Promise<StoredPaperOrder[]> {
  const rows = await conn
    .select()
    .from(paperOrders)
    .where(
      and(
        eq(paperOrders.walletId, wallet.id),
        eq(paperOrders.epoch, wallet.epoch),
        gte(paperOrders.updatedAt, since),
        ...(opts.source ? [eq(paperOrders.source, opts.source)] : []),
        ...(opts.marketType
          ? [eq(paperOrders.marketType, opts.marketType)]
          : []),
      ),
    )
    .orderBy(desc(paperOrders.updatedAt))
    .limit(opts.limit ?? 500);
  return rows.map(toOrder);
}

export async function readFillsBetween(
  conn: Conn,
  walletId: string,
  epoch: number,
  range: {
    since: Date;
    until?: Date;
    source?: PaperSource;
    marketType?: PaperMarketType;
    limit?: number;
  },
): Promise<StoredPaperFill[]> {
  const rows = await conn
    .select()
    .from(paperFills)
    .where(
      and(
        eq(paperFills.walletId, walletId),
        eq(paperFills.epoch, epoch),
        gte(paperFills.ts, range.since),
        ...(range.until ? [lte(paperFills.ts, range.until)] : []),
        ...(range.source ? [eq(paperFills.source, range.source)] : []),
        ...(range.marketType
          ? [eq(paperFills.marketType, range.marketType)]
          : []),
      ),
    )
    .orderBy(asc(paperFills.ts), asc(paperFills.id))
    .limit(range.limit ?? 1000);
  return rows.map(toFill);
}

export async function readOpenPositionOf(
  conn: Conn,
  walletId: string,
  source: PaperSource,
  symbol: string,
): Promise<StoredPaperPosition | null> {
  const [row] = await conn
    .select()
    .from(paperPositions)
    .where(
      and(
        eq(paperPositions.walletId, walletId),
        eq(paperPositions.source, source),
        eq(paperPositions.symbol, symbol),
        isNull(paperPositions.closedAt),
      ),
    );
  return row ? toPosition(row) : null;
}

export async function readLedgerRows(
  conn: Conn,
  walletId: string,
  epoch: number,
  filter: {
    type: PaperLedgerEntry['type'];
    since: Date;
    currency?: PaperCurrency;
  },
): Promise<(PaperLedgerEntry & { positionId: string | null })[]> {
  const rows = await conn
    .select()
    .from(paperLedger)
    .where(
      and(
        eq(paperLedger.walletId, walletId),
        eq(paperLedger.epoch, epoch),
        eq(paperLedger.type, filter.type),
        gte(paperLedger.ts, filter.since),
        filter.currency ? eq(paperLedger.currency, filter.currency) : undefined,
      ),
    )
    .orderBy(asc(paperLedger.ts));
  return rows.map((r) => ({ ...toLedgerEntry(r), positionId: r.positionId }));
}

export interface PaperOrderPatch {
  price?: number | null;
  quantity?: number | null;
  orderType?: 'market' | 'limit';
  triggerPrice?: number;
  triggerSource?: PaperTriggerSource;
  triggerDirection?: TriggerDirection;
}

export async function readFillById(
  conn: Conn,
  walletId: string,
  fillId: string,
): Promise<StoredPaperFill | null> {
  const [row] = await conn
    .select()
    .from(paperFills)
    .where(and(eq(paperFills.id, fillId), eq(paperFills.walletId, walletId)));
  return row ? toFill(row) : null;
}

export async function amendLiveOrder(
  tx: Tx,
  wallet: PaperWallet,
  orderId: string,
  patch: PaperOrderPatch,
): Promise<StoredPaperOrder | null> {
  const [row] = await tx
    .update(paperOrders)
    .set({
      ...(patch.price === undefined ? {} : { price: decOrNull(patch.price) }),
      ...(patch.quantity === undefined
        ? {}
        : { quantity: decOrNull(patch.quantity) }),
      ...(patch.orderType === undefined ? {} : { orderType: patch.orderType }),
      ...(patch.triggerPrice === undefined
        ? {}
        : { triggerPrice: dec(patch.triggerPrice) }),
      ...(patch.triggerSource === undefined
        ? {}
        : { triggerSource: patch.triggerSource }),
      ...(patch.triggerDirection === undefined
        ? {}
        : { triggerDirection: patch.triggerDirection }),
      updatedAt: sql`now()`,
    })
    .where(
      and(
        eq(paperOrders.id, orderId),
        eq(paperOrders.walletId, wallet.id),
        inArray(paperOrders.status, PAPER_LIVE_ORDER_STATUSES),
      ),
    )
    .returning();
  return row ? toOrder(row) : null;
}

export async function updateOpenPosition(
  tx: Tx,
  wallet: PaperWallet,
  positionId: string,
  patch: { leverage?: number; isolatedMargin?: number },
): Promise<StoredPaperPosition | null> {
  const [row] = await tx
    .update(paperPositions)
    .set({
      ...(patch.leverage === undefined
        ? {}
        : { leverage: dec(patch.leverage) }),
      ...(patch.isolatedMargin === undefined
        ? {}
        : { isolatedMargin: dec(roundMoney(patch.isolatedMargin)) }),
      updatedAt: sql`now()`,
    })
    .where(
      and(
        eq(paperPositions.id, positionId),
        eq(paperPositions.walletId, wallet.id),
        isNull(paperPositions.closedAt),
      ),
    )
    .returning();
  return row ? toPosition(row) : null;
}

export async function readAllWallets(conn: Conn): Promise<PaperWallet[]> {
  const rows = await conn.select().from(paperWallets);
  return rows.map(toWallet);
}

export async function readActiveWallets(conn: Conn): Promise<PaperWallet[]> {
  const rows = await conn
    .select()
    .from(paperWallets)
    .where(
      sql`exists (select 1 from ${paperOrders} o where o.wallet_id = ${paperWallets.id} and o.epoch = ${paperWallets.epoch} and o.status in ('pending','open','partiallyFilled'))
       or exists (select 1 from ${paperPositions} p where p.wallet_id = ${paperWallets.id} and p.closed_at is null)`,
    );
  return rows.map(toWallet);
}

export interface PaperInstrument {
  source: PaperSource;
  symbol: string;
}

export async function readActiveInstruments(
  conn: Conn,
): Promise<PaperInstrument[]> {
  const rows = await conn.execute<{ source: string; symbol: string }>(sql`
    select distinct o.source::text as source, o.symbol
      from ${paperOrders} o
      join ${paperWallets} w on w.id = o.wallet_id and w.epoch = o.epoch
     where o.status in ('pending','open','partiallyFilled')
       and o.market_type = 'perp'
    union
    select distinct p.source::text as source, p.symbol
      from ${paperPositions} p
     where p.closed_at is null
       and p.market_type = 'perp'
  `);
  return [...rows].map((r) => ({
    source: asSource(r.source),
    symbol: r.symbol,
  }));
}

export async function readOpenPositionsOn(
  conn: Conn,
  source: PaperSource,
  symbol: string,
): Promise<StoredPaperPosition[]> {
  const rows = await conn
    .select()
    .from(paperPositions)
    .where(
      and(
        eq(paperPositions.source, source),
        eq(paperPositions.symbol, symbol),
        isNull(paperPositions.closedAt),
        eq(paperPositions.marketType, 'perp'),
      ),
    );
  return rows.map(toPosition);
}

export async function readWalletById(
  conn: Conn,
  walletId: string,
): Promise<PaperWallet | null> {
  const [row] = await conn
    .select()
    .from(paperWallets)
    .where(eq(paperWallets.id, walletId));
  return row ? toWallet(row) : null;
}

export function liquidationIds(positionId: string): {
  clientOrderId: string;
  fillId: string;
  ledgerRef: string;
} {
  return {
    clientOrderId: `liq-${positionId}`,
    fillId: `liq:${positionId}`,
    ledgerRef: positionId,
  };
}

export interface LiquidationBooking {
  position: StoredPaperPosition;
  price: number;
  realizedPnl: number;
  fee: number;
  ts: number;
}

export type RecordLiquidationResult =
  | { applied: false }
  | { applied: true; order: StoredPaperOrder; fill: StoredPaperFill };

export async function recordLiquidation(
  tx: Tx,
  wallet: PaperWallet,
  input: LiquidationBooking,
): Promise<RecordLiquidationResult> {
  const p = input.position;
  const at = new Date(input.ts);
  const ids = liquidationIds(p.id);
  const [closed] = await tx
    .update(paperPositions)
    .set({
      qty: '0',
      isolatedMargin: '0',
      realizedPnl: dec(roundMoney(p.realizedPnl + input.realizedPnl)),
      closedAt: at,
      closeReason: 'liquidated',
      updatedAt: sql`now()`,
    })
    .where(
      and(
        eq(paperPositions.id, p.id),
        eq(paperPositions.walletId, wallet.id),
        isNull(paperPositions.closedAt),
      ),
    )
    .returning({ id: paperPositions.id });
  if (!closed) return { applied: false };

  const side: OrderSide = p.position.side === 'long' ? 'sell' : 'buy';
  const [orderRow] = await tx
    .insert(paperOrders)
    .values({
      walletId: wallet.id,
      epoch: wallet.epoch,
      source: p.source,
      symbol: p.symbol,
      clientOrderId: ids.clientOrderId,
      kind: 'regular',
      side,
      orderType: 'market',
      timeInForce: null,
      price: null,
      quantity: dec(p.position.qty),
      reduceOnly: true,
      leverage: dec(p.position.leverage),
      marginMode: p.position.marginMode,
      status: 'filled',
      statusReason: 'liquidation',
      filledQuantity: dec(p.position.qty),
      avgFillPrice: dec(input.price),
      fee: dec(input.fee),
    })
    .returning();
  if (!orderRow) throw new Error('paper store: liquidation order not written');
  const [fillRow] = await tx
    .insert(paperFills)
    .values({
      id: ids.fillId,
      walletId: wallet.id,
      epoch: wallet.epoch,
      orderId: orderRow.id,
      positionId: p.id,
      source: p.source,
      symbol: p.symbol,
      side,
      price: dec(input.price),
      qty: dec(p.position.qty),
      fee: dec(input.fee),
      liquidity: 'taker',
      refMid: null,
      realizedPnl: dec(input.realizedPnl),
      ts: at,
    })
    .returning();
  if (!fillRow) throw new Error('paper store: liquidation fill not written');

  const instrument = paperInstrumentKey(p.source, p.symbol);
  await insertLedger(
    tx,
    wallet.id,
    ledgerEntry({
      epoch: wallet.epoch,
      type: 'liquidation',
      amount: input.realizedPnl,
      ref: ids.ledgerRef,
      instrument,
      ts: input.ts,
    }),
    { fillId: ids.fillId, positionId: p.id },
  );
  if (input.fee > 0) {
    await insertLedger(
      tx,
      wallet.id,
      ledgerEntry({
        epoch: wallet.epoch,
        type: 'fee',
        amount: -input.fee,
        ref: ids.fillId,
        instrument,
        ts: input.ts,
      }),
      { fillId: ids.fillId, positionId: p.id },
    );
  }
  return { applied: true, order: toOrder(orderRow), fill: toFill(fillRow) };
}

export type PaperCloseReason =
  | 'closed'
  | 'flipped'
  | 'liquidated'
  | 'reset'
  | 'expired';

export async function readEpochPositions(
  conn: Conn,
  walletId: string,
  epoch: number,
): Promise<
  (StoredPaperPosition & {
    closedAt: Date | null;
    closeReason: PaperCloseReason | null;
  })[]
> {
  const rows = await conn
    .select()
    .from(paperPositions)
    .where(
      and(
        eq(paperPositions.walletId, walletId),
        eq(paperPositions.epoch, epoch),
        eq(paperPositions.marketType, 'perp'),
      ),
    )
    .orderBy(asc(paperPositions.openedAt));
  return rows.map((r) => ({
    ...toPosition(r),
    closedAt: r.closedAt,
    closeReason: r.closeReason,
  }));
}

export async function readEpochFills(
  conn: Conn,
  walletId: string,
  epoch: number,
): Promise<StoredPaperFill[]> {
  const rows = await conn
    .select()
    .from(paperFills)
    .where(
      and(
        eq(paperFills.walletId, walletId),
        eq(paperFills.epoch, epoch),
        eq(paperFills.marketType, 'perp'),
      ),
    )
    .orderBy(asc(paperFills.ts), asc(paperFills.id));
  return rows.map(toFill);
}

export async function readEpochLedger(
  conn: Conn,
  walletId: string,
  epoch: number,
  currency: PaperCurrency = PAPER_QUOTE,
): Promise<(PaperLedgerEntry & { positionId: string | null })[]> {
  const rows = await conn
    .select()
    .from(paperLedger)
    .where(
      and(
        eq(paperLedger.walletId, walletId),
        eq(paperLedger.epoch, epoch),
        eq(paperLedger.currency, currency),
      ),
    )
    .orderBy(asc(paperLedger.ts), asc(paperLedger.createdAt));
  return rows.map((r) => ({ ...toLedgerEntry(r), positionId: r.positionId }));
}

export async function readEquitySnapshots(
  conn: Conn,
  walletId: string,
  epoch: number,
): Promise<{ ts: number; balance: number; equity: number }[]> {
  const rows = await conn
    .select()
    .from(paperEquitySnapshots)
    .where(
      and(
        eq(paperEquitySnapshots.walletId, walletId),
        eq(paperEquitySnapshots.epoch, epoch),
      ),
    )
    .orderBy(asc(paperEquitySnapshots.ts));
  return rows.map((r) => ({
    ts: r.ts.getTime(),
    balance: num(r.balance),
    equity: num(r.equity),
  }));
}

export async function readEpochStopLossOrders(
  conn: Conn,
  walletId: string,
  epoch: number,
): Promise<StoredPaperOrder[]> {
  const rows = await conn
    .select()
    .from(paperOrders)
    .where(
      and(
        eq(paperOrders.walletId, walletId),
        eq(paperOrders.epoch, epoch),
        eq(paperOrders.tpslRole, 'sl'),
      ),
    )
    .orderBy(asc(paperOrders.createdAt));
  return rows.map(toOrder);
}

export interface PaperEpochSummary {
  epoch: number;
  startBalance: number;
  startedAt: Date;
  balance: number;
}

export async function readEpochSummaries(
  conn: Conn,
  walletId: string,
): Promise<PaperEpochSummary[]> {
  const rows = await conn
    .select({
      epoch: paperLedger.epoch,
      balance: sql<string>`coalesce(sum(${paperLedger.amount}), 0)::text`,
      startBalance: sql<string>`coalesce(sum(${paperLedger.amount}) filter (where ${paperLedger.type} = 'reset'), 0)::text`,
      startedAt: sql<string>`(extract(epoch from min(${paperLedger.ts}) filter (where ${paperLedger.type} = 'reset')) * 1000)::bigint::text`,
    })
    .from(paperLedger)
    .where(
      and(
        eq(paperLedger.walletId, walletId),
        eq(paperLedger.currency, PAPER_QUOTE),
      ),
    )
    .groupBy(paperLedger.epoch)
    .orderBy(asc(paperLedger.epoch));
  return rows.map((r) => ({
    epoch: r.epoch,
    startBalance: roundMoney(num(r.startBalance)),
    startedAt: new Date(Number(r.startedAt)),
    balance: roundMoney(num(r.balance)),
  }));
}
