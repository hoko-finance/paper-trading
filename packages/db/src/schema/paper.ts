import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  check,
  index,
  integer,
  jsonb,
  numeric,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { exchangeIdEnum, hoko, orderStatusEnum } from './hoko';
import { users } from './users';

export interface PaperConsumedLevelRow {
  book: 'bids' | 'asks';
  price: number;
  size: number;
  ts: number;
}

const PAPER_CURRENCIES_SQL = sql.raw(`('USDT','BTC','ETH')`);

const PAPER_MARKET_TYPES_SQL = sql.raw(`('perp','option')`);
const paperMarketType = () =>
  text('market_type', { enum: ['perp', 'option'] })
    .notNull()
    .default('perp');

const PAPER_SOURCES_SQL = sql.raw(`('okx','bitget','deribit')`);

export const paperWallets = hoko.table(
  'paper_wallets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .unique()
      .references(() => users.id),
    epoch: integer('epoch').notNull().default(1),
    initialBalance: numeric('initial_balance').notNull(),
    initialBtc: numeric('initial_btc').notNull().default('10'),
    initialEth: numeric('initial_eth').notNull().default('100'),
    resetAt: timestamp('reset_at', { withTimezone: true, precision: 3 }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    check('paper_wallets_epoch_chk', sql`${t.epoch} >= 1`),
    check('paper_wallets_initial_balance_chk', sql`${t.initialBalance} > 0`),
    check(
      'paper_wallets_initial_coins_chk',
      sql`${t.initialBtc} >= 0 and ${t.initialEth} >= 0`,
    ),
  ],
);

export const paperOrders = hoko.table(
  'paper_orders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    walletId: uuid('wallet_id')
      .notNull()
      .references(() => paperWallets.id),
    epoch: integer('epoch').notNull(),
    source: exchangeIdEnum('source').notNull(),
    symbol: text('symbol').notNull(),
    marketType: paperMarketType(),
    clientOrderId: text('client_order_id').notNull(),
    kind: text('kind', {
      enum: ['regular', 'plan', 'attached_tpsl', 'position_tpsl'],
    }).notNull(),
    side: text('side', { enum: ['buy', 'sell'] }).notNull(),
    orderType: text('order_type', { enum: ['market', 'limit'] }).notNull(),
    timeInForce: text('time_in_force', {
      enum: ['gtc', 'ioc', 'fok', 'post_only'],
    }),
    price: numeric('price'),
    quantity: numeric('quantity'),
    triggerPrice: numeric('trigger_price'),
    triggerSource: text('trigger_source', { enum: ['last', 'mark'] }),
    triggerDirection: text('trigger_direction', { enum: ['rise', 'fall'] }),
    tpslRole: text('tpsl_role', { enum: ['tp', 'sl'] }),
    parentOrderId: uuid('parent_order_id').references(
      (): AnyPgColumn => paperOrders.id,
    ),
    reduceOnly: boolean('reduce_only').notNull().default(false),
    leverage: numeric('leverage').notNull(),
    marginMode: text('margin_mode', { enum: ['cross', 'isolated'] }).notNull(),
    status: orderStatusEnum('status').notNull(),
    statusReason: text('status_reason'),
    filledQuantity: numeric('filled_quantity').notNull().default('0'),
    avgFillPrice: numeric('avg_fill_price'),
    fee: numeric('fee').notNull().default('0'),
    triggeredAt: timestamp('triggered_at', {
      withTimezone: true,
      precision: 3,
    }),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('paper_orders_wallet_cloid_uq').on(t.walletId, t.clientOrderId),
    index('paper_orders_live_instrument_idx')
      .on(t.source, t.symbol)
      .where(sql`${t.status} in ('pending','open','partiallyFilled')`),
    index('paper_orders_wallet_created_idx').on(t.walletId, t.createdAt),
    index('paper_orders_parent_idx')
      .on(t.parentOrderId)
      .where(sql`${t.parentOrderId} is not null`),
    check('paper_orders_source_chk', sql`${t.source} in ${PAPER_SOURCES_SQL}`),
    check(
      'paper_orders_quantity_chk',
      sql`(${t.quantity} is null and ${t.kind} = 'position_tpsl') or ${t.quantity} > 0`,
    ),
    check(
      'paper_orders_limit_price_chk',
      sql`(${t.orderType} = 'limit') = (${t.price} is not null)`,
    ),
    check(
      'paper_orders_trigger_chk',
      sql`(${t.kind} = 'regular') = (${t.triggerPrice} is null)`,
    ),
    check('paper_orders_leverage_chk', sql`${t.leverage} >= 1`),
    check(
      'paper_orders_market_type_chk',
      sql`${t.marketType} in ${PAPER_MARKET_TYPES_SQL}`,
    ),
  ],
);

