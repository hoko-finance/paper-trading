import type { schema } from '@hoko/db';
import {
  accountLine,
  bodyLines,
  closePnlFromSnapshot,
  emitNotification,
  exchangeChildResultLine,
  type FillProgress,
  type NotificationAccount,
  type NotifyKey,
  notificationAccount,
  notifyOrderFillInBackground,
  nt,
  type OrderFillHooks,
  optionThreadKey,
  orderThreadKey,
  type PositionThread,
  perpPositionKey,
  pnlLine,
  resolvePositionThreadKey,
  notifyOrderFill as sharedNotifyOrderFill,
} from '@hoko/notifications';
import { displaySymbol, type MarketType } from '@hoko/schemas';
import { trackEvent } from '@hoko/telemetry';
import { publishAccountEvent } from './account-events';
import { db } from './db';

type OrderRow = typeof schema.orders.$inferSelect;

const FILL_HOOKS: OrderFillHooks = {
  onAdvance: (row, fullyFilled) =>
    trackEvent(fullyFilled ? 'order_filled' : 'order_partially_filled', {
      exchange: row.exchange,
      market_type: row.marketType,
      side: row.side,
      simulated: row.simulated,
    }),
};

export type { FillProgress };

export function notifyOrderFill(
  row: OrderRow,
  next: FillProgress,
): Promise<void> {
  return sharedNotifyOrderFill(db, row, next, FILL_HOOKS);
}

export function notifyInlineFill(before: OrderRow, next: FillProgress): void {
  notifyOrderFillInBackground(db, before, next, FILL_HOOKS);
}

export async function notifyOptionExpiry(params: {
  userId: string;
  exchangeAccountId: string;
  symbol: string;
  bucketHours: 24 | 4;
  account: NotificationAccount;
}): Promise<void> {
  const positionKey = `${params.exchangeAccountId}:${params.symbol}`;
  await safeEmit({
    userId: params.userId,
    category: 'expiry',
    render: (lang) => ({
      title: nt(lang, 'expiry-option-expiring-about-hours-h-left', {
        hours: params.bucketHours,
      }),
      body: bodyLines(
        nt(lang, 'expiry-symbol-settles-automatically-expiry-close-early', {
          symbol: params.symbol,
        }),
        accountLine(params.account, lang),
      ),
    }),
    url: '/options',
    dedupeKey: `expiry:${positionKey}:${params.bucketHours}h`,
    threadKey: optionThreadKey(params.exchangeAccountId, params.symbol),
  });
}

const POSITION_SIDE_LABEL: Record<string, NotifyKey> = {
  long: 'reap-long',
  short: 'reap-short',
};

export async function notifyProtectionLegReaped(params: {
  userId: string;
  exchangeAccountId: string;
  exchange: string;
  simulated: boolean;
  symbol: string;
  planOrderId: string;
  positionSide?: 'long' | 'short' | undefined;
  marginMode?: 'cross' | 'isolated' | undefined;
  triggerPrice?: string | undefined;
}): Promise<void> {
  const round =
    params.positionSide && params.marginMode
      ? await resolvePositionThreadKey(
          db,
          perpPositionKey(
            params.exchangeAccountId,
            params.symbol,
            params.positionSide,
            params.marginMode,
          ),
        )
      : undefined;
  if (round && !round.send) return;
  const account = await notificationAccount(
    db,
    params.exchangeAccountId,
    params.exchange,
    params.simulated,
  );
  const side = params.positionSide
    ? POSITION_SIDE_LABEL[params.positionSide]
    : undefined;
  await safeEmit({
    userId: params.userId,
    category: 'tpsl',
    render: (lang) => ({
      title: nt(lang, 'reap-protective-order-auto-canceled-symbol', {
        symbol: displaySymbol(params.symbol),
      }),
      body: bodyLines(
        side
          ? nt(lang, 'reap-side-position-gone-so-reduce-only', {
              side: nt(lang, side),
            })
          : nt(lang, 'reap-there-no-position-left-contract-so'),
        params.triggerPrice
          ? nt(lang, 'reap-canceled-one-triggering-price', {
              price: params.triggerPrice,
            })
          : undefined,
        nt(lang, 'reap-left-place-would-fire-next-position'),
        accountLine(account, lang),
      ),
    }),
    url: '/perps',
    dedupeKey: `tpsl:reaped:${params.exchangeAccountId}:${params.planOrderId}`,
    ...threadKeyOf(
      protectionThreadKey({
        marketType: 'perp',
        exchangeAccountId: params.exchangeAccountId,
        symbol: params.symbol,
        positionThread: round?.send ? round.threadKey : undefined,
      }),
    ),
  });
}

