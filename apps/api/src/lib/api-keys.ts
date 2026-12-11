import { createHash, randomBytes } from 'node:crypto';
import { schema } from '@hoko/db';
import {
  API_KEY_DEFAULT_EXPIRY_DAYS,
  API_KEY_DISPLAY_PREFIX_LEN,
  API_KEY_MAX_PER_USER,
  API_KEY_PREFIX,
  API_KEY_RANDOM_BYTES,
  API_KEY_RE,
  type ApiKeyAuthErrorCode,
  type ApiKeyCreated,
  type ApiKeyCreateRequest,
  type ApiKeyScope,
  type ApiKeyView,
  normalizeApiKeyScopes,
} from '@hoko/schemas';
import { and, count, desc, eq, isNull } from 'drizzle-orm';
import { db } from './db';

const { apiKeys, users } = schema;

type Row = typeof apiKeys.$inferSelect;

const DAY_MS = 86_400_000;

export function hashApiKey(key: string): string {
  return createHash('sha256').update(key).digest('hex');
}

export function generateApiKey(): string {
  return (
    API_KEY_PREFIX + randomBytes(API_KEY_RANDOM_BYTES).toString('base64url')
  );
}

function toView(row: Row): ApiKeyView {
  return {
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    scopes: row.scopes,
    createdAt: row.createdAt.getTime(),
    lastUsedAt: row.lastUsedAt?.getTime() ?? null,
    expiresAt: row.expiresAt?.getTime() ?? null,
  };
}

export async function listApiKeys(userId: string): Promise<ApiKeyView[]> {
  const rows = await db
    .select()
    .from(apiKeys)
    .where(and(eq(apiKeys.userId, userId), isNull(apiKeys.revokedAt)))
    .orderBy(desc(apiKeys.createdAt), desc(apiKeys.id));
  return rows.map(toView);
}

export type CreateApiKeyResult =
  | { ok: true; key: ApiKeyCreated }
  | { ok: false; status: 409; error: 'api_key_limit'; limit: number };

export async function createApiKey(
  userId: string,
  req: ApiKeyCreateRequest,
  now: Date = new Date(),
): Promise<CreateApiKeyResult> {
  const days =
    req.expiresInDays === undefined
      ? API_KEY_DEFAULT_EXPIRY_DAYS
      : req.expiresInDays;
  const plaintext = generateApiKey();
  return db.transaction(async (tx): Promise<CreateApiKeyResult> => {
    await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, userId))
      .for('update');
    const [held] = await tx
      .select({ n: count() })
      .from(apiKeys)
      .where(and(eq(apiKeys.userId, userId), isNull(apiKeys.revokedAt)));
    if ((held?.n ?? 0) >= API_KEY_MAX_PER_USER) {
      return {
        ok: false,
        status: 409,
        error: 'api_key_limit',
        limit: API_KEY_MAX_PER_USER,
      };
    }
    const [row] = await tx
      .insert(apiKeys)
      .values({
        userId,
        name: req.name,
        prefix: plaintext.slice(0, API_KEY_DISPLAY_PREFIX_LEN),
        keyHash: hashApiKey(plaintext),
        scopes: normalizeApiKeyScopes(req.scopes),
        createdAt: now,
        expiresAt:
          days === null ? null : new Date(now.getTime() + days * DAY_MS),
      })
      .returning();
    if (!row) throw new Error('api_keys insert returned no row');
    return { ok: true, key: { ...toView(row), key: plaintext } };
  });
}

export async function revokeApiKey(
  userId: string,
  id: string,
): Promise<boolean> {
  const rows = await db
    .update(apiKeys)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(apiKeys.id, id),
        eq(apiKeys.userId, userId),
        isNull(apiKeys.revokedAt),
      ),
    )
    .returning({ id: apiKeys.id });
  return rows.length > 0;
}

export type ApiKeyPrincipal = {
  apiKeyId: string;
  userId: string;
  scopes: ApiKeyScope[];
  ownerDid: string;
};

export type AuthenticateApiKeyResult =
  | ({ ok: true } & ApiKeyPrincipal)
  | { ok: false; error: ApiKeyAuthErrorCode };

export async function authenticateApiKey(
  presented: string | undefined,
  now: Date = new Date(),
): Promise<AuthenticateApiKeyResult> {
  if (!presented || !API_KEY_RE.test(presented)) {
    return { ok: false, error: 'invalid_api_key' };
  }
  const [row] = await db
    .select({
      id: apiKeys.id,
      userId: apiKeys.userId,
      scopes: apiKeys.scopes,
      expiresAt: apiKeys.expiresAt,
      revokedAt: apiKeys.revokedAt,
      ownerDid: users.privyDid,
    })
    .from(apiKeys)
    .innerJoin(users, eq(users.id, apiKeys.userId))
    .where(eq(apiKeys.keyHash, hashApiKey(presented)));
  if (!row) return { ok: false, error: 'invalid_api_key' };
  if (row.revokedAt) return { ok: false, error: 'api_key_revoked' };
  if (row.expiresAt && row.expiresAt.getTime() <= now.getTime()) {
    return { ok: false, error: 'api_key_expired' };
  }
  return {
    ok: true,
    apiKeyId: row.id,
    userId: row.userId,
    scopes: row.scopes,
    ownerDid: row.ownerDid,
  };
}

export async function getApiKeyView(
  userId: string,
  id: string,
): Promise<ApiKeyView | undefined> {
  const [row] = await db
    .select()
    .from(apiKeys)
    .where(and(eq(apiKeys.id, id), eq(apiKeys.userId, userId)));
  return row ? toView(row) : undefined;
}

const LAST_USED_WRITE_INTERVAL_MS = 60_000;
const lastUsedWrites = new Map<string, number>();

export async function touchApiKeyLastUsed(
  apiKeyId: string,
  now: number = Date.now(),
): Promise<boolean> {
  const last = lastUsedWrites.get(apiKeyId);
  if (last !== undefined && now - last < LAST_USED_WRITE_INTERVAL_MS) {
    return false;
  }
  lastUsedWrites.set(apiKeyId, now);
  if (lastUsedWrites.size > 10_000) {
    for (const [k, t] of lastUsedWrites) {
      if (now - t >= LAST_USED_WRITE_INTERVAL_MS) lastUsedWrites.delete(k);
    }
  }
  try {
    await db
      .update(apiKeys)
      .set({ lastUsedAt: new Date(now) })
      .where(eq(apiKeys.id, apiKeyId));
  } catch (e) {
    lastUsedWrites.delete(apiKeyId);
    console.error(
      `[api-keys] last_used_at 写入失败 id=${apiKeyId}：${e instanceof Error ? e.message : e}`,
    );
  }
  return true;
}