export const paperPositions = hoko.table(
  'paper_positions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    walletId: uuid('wallet_id')
      .notNull()
      .references(() => paperWallets.id),
    epoch: integer('epoch').notNull(),
    source: exchangeIdEnum('source').notNull(),
    symbol: text('symbol').notNull(),
    marketType: paperMarketType(),
    side: text('side', { enum: ['long', 'short'] }).notNull(),
    qty: numeric('qty').notNull(),
    entryPrice: numeric('entry_price').notNull(),
    marginMode: text('margin_mode', { enum: ['cross', 'isolated'] }).notNull(),
    leverage: numeric('leverage').notNull(),
    isolatedMargin: numeric('isolated_margin').notNull().default('0'),
    realizedPnl: numeric('realized_pnl').notNull().default('0'),
    openedAt: timestamp('opened_at', {
      withTimezone: true,
      precision: 3,
    }).notNull(),
    closedAt: timestamp('closed_at', { withTimezone: true, precision: 3 }),
    closeReason: text('close_reason', {
      enum: ['closed', 'flipped', 'liquidated', 'reset', 'expired'],
    }),
    updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('paper_positions_open_uq')
      .on(t.walletId, t.source, t.symbol)
      .where(sql`${t.closedAt} is null`),
    index('paper_positions_open_instrument_idx')
      .on(t.source, t.symbol)
      .where(sql`${t.closedAt} is null`),
    check(
      'paper_positions_source_chk',
      sql`${t.source} in ${PAPER_SOURCES_SQL}`,
    ),
    check(
      'paper_positions_open_qty_chk',
      sql`(${t.closedAt} is null and ${t.qty} > 0) or (${t.closedAt} is not null and ${t.qty} = 0)`,
    ),
    check(
      'paper_positions_close_reason_chk',
      sql`(${t.closedAt} is null) = (${t.closeReason} is null)`,
    ),
    check('paper_positions_leverage_chk', sql`${t.leverage} >= 1`),
    check(
      'paper_positions_market_type_chk',
      sql`${t.marketType} in ${PAPER_MARKET_TYPES_SQL}`,
    ),
  ],
);

