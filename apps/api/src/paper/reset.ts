import { getAdapter } from '@hoko/exchange-adapters';
import {
  PAPER_COIN_CURRENCIES,
  type PaperCoinCurrency,
} from '@hoko/paper-exchange';
import {
  ensureWallet,
  PAPER_SOURCES,
  type PaperBus,
  type PaperEvent,
  type PaperSource,
  paperCoinBalancesOn,
  paperCredentials,
  paperOptionCurrencyOf,
  publishPaperEvents,
  readBalances,
  readOpenPositions,
  resetWallet,
} from '@hoko/paper-venue';
import { formatDecimal } from '@hoko/schemas';
import type { db as apiDb } from '../lib/db';
import { syncOptionActivity } from '../lib/option-activity';
import { isOptionTradeExchange } from '../lib/option-order';
import { syncPerpActivity } from '../lib/perp-activity';
import { PERP_TRADE_EXCHANGES } from '../lib/perp-order';
import { POSITIONS_CHANGED_CHANNEL } from '../lib/perp-positions-stream';
import { redis } from '../lib/redis';
import { activePaperAccounts } from './accounts';

type Db = typeof apiDb;

export interface PaperWalletStatus {
  epoch: number;
  initialBalance: string;
  balance: string;
  equity: string;
  available: string;
  resetAt: string | null;
  coins: {
    currency: PaperCoinCurrency;
    balance: string;
    equity: string;
    initial: string;
  }[];
}

async function openOptionValueByCoin(
  userId: string,
): Promise<Record<PaperCoinCurrency, number>> {
  const out = Object.fromEntries(
    PAPER_COIN_CURRENCIES.map((c) => [c, 0]),
  ) as Record<PaperCoinCurrency, number>;
  const sources = PAPER_SOURCES.filter(paperCoinBalancesOn);
  const lists = await Promise.all(
    sources.map((source) =>
      getAdapter(source)
        .createPrivateClient(paperCredentials(source, userId))
        .getPositions('option'),
    ),
  );
  for (const p of lists.flat()) {
    const coin = paperOptionCurrencyOf(p.ref.symbol);
    const value = Number(p.quantity) * Number(p.markPrice);
    if (coin && Number.isFinite(value)) out[coin] += value;
  }
  return out;
}

export async function paperWalletStatus(
  db: Db,
  userId: string,
): Promise<PaperWalletStatus> {
  const wallet = await ensureWallet(db, userId);
  const client = getAdapter('okx').createPrivateClient(
    paperCredentials('okx', userId),
  );
  const [margin, cash, optionValue] = await Promise.all([
    client.getAccountMargin?.(),
    readBalances(db, wallet.id, wallet.epoch),
    openOptionValueByCoin(userId),
  ]);
  const zero = formatDecimal(0);
  return {
    epoch: wallet.epoch,
    initialBalance: formatDecimal(wallet.initialBalance),
    balance: margin?.walletBalance ?? zero,
    equity: margin?.equityUsd ?? zero,
    available: margin?.available ?? zero,
    resetAt: wallet.resetAt?.toISOString() ?? null,
    coins: PAPER_COIN_CURRENCIES.map((currency) => ({
      currency,
      balance: formatDecimal(cash[currency]),
      equity: formatDecimal(cash[currency] + optionValue[currency]),
      initial: formatDecimal(wallet.initialCoins[currency]),
    })),
  };
}

export interface PaperResetOutcome {
  fromEpoch: number;
  toEpoch: number;
  canceledOrders: number;
  closedPositions: number;
  sync: { accountId: string; exchange: PaperSource; error: string | null }[];
}

export async function syncPaperAccounts(
  db: Db,
  userId: string,
): Promise<PaperResetOutcome['sync']> {
  const out: PaperResetOutcome['sync'] = [];
  const failed = (e: unknown) => ({
    error: e instanceof Error ? e.message : String(e),
  });
  for (const account of await activePaperAccounts(db, userId)) {
    const exchange = account.exchange as PaperSource;
    const outcome = (PERP_TRADE_EXCHANGES as readonly string[]).includes(
      exchange,
    )
      ? await syncPerpActivity(userId, exchange, {
          force: true,
          accountId: account.id,
        }).catch(failed)
      : {};
    const options = isOptionTradeExchange(exchange)
      ? await syncOptionActivity(userId, exchange, {
          force: true,
          accountId: account.id,
        }).catch(failed)
      : {};
    out.push({
      accountId: account.id,
      exchange,
      error: outcome.error ?? options.error ?? null,
    });
  }
  return out;
}

export async function resetPaperAccount(
  db: Db,
  userId: string,
  bus: PaperBus,
): Promise<PaperResetOutcome> {
  await syncPaperAccounts(db, userId);
  const before = await ensureWallet(db, userId);
  const open = [
    ...(await readOpenPositions(db, before.id)),
    ...(await readOpenPositions(db, before.id, { marketType: 'option' })),
  ];
  const reset = await resetWallet(db, userId);
  console.log(
    `[audit] paper reset user=${userId} epoch=${before.epoch}→${reset.wallet.epoch} canceled=${reset.canceledOrders} closed=${reset.closedPositions}`,
  );

  const now = Date.now();
  for (const source of PAPER_SOURCES) {
    const events: PaperEvent[] = open
      .filter((p) => p.source === source)
      .map((p) => ({
        type: 'position',
        symbol: p.symbol,
        marketType: p.marketType,
        qty: 0,
        ts: now,
      }));
    if (source === 'okx') events.push({ type: 'balance' });
    await publishPaperEvents(bus, userId, source, events).catch(() => {});
  }

  const sync = await syncPaperAccounts(db, userId);
  for (const { accountId, exchange } of sync) {
    void redis
      .publish(
        POSITIONS_CHANGED_CHANNEL,
        JSON.stringify({
          userId,
          accountId,
          exchange,
          kind: 'resync',
          ts: now,
        }),
      )
      .catch(() => {});
  }

  return {
    fromEpoch: before.epoch,
    toEpoch: reset.wallet.epoch,
    canceledOrders: reset.canceledOrders,
    closedPositions: reset.closedPositions,
    sync,
  };
}
