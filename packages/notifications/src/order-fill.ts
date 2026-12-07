import { type Db, schema } from '@hoko/db';
import { type ClosePnl, closePnl } from '@hoko/position-risk';
import { displaySymbol, formatDecimal, type MarketType } from '@hoko/schemas';
import { positionCloseBasis } from '@hoko/tpsl-domain';
import { eq } from 'drizzle-orm';
import { emitNotification } from './emit';
import {
  accountLine,
  bodyLines,
  type NotificationAccount,
  pnlLine,
} from './format';
import { type NotifyKey, type NotifyLang, nt } from './i18n';
import { openPositionRoundByOrder } from './position-thread';
import { optionThreadKey, orderThreadKey } from './thread-key';

const { conditionalOrders, exchangeAccounts } = schema;

type OrderRow = typeof schema.orders.$inferSelect;

export interface FillProgress {
  filledQuantity: string;
  avgFillPrice?: string | null | undefined;
  status: string;
  filledAt?: number | undefined;
}

export interface OrderFillHooks {
  onAdvance?: ((row: OrderRow, fullyFilled: boolean) => void) | undefined;
}

const MARKET_LABEL: Record<string, NotifyKey> = {
  perp: 'fill-perp',
  option: 'fill-option',
  spot: 'fill-spot',
};

const SIDE_LABEL: Record<string, NotifyKey> = {
  buy: 'fill-buy',
  sell: 'fill-sell',
};

export async function notifyOrderFill(
  db: Db,
  row: OrderRow,
  next: FillProgress,
  hooks?: OrderFillHooks,
): Promise<void> {
  try {
    await openRoundOnOpeningFill(db, row, next);
  } catch (error) {
    console.warn(
      `[notify] position round open failed order=${row.id}: ${
        error instanceof Error ? error.message : error
      }`,
    );
  }
  try {
    await emitOrderFill(db, row, next, hooks);
  } catch (error) {
    console.warn(
      `[notify] order fill notify failed order=${row.id}: ${
        error instanceof Error ? error.message : error
      }`,
    );
  }
}

export function notifyOrderFillInBackground(
  db: Db,
  row: OrderRow,
  next: FillProgress,
  hooks?: OrderFillHooks,
): void {
  void notifyOrderFill(db, row, next, hooks);
}

async function openRoundOnOpeningFill(
  db: Db,
  row: OrderRow,
  next: FillProgress,
): Promise<void> {
  if (row.marketType !== 'perp' || row.reduceOnly || !row.marginMode) return;
  if (Number(row.filledQuantity ?? '0') > 0) return;
  if (!(Number(next.filledQuantity ?? '0') > 0)) return;
  await openPositionRoundByOrder(
    db,
    {
      exchangeAccountId: row.exchangeAccountId,
      symbol: row.symbol,
      side: row.side === 'buy' ? 'long' : 'short',
      marginMode: row.marginMode,
    },
    await fillThreadKey(db, row),
    { placedAt: row.createdAt, filledAt: next.filledAt },
  );
}

async function emitOrderFill(
  db: Db,
  row: OrderRow,
  next: FillProgress,
  hooks: OrderFillHooks | undefined,
): Promise<void> {
  const before = Number(row.filledQuantity ?? '0');
  const after = Number(next.filledQuantity ?? '0');
  if (!Number.isFinite(after) || after <= before || after <= 0) return;

  const fullyFilled = next.status === 'filled';
  hooks?.onAdvance?.(row, fullyFilled);

  const quantity = formatDecimal(after, 12);
  const market = MARKET_LABEL[row.marketType];
  const side = SIDE_LABEL[row.side];
  const price = next.avgFillPrice ? ` @ ${next.avgFillPrice}` : '';
  const pnl = row.reduceOnly
    ? await closePnlFromSnapshot(db, {
        exchangeAccountId: row.exchangeAccountId,
        marketType: row.marketType as MarketType,
        symbol: row.symbol,
        closeSide: row.side as 'buy' | 'sell',
        closePrice: next.avgFillPrice,
        qty: after - before,
        filledAt: next.filledAt,
      })
    : undefined;
  const account = await notificationAccount(
    db,
    row.exchangeAccountId,
    row.exchange,
    row.simulated,
  );

  await emitNotification(db, {
    userId: row.userId,
    category: 'fill',
    render: (lang) => ({
      title: nt(lang, 'fill-title', {
        status: nt(lang, fullyFilled ? 'fill-filled' : 'fill-partially-filled'),
        symbol: displaySymbol(row.symbol),
      }),
      body: bodyLines(
        nt(lang, 'fill-body', {
          market: market ? nt(lang, market) : row.marketType,
          side: side ? nt(lang, side) : row.side,
          quantity,
          price,
        }),
        pnl ? pnlLine(pnl, lang) : undefined,
        accountLine(account, lang),
      ),
    }),
    url: row.marketType === 'perp' ? '/perps' : '/options',
    dedupeKey: `fill:${row.id}:${quantity}`,
    threadKey: await fillThreadKey(db, row),
  });
}