export const paperFills = hoko.table(
  'paper_fills',
  {
    id: text('id').primaryKey(),
    walletId: uuid('wallet_id')
      .notNull()
      .references(() => paperWallets.id),
    epoch: integer('epoch').notNull(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => paperOrders.id),
    positionId: uuid('position_id').references(() => paperPositions.id),
    source: exchangeIdEnum('source').notNull(),
    symbol: text('symbol').notNull(),
    marketType: paperMarketType(),
    side: text('side', { enum: ['buy', 'sell'] }).notNull(),
    price: numeric('price').notNull(),
    qty: numeric('qty').notNull(),
    fee: numeric('fee').notNull(),
    liquidity: text('liquidity', { enum: ['maker', 'taker'] }).notNull(),
    refMid: numeric('ref_mid'),
    realizedPnl: numeric('realized_pnl').notNull().default('0'),
    ts: timestamp('ts', { withTimezone: true, precision: 3 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('paper_fills_wallet_epoch_ts_idx').on(t.walletId, t.epoch, t.ts),
    index('paper_fills_order_idx').on(t.orderId),
    check('paper_fills_qty_chk', sql`${t.qty} > 0 and ${t.price} > 0`),
    check('paper_fills_fee_chk', sql`${t.fee} >= 0`),
    check(
      'paper_fills_market_type_chk',
      sql`${t.marketType} in ${PAPER_MARKET_TYPES_SQL}`,
    ),
  ],
);

export const paperLedger = hoko.table(
  'paper_ledger',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    walletId: uuid('wallet_id')
      .notNull()
      .references(() => paperWallets.id),
    epoch: integer('epoch').notNull(),
    type: text('type', {
      enum: [
        'fee',
        'funding',
        'realized',
        'liquidation',
        'reset',
        'premium',
        'settlement',
      ],
    }).notNull(),
    amount: numeric('amount').notNull(),
    currency: text('currency').notNull().default('USDT'),
    key: text('key').notNull(),
    instrument: text('instrument'),
    fillId: text('fill_id').references(() => paperFills.id),
    positionId: uuid('position_id').references(() => paperPositions.id),
    ts: timestamp('ts', { withTimezone: true, precision: 3 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('paper_ledger_wallet_key_uq').on(t.walletId, t.key),
    index('paper_ledger_wallet_epoch_idx').on(t.walletId, t.epoch),
    check(
      'paper_ledger_currency_chk',
      sql`${t.currency} in ${PAPER_CURRENCIES_SQL}`,
    ),
    check(
      'paper_ledger_sign_chk',
      sql`(${t.type} <> 'fee' or ${t.amount} <= 0) and (${t.type} <> 'reset' or ${t.amount} >= 0)`,
    ),
  ],
);

export const paperOptionSettlements = hoko.table(
  'paper_option_settlements',
  {
    positionId: uuid('position_id')
      .primaryKey()
      .references(() => paperPositions.id),
    walletId: uuid('wallet_id')
      .notNull()
      .references(() => paperWallets.id),
    epoch: integer('epoch').notNull(),
    source: exchangeIdEnum('source').notNull(),
    symbol: text('symbol').notNull(),
    currency: text('currency').notNull(),
    qty: numeric('qty').notNull(),
    deliveryPrice: numeric('delivery_price').notNull(),
    gross: numeric('gross').notNull(),
    fee: numeric('fee').notNull(),
    ts: timestamp('ts', { withTimezone: true, precision: 3 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('paper_option_settlements_wallet_ts_idx').on(t.walletId, t.ts),
    check(
      'paper_option_settlements_source_chk',
      sql`${t.source} in ${PAPER_SOURCES_SQL}`,
    ),
    check(
      'paper_option_settlements_amounts_chk',
      sql`${t.qty} > 0 and ${t.deliveryPrice} > 0 and ${t.gross} >= 0 and ${t.fee} >= 0`,
    ),
  ],
);

export const paperEquitySnapshots = hoko.table(
  'paper_equity_snapshots',
  {
    walletId: uuid('wallet_id')
      .notNull()
      .references(() => paperWallets.id),
    epoch: integer('epoch').notNull(),
    ts: timestamp('ts', { withTimezone: true, precision: 3 }).notNull(),
    balance: numeric('balance').notNull(),
    equity: numeric('equity').notNull(),
    unrealizedPnl: numeric('unrealized_pnl').notNull(),
  },
  (t) => [primaryKey({ columns: [t.walletId, t.epoch, t.ts] })],
);

export const paperMarketCursors = hoko.table(
  'paper_market_cursors',
  {
    source: exchangeIdEnum('source').notNull(),
    symbol: text('symbol').notNull(),
    cursorTs: timestamp('cursor_ts', {
      withTimezone: true,
      precision: 3,
    }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.source, t.symbol] }),
    check(
      'paper_market_cursors_source_chk',
      sql`${t.source} in ${PAPER_SOURCES_SQL}`,
    ),
  ],
);

export const paperLiquidityConsumption = hoko.table(
  'paper_liquidity_consumption',
  {
    source: exchangeIdEnum('source').notNull(),
    symbol: text('symbol').notNull(),
    consumed: jsonb('consumed').$type<PaperConsumedLevelRow[]>().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.source, t.symbol] }),
    check(
      'paper_liquidity_source_chk',
      sql`${t.source} in ${PAPER_SOURCES_SQL}`,
    ),
  ],
);

export const instanceIdentity = hoko.table(
  'instance_identity',
  {
    singleton: boolean('singleton').primaryKey().default(true),
    kind: text('kind', { enum: ['live', 'paper'] }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    check('instance_identity_singleton_chk', sql`${t.singleton}`),
    check('instance_identity_kind_chk', sql`${t.kind} in ('live','paper')`),
  ],
);
