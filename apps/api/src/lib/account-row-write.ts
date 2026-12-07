import { schema } from '@hoko/db';
import { eq, sql } from 'drizzle-orm';
import { encryptCredentials } from './crypto';
import type { db } from './db';

const { exchangeAccounts } = schema;

type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type AccountRow = typeof exchangeAccounts.$inferSelect;
type AccountInsert = typeof exchangeAccounts.$inferInsert;

export type BindValues = Omit<
  AccountInsert,
  | 'id'
  | 'userId'
  | 'exchange'
  | 'credentialsCiphertext'
  | 'dekCiphertext'
  | 'kmsKeyId'
>;

export async function writeBoundAccount(
  tx: DbTx,
  args: {
    target: Pick<AccountRow, 'id'> | undefined;
    userId: string;
    exchange: AccountRow['exchange'];
    credentials: unknown;
    values: BindValues;
  },
): Promise<AccountRow[]> {
  const { target, userId, exchange, credentials, values } = args;
  const sealFor = (accountId: string) =>
    encryptCredentials(credentials, { userId, exchange, accountId });

  if (target) {
    return tx
      .update(exchangeAccounts)
      .set({ ...values, ...sealFor(target.id), unboundAt: null })
      .where(eq(exchangeAccounts.id, target.id))
      .returning();
  }
  const newId = crypto.randomUUID();
  const inserted = await tx
    .insert(exchangeAccounts)
    .values({ ...values, ...sealFor(newId), id: newId, userId, exchange })
    .onConflictDoUpdate({
      target: [
        exchangeAccounts.userId,
        exchangeAccounts.exchange,
        exchangeAccounts.simulated,
        exchangeAccounts.exchangeAccountRef,
      ],
      targetWhere: sql`${exchangeAccounts.status} <> 'unbound'`,
      set: { ...values, unboundAt: null },
    })
    .returning();
  const [hit] = inserted;
  if (!hit || hit.id === newId) return inserted;
  return tx
    .update(exchangeAccounts)
    .set(sealFor(hit.id))
    .where(eq(exchangeAccounts.id, hit.id))
    .returning();
}