export async function notificationAccount(
  db: Db,
  exchangeAccountId: string,
  exchange: string,
  simulated: boolean,
): Promise<NotificationAccount> {
  const row = await db.query.exchangeAccounts
    .findFirst({
      columns: { apiKeyMasked: true },
      where: eq(exchangeAccounts.id, exchangeAccountId),
    })
    .catch(() => undefined);
  return { exchange, apiKeyMasked: row?.apiKeyMasked ?? null, simulated };
}

async function fillThreadKey(db: Db, row: OrderRow): Promise<string> {
  if (row.marketType === 'option') {
    return optionThreadKey(row.exchangeAccountId, row.symbol);
  }
  if (!row.conditionalOrderId) {
    return orderThreadKey(row.parentOrderId ?? row.id) ?? `order:${row.id}`;
  }
  const leg = await db.query.conditionalOrders
    .findFirst({
      columns: { groupId: true, sourceOrderId: true },
      where: eq(conditionalOrders.id, row.conditionalOrderId),
    })
    .catch((error: unknown) => {
      console.warn(
        `[notify] thread anchor lookup failed order=${row.id} leg=${row.conditionalOrderId}: ${
          error instanceof Error ? error.message : error
        }`,
      );
      return undefined;
    });
  const anchor = leg?.groupId ?? leg?.sourceOrderId;
  if (leg && !anchor) {
    console.warn(
      `[notify] thread anchor missing on leg order=${row.id} leg=${row.conditionalOrderId}`,
    );
  }
  return orderThreadKey(anchor ?? row.id) ?? `order:${row.id}`;
}

export async function closePnlFromSnapshot(
  db: Db,
  params: {
    exchangeAccountId: string;
    marketType: MarketType;
    symbol: string;
    closeSide: 'buy' | 'sell' | undefined;
    closePrice: string | null | undefined;
    qty: string | number | undefined;
    filledAt: number | undefined;
  },
): Promise<ClosePnl | undefined> {
  if (!params.closeSide || !params.closePrice) return undefined;
  const positionSide = params.closeSide === 'sell' ? 'long' : 'short';
  const basis = await positionCloseBasis(db, {
    exchangeAccountId: params.exchangeAccountId,
    marketType: params.marketType,
    symbol: params.symbol,
    side: positionSide,
    notAfter: params.filledAt,
  });
  if (basis === undefined) return undefined;
  return closePnl({
    ref: { marketType: params.marketType, symbol: params.symbol },
    positionSide,
    entryPrice: basis.entryPrice,
    closePrice: params.closePrice,
    qty: params.qty,
    leverage: basis.leverage,
  });
}

const TERMINAL_WITHOUT_FILL = new Set(['canceled', 'expired', 'rejected']);

export function exchangeChildResultLine(
  lang: NotifyLang,
  params: {
    reduceOnly: boolean;
    filledQuantity: string;
    avgFillPrice?: string | undefined;
    status?: string | undefined;
  },
): string {
  if (Number(params.filledQuantity) > 0) {
    return nt(lang, 'claim-exchange-action-quantity-price-per-strategy', {
      action: nt(lang, params.reduceOnly ? 'claim-closed' : 'claim-opened'),
      quantity: params.filledQuantity,
      price: params.avgFillPrice
        ? nt(lang, 'claim-at-price', { price: params.avgFillPrice })
        : '',
    });
  }
  if (params.status && TERMINAL_WITHOUT_FILL.has(params.status)) {
    return nt(
      lang,
      params.reduceOnly
        ? 'fail-claimed-close-canceled-unfilled'
        : 'fail-claimed-order-canceled-unfilled',
    );
  }
  return nt(lang, 'claim-exchange-placed-order-see-order-list');
}