export async function notifyExchangeTriggerExecuted(params: {
  userId: string;
  exchangeAccountId: string;
  exchange: string;
  simulated: boolean;
  marketType: MarketType;
  symbol: string;
  exchangeOrderId: string;
  leg?: 'tp' | 'sl' | undefined;
  reduceOnly: boolean;
  side?: 'buy' | 'sell' | undefined;
  filledQuantity: string;
  avgFillPrice?: string | undefined;
  status?: string | undefined;
  filledAt?: number | undefined;
  parentOrderId?: string | undefined;
  positionThread?: PositionThread | undefined;
}): Promise<void> {
  const account = await notificationAccount(
    db,
    params.exchangeAccountId,
    params.exchange,
    params.simulated,
  );
  const label = params.leg
    ? params.leg === 'tp'
      ? 'cond-take-profit'
      : 'cond-stop-loss'
    : params.reduceOnly
      ? 'claim-protective-order'
      : 'cond-trigger-order';
  const round =
    params.marketType === 'perp' && !params.parentOrderId
      ? params.positionThread
      : undefined;
  if (round && !round.send) return;
  const pnl = params.reduceOnly
    ? await closePnlFromSnapshot(db, {
        exchangeAccountId: params.exchangeAccountId,
        marketType: params.marketType,
        symbol: params.symbol,
        closeSide: params.side,
        closePrice: params.avgFillPrice,
        qty: params.filledQuantity,
        filledAt: params.filledAt,
      })
    : undefined;
  const dedupeKey = `tpsl:exchange-exec:${params.exchangeAccountId}:${params.exchangeOrderId}`;
  const inserted = await safeEmit({
    userId: params.userId,
    category: 'tpsl',
    render: (lang) => ({
      title: nt(lang, 'claim-kind-triggered-symbol', {
        kind: nt(lang, label),
        symbol: displaySymbol(params.symbol),
      }),
      body: bodyLines(
        exchangeChildResultLine(lang, {
          reduceOnly: params.reduceOnly,
          filledQuantity: params.filledQuantity,
          avgFillPrice: params.avgFillPrice,
          status: params.status,
        }),
        pnl ? pnlLine(pnl, lang) : undefined,
        accountLine(account, lang),
      ),
    }),
    url: params.marketType === 'perp' ? '/perps' : '/options',
    dedupeKey,
    ...threadKeyOf(
      protectionThreadKey({
        marketType: params.marketType,
        exchangeAccountId: params.exchangeAccountId,
        symbol: params.symbol,
        ...(params.parentOrderId
          ? { parentOrderId: params.parentOrderId }
          : {}),
        positionThread: round?.send ? round.threadKey : undefined,
      }),
    ),
  });
  if (
    inserted &&
    params.reduceOnly &&
    Number(params.filledQuantity) > 0 &&
    (params.marketType === 'perp' || params.marketType === 'option')
  ) {
    await publishAccountEvent(params.userId, {
      type: 'tpsl-fired',
      id: dedupeKey,
      accountId: params.exchangeAccountId,
      symbol: params.symbol,
      marketType: params.marketType,
      role: params.leg ?? null,
      pnl: pnl?.pnl ?? null,
      ts: Date.now(),
    });
  }
}

export function protectionThreadKey(args: {
  marketType: MarketType;
  exchangeAccountId: string;
  symbol: string;
  parentOrderId?: string;
  positionThread?: string | undefined;
}): string | undefined {
  if (args.marketType === 'option') {
    return optionThreadKey(args.exchangeAccountId, args.symbol);
  }
  if (args.parentOrderId) return orderThreadKey(args.parentOrderId);
  return args.positionThread;
}

const threadKeyOf = (threadKey: string | undefined): { threadKey?: string } =>
  threadKey ? { threadKey } : {};

async function safeEmit(
  event: Parameters<typeof emitNotification>[1],
): Promise<boolean> {
  try {
    return await emitNotification(db, event);
  } catch (error) {
    console.warn(
      `[notify] emit failed category=${event.category} key=${event.dedupeKey}: ${
        error instanceof Error ? error.message : error
      }`,
    );
    return false;
  }
}
