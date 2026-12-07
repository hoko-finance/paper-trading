import { schema } from '@hoko/db';
import { eq } from 'drizzle-orm';
import { withTelemetryContext } from '../middleware/trace';
import { db } from './db';

const { users } = schema;

const didCache = new Map<string, string>();

export async function privyDidOf(userId: string): Promise<string | undefined> {
  const cached = didCache.get(userId);
  if (cached) return cached;
  const row = await db.query.users.findFirst({
    where: eq(users.id, userId),
    columns: { privyDid: true },
  });
  if (row) didCache.set(userId, row.privyDid);
  return row?.privyDid;
}

export async function inAccountContext<T>(
  account: { id: string; userId: string },
  fn: () => Promise<T>,
): Promise<T> {
  const userId = await privyDidOf(account.userId).catch(() => undefined);
  return withTelemetryContext({ account_id: account.id, userId }, fn);
}
