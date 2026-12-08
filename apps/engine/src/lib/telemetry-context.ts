import { AsyncLocalStorage } from 'node:async_hooks';
import { schema } from '@hoko/db';
import { setTelemetryContextProvider } from '@hoko/telemetry';
import { eq } from 'drizzle-orm';
import { db } from './db';
import { withTimeout } from './util';

const { exchangeAccounts, users } = schema;

type EngineContext = { userId?: string; account_id?: string };

const store = new AsyncLocalStorage<EngineContext>();

export function installEngineTelemetryContext(): void {
  setTelemetryContextProvider(() => store.getStore());
}

export function currentEngineTelemetryContext():
  | Readonly<EngineContext>
  | undefined {
  const cur = store.getStore();
  return cur ? { ...cur } : undefined;
}

const LOOKUP_TIMEOUT_MS = 2_000;

type IdentityLookup = {
  privyDid: (userId: string) => Promise<string | undefined>;
  accountOwner: (accountId: string) => Promise<string | undefined>;
};

const dbLookup: IdentityLookup = {
  async privyDid(userId) {
    const row = await db.query.users.findFirst({
      where: eq(users.id, userId),
      columns: { privyDid: true },
    });
    return row?.privyDid;
  },
  async accountOwner(accountId) {
    const row = await db.query.exchangeAccounts.findFirst({
      where: eq(exchangeAccounts.id, accountId),
      columns: { userId: true },
    });
    return row?.userId;
  },
};

let lookup = dbLookup;

const didCache = new Map<string, string>();
const ownerCache = new Map<string, string>();

export function setIdentityLookupForTest(
  next: IdentityLookup | undefined,
): void {
  lookup = next ?? dbLookup;
  didCache.clear();
  ownerCache.clear();
}

async function cachedLookup(
  cache: Map<string, string>,
  key: string,
  load: (key: string) => Promise<string | undefined>,
): Promise<string | undefined> {
  const hit = cache.get(key);
  if (hit) return hit;
  const value = await withTimeout(load(key), LOOKUP_TIMEOUT_MS).catch(
    () => undefined,
  );
  if (value) cache.set(key, value);
  return value;
}

export const privyDidOf = (userId: string) =>
  cachedLookup(didCache, userId, (k) => lookup.privyDid(k));

export async function inAccountContext<T>(
  account: { id: string; userId: string },
  fn: () => Promise<T>,
): Promise<T> {
  const userId = await privyDidOf(account.userId);
  return store.run(
    { account_id: account.id, ...(userId ? { userId } : {}) },
    fn,
  );
}

export async function inAccountIdContext<T>(
  accountId: string,
  fn: () => Promise<T>,
): Promise<T> {
  const owner = await cachedLookup(ownerCache, accountId, (k) =>
    lookup.accountOwner(k),
  );
  const userId = owner ? await privyDidOf(owner) : undefined;
  return store.run(
    { account_id: accountId, ...(userId ? { userId } : {}) },
    fn,
  );
}

export async function inUserContext<T>(
  userId: string,
  fn: () => Promise<T>,
): Promise<T> {
  const did = await privyDidOf(userId);
  return store.run(did ? { userId: did } : {}, fn);
}
