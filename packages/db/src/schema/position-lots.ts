import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  jsonb,
  numeric,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { exchangeAccounts } from './exchange-accounts';
import { exchangeIdEnum, hoko, marketTypeEnum } from './hoko';
import { optionSettlements } from './option-settlements';
import { fills, orders } from './orders';
import { tpslTemplates } from './tpsl-templates';
import { users } from './users';

export const positionLots = hoko.table(
  'position_lots',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    exchangeAccountId: uuid('exchange_account_id')
      .notNull()
      .references(() => exchangeAccounts.id),
    exchange: exchangeIdEnum('exchange').notNull(),
    marketType: marketTypeEnum('market_type').notNull(),
    symbol: text('symbol').notNull(),
    side: text('side', { enum: ['long', 'short'] }).notNull(),
    marginMode: text('margin_mode', { enum: ['cross', 'isolated'] })
      .notNull()
      .default('cross'),
    simulated: boolean('simulated').notNull().default(false),
    source: text('source', { enum: ['hoko', 'external', 'genesis'] }).notNull(),

    openQty: numeric('open_qty').notNull(),
    remainingQty: numeric('remaining_qty').notNull(),
    entryPrice: numeric('entry_price'),
    entryFee: numeric('entry_fee').notNull().default('0'),
    feeCurrency: text('fee_currency'),

    openFillId: uuid('open_fill_id').references(() => fills.id),
    orderId: uuid('order_id').references(() => orders.id),
    templateId: uuid('template_id').references(() => tpslTemplates.id),

    openedAt: timestamp('opened_at', {
      withTimezone: true,
      precision: 3,
    }).notNull(),
    closedAt: timestamp('closed_at', { withTimezone: true, precision: 3 }),
  },
  (t) => [
    uniqueIndex('position_lots_open_fill_uq').on(
      t.exchangeAccountId,
      t.symbol,
      t.side,
      t.marginMode,
      t.openFillId,
    ),
    index('position_lots_open_scan_idx')
      .on(t.exchangeAccountId, t.symbol, t.side, t.openedAt, t.id)
      .where(sql`${t.remainingQty}::numeric > 0`),
    index('position_lots_user_symbol_idx').on(t.userId, t.marketType, t.symbol),
  ],
);

export const positionLotCloses = hoko.table(
  'position_lot_closes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    lotId: uuid('lot_id')
      .notNull()
      .references(() => positionLots.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    exchangeAccountId: uuid('exchange_account_id')
      .notNull()
      .references(() => exchangeAccounts.id),
    exchange: exchangeIdEnum('exchange').notNull(),
    marketType: marketTypeEnum('market_type').notNull(),
    symbol: text('symbol').notNull(),
    side: text('side', { enum: ['long', 'short'] }).notNull(),
    simulated: boolean('simulated').notNull().default(false),

    closeFillId: uuid('close_fill_id').references(() => fills.id),
    closeKind: text('close_kind', {
      enum: ['fill', 'settlement', 'reconcile'],
    })
      .notNull()
      .default('fill'),
    settlementId: uuid('settlement_id').references(() => optionSettlements.id),
    closeOrderId: uuid('close_order_id').references(() => orders.id),
    qty: numeric('qty').notNull(),
    closePrice: numeric('close_price'),
    fee: numeric('fee').notNull().default('0'),
    feeCurrency: text('fee_currency'),

    realizedPnlUsd: numeric('realized_pnl_usd'),
    feeUsd: numeric('fee_usd'),
    realizedPnlCcy: numeric('realized_pnl_ccy'),
    pnlCcy: text('pnl_ccy'),
    pnlUsdRate: numeric('pnl_usd_rate'),
    pnlBasis: text('pnl_basis', { enum: ['attributed', 'unknown'] }).notNull(),
    closedAt: timestamp('closed_at', {
      withTimezone: true,
      precision: 3,
    }).notNull(),
    closeGroupKey: text('close_group_key').notNull(),
  },
  (t) => [
    uniqueIndex('position_lot_closes_lot_fill_uq').on(t.lotId, t.closeFillId),
    uniqueIndex('position_lot_closes_lot_settlement_uq').on(
      t.lotId,
      t.settlementId,
    ),
    index('position_lot_closes_user_closed_idx').on(
      t.userId,
      t.closedAt.desc(),
      t.id.desc(),
    ),
    index('position_lot_closes_lot_idx').on(t.lotId),
    index('position_lot_closes_user_group_idx').on(t.userId, t.closeGroupKey),
    check(
      'position_lot_closes_kind_ref_chk',
      sql`(${t.closeKind} = 'fill' and ${t.closeFillId} is not null)
        or (${t.closeKind} = 'settlement' and ${t.settlementId} is not null)
        or (${t.closeKind} = 'reconcile' and ${t.closeFillId} is null
            and ${t.settlementId} is null)`,
    ),
  ],
);

export interface EquitySnapshotAccount {
  accountId: string;
  equityUsd: string;
  currencies: string[];
}

export const equitySnapshots = hoko.table(
  'equity_snapshots',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    day: text('day').notNull(),
    equityUsd: numeric('equity_usd').notNull(),
    netDepositUsd: numeric('net_deposit_usd'),
    accounts: jsonb('accounts').$type<EquitySnapshotAccount[]>(),
    incompleteAccounts: numeric('incomplete_accounts').notNull().default('0'),
    capturedAt: timestamp('captured_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('equity_snapshots_user_day_uq').on(t.userId, t.day),
    index('equity_snapshots_user_day_idx').on(t.userId, t.day.desc()),
  ],
);
