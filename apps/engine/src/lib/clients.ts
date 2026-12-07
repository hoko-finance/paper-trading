import type { schema } from '@hoko/db';
import {
  type AdapterConfig,
  type ExchangeCredentials,
  getAdapter,
  type MarketEnv,
  marketEnvFor,
  type PrivateTradingClient,
  type PublicMarketClient,
  publicEnvConfig,
} from '@hoko/exchange-adapters';
import type { ExchangeId } from '@hoko/schemas';
import { decryptCredentials } from './crypto';
import { env } from './env';

export { type MarketEnv, marketEnvFor };

const publicClients = new Map<string, PublicMarketClient>();

export function getPublicClient(
  exchange: ExchangeId,
  marketEnv: MarketEnv = 'live',
): PublicMarketClient {
  const key = `${exchange}:${marketEnv}`;
  let client = publicClients.get(key);
  if (!client) {
    client = getAdapter(exchange).createPublicClient(
      publicEnvConfig(exchange, marketEnv),
    );
    publicClients.set(key, client);
  }
  return client;
}

export async function closePublicClients(): Promise<void> {
  await Promise.allSettled([...publicClients.values()].map((c) => c.close()));
  publicClients.clear();
}

export function brokerConfigFor(
  exchange: ExchangeId,
): AdapterConfig | undefined {
  const code =
    exchange === 'okx'
      ? env.BROKER_CODE_OKX
      : exchange === 'bitget'
        ? env.BROKER_CODE_BITGET
        : '';
  return code ? { broker: { code } } : undefined;
}

export type AccountRow = typeof schema.exchangeAccounts.$inferSelect;

const ownerMismatchWarned = new Set<string>();

export function ownedAccount(
  account: AccountRow | undefined,
  row: { id: string; userId: string },
): AccountRow | undefined {
  if (!account || account.userId === row.userId) return account;
  if (!ownerMismatchWarned.has(row.id)) {
    ownerMismatchWarned.add(row.id);
    console.error(
      `[engine] account owner mismatch row=${row.id} account=${account.id}：账户不属于该行用户，拒绝用它执行（#683）`,
    );
  }
  return undefined;
}

export function privateClientFor(account: AccountRow): PrivateTradingClient {
  const credentials = decryptCredentials<ExchangeCredentials>(account);
  return getAdapter(account.exchange).createPrivateClient(
    credentials,
    brokerConfigFor(account.exchange),
  );
}
