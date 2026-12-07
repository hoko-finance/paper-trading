import { schema } from '@hoko/db';
import { and, eq, isNull } from 'drizzle-orm';
import { newUserValues } from '../cloud-hooks';
import { fetchPrivyEmails } from '../middleware/auth';
import { db } from './db';

const { users } = schema;

export async function ensureUser(privyDid: string) {
  const found = await db.query.users.findFirst({
    where: eq(users.privyDid, privyDid),
  });
  if (found) return found;

  const inserted = await db
    .insert(users)
    .values(newUserValues(privyDid))
    .onConflictDoNothing({ target: users.privyDid })
    .returning({ id: users.id });
  const createdId = inserted[0]?.id;
  if (createdId) void recordSignupEmail(createdId, privyDid);
  const created = await db.query.users.findFirst({
    where: eq(users.privyDid, privyDid),
  });
  if (!created) throw new Error(`failed to provision user: ${privyDid}`);
  return created;
}

export async function recordSignupEmail(
  userId: string,
  privyDid: string,
): Promise<void> {
  try {
    const email = (await fetchPrivyEmails(privyDid))?.[0];
    if (email) await writeEmailIfEmpty(userId, email);
  } catch (e) {
    console.error(
      `[users] 注册时写入邮箱失败：${e instanceof Error ? e.message : e}`,
    );
  }
}

export async function writeEmailIfEmpty(
  userId: string,
  email: string,
): Promise<void> {
  await db
    .update(users)
    .set({ email: email.trim() })
    .where(and(eq(users.id, userId), isNull(users.email)));
}
