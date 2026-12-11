import { schema } from '@hoko/db';
import { rawSymbolOf } from '@hoko/exchange-adapters';
import type {
  AgentAccount,
  ExchangeId,
  InstrumentRef,
  MarketType,
} from '@hoko/schemas';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from './db';

const { exchangeAccounts, positionLots } = schema;

export type AgentAccounts = ReadonlyMap<string, AgentAccount>;

export function accountNameOf(a: {
  id: string;
  exchange: ExchangeId;
  label: string | null;
}): string {
  return a.label?.trim() || `${a.exchange} ${a.id.slice(0, 6)}`;
}

export async function loadAgentAccounts(
  userId: string,
): Promise<AgentAccounts> {
  const rows = await db
    .select({
      id: exchangeAccounts.id,
      exchange: exchangeAccounts.exchange,
      label: exchangeAccounts.label,
      simulated: exchangeAccounts.simulated,
      status: exchangeAccounts.status,
    })
    .from(exchangeAccounts)
    .where(eq(exchangeAccounts.userId, userId))
    .orderBy(exchangeAccounts.createdAt, exchangeAccounts.id);
  return new Map(
    rows.map((r) => [
      r.id,
      {
        accountId: r.id,
        accountName: accountNameOf(r),
        exchange: r.exchange,
        simulated: r.simulated,
        status: r.status,
      },
    ]),
  );
}

export function recordContext(
  accounts: AgentAccounts,
  ref: InstrumentRef,
  accountId: string,
): {
  exchange: ExchangeId;
  marketType: MarketType;
  symbol: string;
  rawSymbol?: string;
  accountId: string;
  accountName: string;
} {
  const rawSymbol = rawSymbolOf(ref);
  return {
    exchange: ref.exchange,
    marketType: ref.marketType,
    symbol: ref.symbol,
    ...(rawSymbol !== undefined ? { rawSymbol } : {}),
    accountId,
    accountName: accountNameIn(accounts, accountId, ref.exchange),
  };
}

export function accountNameIn(
  accounts: AgentAccounts,
  accountId: string,
  exchange: ExchangeId,
): string {
  return (
    accounts.get(accountId)?.accountName ??
    accountNameOf({ id: accountId, exchange, label: null })
  );
}

export async function accountsOfLots(
  userId: string,
  lotIds: readonly string[],
): Promise<Map<string, string>> {
  if (lotIds.length === 0) return new Map();
  const rows = await db
    .select({
      id: positionLots.id,
      accountId: positionLots.exchangeAccountId,
    })
    .from(positionLots)
    .where(
      and(
        inArray(positionLots.id, [...lotIds]),
        eq(positionLots.userId, userId),
      ),
    );
  return new Map(rows.map((r) => [r.id, r.accountId]));
}
