import { schema } from '@hoko/db';
import {
  type ApiKeyScope,
  normalizeApiKeyScopes,
  OAUTH_ACCESS_TOKEN_PREFIX,
  OAUTH_ACCESS_TOKEN_RE,
  OAUTH_ACCESS_TOKEN_TTL_S,
  OAUTH_CODE_RE,
  OAUTH_REFRESH_TOKEN_PREFIX,
  OAUTH_REFRESH_TOKEN_RE,
  OAUTH_REFRESH_TOKEN_TTL_S,
  type OAuthGrantView,
} from '@hoko/schemas';
import { and, desc, eq, gt, isNull, lt, ne, type SQL, sql } from 'drizzle-orm';
import { db } from '../db';
import { mcpResourceUrl } from '../public-urls';
import { parseScopeParam, sameResource } from './authorization';
import { clientDisplay } from './clients';
import { redirectHost } from './redirect-uri';
import { hashSecret, mintSecret, pkceS256Matches } from './secrets';

const { oauthAuthRequests, oauthClients, oauthGrants, oauthTokens, users } =
  schema;

export type TokenError = {
  error:
    | 'invalid_request'
    | 'invalid_client'
    | 'invalid_grant'
    | 'invalid_scope'
    | 'invalid_target'
    | 'unsupported_grant_type';
  error_description: string;
};

export type TokenResponse = {
  access_token: string;
  token_type: 'Bearer';
  expires_in: number;
  refresh_token: string;
  scope: string;
};

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function lockRow(
  tx: Tx,
  table: typeof oauthAuthRequests | typeof oauthTokens,
  where: SQL | undefined,
): Promise<void> {
  await tx.select({ id: table.id }).from(table).where(where).for('update');
}

const err = (
  error: TokenError['error'],
  error_description: string,
): { ok: false } & TokenError => ({ ok: false, error, error_description });

async function issueTokens(
  tx: Tx,
  grant: { id: string; scopes: ApiKeyScope[] },
  accessScopes: ApiKeyScope[],
  now: Date,
): Promise<TokenResponse> {
  const access = mintSecret(OAUTH_ACCESS_TOKEN_PREFIX);
  const refresh = mintSecret(OAUTH_REFRESH_TOKEN_PREFIX);
  await tx.insert(oauthTokens).values([
    {
      grantId: grant.id,
      kind: 'access',
      tokenHash: hashSecret(access),
      scopes: accessScopes,
      createdAt: now,
      expiresAt: new Date(now.getTime() + OAUTH_ACCESS_TOKEN_TTL_S * 1000),
    },
    {
      grantId: grant.id,
      kind: 'refresh',
      tokenHash: hashSecret(refresh),
      scopes: grant.scopes,
      createdAt: now,
      expiresAt: new Date(now.getTime() + OAUTH_REFRESH_TOKEN_TTL_S * 1000),
    },
  ]);
  return {
    access_token: access,
    token_type: 'Bearer',
    expires_in: OAUTH_ACCESS_TOKEN_TTL_S,
    refresh_token: refresh,
    scope: [...accessScopes, 'offline_access'].join(' '),
  };
}

async function revokeGrant(
  tx: Tx,
  grantId: string,
  reason: NonNullable<typeof oauthGrants.$inferSelect.revokedReason>,
  now: Date,
): Promise<void> {
  await tx
    .update(oauthGrants)
    .set({ revokedAt: now, revokedReason: reason })
    .where(and(eq(oauthGrants.id, grantId), isNull(oauthGrants.revokedAt)));
}

export async function exchangeAuthorizationCode(
  p: {
    code: string;
    clientId: string;
    redirectUri: string;
    codeVerifier: string;
    resource: string | undefined;
  },
  now: Date = new Date(),
): Promise<{ ok: true; tokens: TokenResponse } | ({ ok: false } & TokenError)> {
  if (!OAUTH_CODE_RE.test(p.code)) return err('invalid_grant', 'unknown code');
  return db.transaction(async (tx) => {
    const codeHash = hashSecret(p.code);
    await lockRow(
      tx,
      oauthAuthRequests,
      eq(oauthAuthRequests.codeHash, codeHash),
    );
    const [row] = await tx
      .select({ req: oauthAuthRequests, clientId: oauthClients.clientId })
      .from(oauthAuthRequests)
      .innerJoin(oauthClients, eq(oauthClients.id, oauthAuthRequests.clientPk))
      .where(eq(oauthAuthRequests.codeHash, codeHash));
    if (!row) return err('invalid_grant', 'unknown code');
    const { req } = row;
    if (req.status === 'exchanged') {
      if (req.grantId) await revokeGrant(tx, req.grantId, 'code_reuse', now);
      return err('invalid_grant', 'code already used');
    }
    if (req.status !== 'approved' || !req.userId || !req.grantedScopes) {
      return err('invalid_grant', 'unknown code');
    }
    await tx
      .update(oauthAuthRequests)
      .set({ status: 'exchanged' })
      .where(eq(oauthAuthRequests.id, req.id));
    if (!req.codeExpiresAt || req.codeExpiresAt.getTime() <= now.getTime()) {
      return err('invalid_grant', 'code expired');
    }
    if (row.clientId !== p.clientId) {
      return err('invalid_grant', 'code was issued to another client');
    }
    if (req.redirectUri !== p.redirectUri) {
      return err('invalid_grant', 'redirect_uri does not match');
    }
    if (!pkceS256Matches(p.codeVerifier, req.codeChallenge)) {
      return err('invalid_grant', 'code_verifier does not match');
    }
    if (p.resource !== undefined && !sameResource(p.resource, req.resource)) {
      return err('invalid_target', 'resource does not match');
    }
    const [grant] = await tx
      .insert(oauthGrants)
      .values({
        userId: req.userId,
        clientPk: req.clientPk,
        scopes: req.grantedScopes,
        resource: req.resource,
        redirectUri: req.redirectUri,
        createdAt: now,
      })
      .returning();
    if (!grant) throw new Error('oauth_grants insert returned no row');
    await tx
      .update(oauthGrants)
      .set({ revokedAt: now, revokedReason: 'superseded' })
      .where(
        and(
          eq(oauthGrants.userId, req.userId),
          eq(oauthGrants.clientPk, req.clientPk),
          eq(oauthGrants.redirectUri, req.redirectUri),
          isNull(oauthGrants.revokedAt),
          ne(oauthGrants.id, grant.id),
        ),
      );
    await tx
      .update(oauthAuthRequests)
      .set({ grantId: grant.id })
      .where(eq(oauthAuthRequests.id, req.id));
    return {
      ok: true as const,
      tokens: await issueTokens(tx, grant, grant.scopes, now),
    };
  });
}

export async function refreshAccessToken(
  p: {
    refreshToken: string;
    clientId: string;
    scope: string | undefined;
    resource: string | undefined;
  },
  now: Date = new Date(),
): Promise<{ ok: true; tokens: TokenResponse } | ({ ok: false } & TokenError)> {
  if (!OAUTH_REFRESH_TOKEN_RE.test(p.refreshToken)) {
    return err('invalid_grant', 'unknown refresh token');
  }
  return db.transaction(async (tx) => {
    const match = and(
      eq(oauthTokens.tokenHash, hashSecret(p.refreshToken)),
      eq(oauthTokens.kind, 'refresh'),
    );
    await lockRow(tx, oauthTokens, match);
    const [row] = await tx
      .select({
        token: oauthTokens,
        grant: oauthGrants,
        clientId: oauthClients.clientId,
      })
      .from(oauthTokens)
      .innerJoin(oauthGrants, eq(oauthGrants.id, oauthTokens.grantId))
      .innerJoin(oauthClients, eq(oauthClients.id, oauthGrants.clientPk))
      .where(match);
    if (!row) return err('invalid_grant', 'unknown refresh token');
    const { token, grant } = row;
    if (row.clientId !== p.clientId) {
      return err('invalid_grant', 'refresh token was issued to another client');
    }
    if (token.rotatedAt) {
      await revokeGrant(tx, grant.id, 'refresh_reuse', now);
      return err('invalid_grant', 'refresh token already used');
    }
    if (grant.revokedAt || token.revokedAt) {
      return err('invalid_grant', 'refresh token revoked');
    }
    if (token.expiresAt.getTime() <= now.getTime()) {
      return err('invalid_grant', 'refresh token expired');
    }
    if (p.resource !== undefined && !sameResource(p.resource, grant.resource)) {
      return err('invalid_target', 'resource does not match');
    }
    let accessScopes = grant.scopes;
    if (p.scope !== undefined && p.scope.trim() !== '') {
      const parsed = parseScopeParam(p.scope);
      const allowed = new Set<string>([...grant.scopes, 'offline_access']);
      if (!parsed.ok || !parsed.scopes.every((s) => allowed.has(s))) {
        return err('invalid_scope', 'scope exceeds what was granted');
      }
      accessScopes = normalizeApiKeyScopes(
        parsed.scopes.filter((s): s is ApiKeyScope => s !== 'offline_access'),
      );
    }
    await tx
      .update(oauthTokens)
      .set({ rotatedAt: now })
      .where(eq(oauthTokens.id, token.id));
    await tx
      .delete(oauthTokens)
      .where(
        and(eq(oauthTokens.grantId, grant.id), lt(oauthTokens.expiresAt, now)),
      );
    return {
      ok: true as const,
      tokens: await issueTokens(tx, grant, accessScopes, now),
    };
  });
}

export async function revokeToken(
  p: { token: string; clientId: string },
  now: Date = new Date(),
): Promise<void> {
  if (
    !OAUTH_ACCESS_TOKEN_RE.test(p.token) &&
    !OAUTH_REFRESH_TOKEN_RE.test(p.token)
  ) {
    return;
  }
  await db.transaction(async (tx) => {
    const [row] = await tx
      .select({ token: oauthTokens, clientId: oauthClients.clientId })
      .from(oauthTokens)
      .innerJoin(oauthGrants, eq(oauthGrants.id, oauthTokens.grantId))
      .innerJoin(oauthClients, eq(oauthClients.id, oauthGrants.clientPk))
      .where(eq(oauthTokens.tokenHash, hashSecret(p.token)));
    if (!row || row.clientId !== p.clientId) return;
    if (row.token.kind === 'refresh') {
      await revokeGrant(tx, row.token.grantId, 'client_revoke', now);
      return;
    }
    await tx
      .update(oauthTokens)
      .set({ revokedAt: now })
      .where(
        and(eq(oauthTokens.id, row.token.id), isNull(oauthTokens.revokedAt)),
      );
  });
}

export type OAuthAccessCheck =
  | {
      ok: true;
      userId: string;
      scopes: ApiKeyScope[];
      ownerDid: string;
      expiresAt: number;
      grantId: string;
    }
  | {
      ok: false;
      error:
        | 'invalid_token'
        | 'token_expired'
        | 'token_revoked'
        | 'invalid_audience';
    };

export async function verifyOAuthAccessToken(
  presented: string,
  now: Date = new Date(),
): Promise<OAuthAccessCheck> {
  if (!OAUTH_ACCESS_TOKEN_RE.test(presented)) {
    return { ok: false, error: 'invalid_token' };
  }
  const [row] = await db
    .select({
      kind: oauthTokens.kind,
      scopes: oauthTokens.scopes,
      expiresAt: oauthTokens.expiresAt,
      tokenRevokedAt: oauthTokens.revokedAt,
      grantId: oauthGrants.id,
      grantRevokedAt: oauthGrants.revokedAt,
      resource: oauthGrants.resource,
      userId: oauthGrants.userId,
      ownerDid: users.privyDid,
    })
    .from(oauthTokens)
    .innerJoin(oauthGrants, eq(oauthGrants.id, oauthTokens.grantId))
    .innerJoin(users, eq(users.id, oauthGrants.userId))
    .where(eq(oauthTokens.tokenHash, hashSecret(presented)));
  if (row?.kind !== 'access') return { ok: false, error: 'invalid_token' };
  if (row.grantRevokedAt || row.tokenRevokedAt) {
    return { ok: false, error: 'token_revoked' };
  }
  if (row.expiresAt.getTime() <= now.getTime()) {
    return { ok: false, error: 'token_expired' };
  }
  if (!sameResource(row.resource, mcpResourceUrl())) {
    return { ok: false, error: 'invalid_audience' };
  }
  return {
    ok: true,
    userId: row.userId,
    scopes: row.scopes,
    ownerDid: row.ownerDid,
    expiresAt: row.expiresAt.getTime(),
    grantId: row.grantId,
  };
}

const LAST_USED_WRITE_INTERVAL_MS = 60_000;
const lastUsedWrites = new Map<string, number>();

export async function touchGrantLastUsed(
  grantId: string,
  now: number = Date.now(),
): Promise<boolean> {
  const last = lastUsedWrites.get(grantId);
  if (last !== undefined && now - last < LAST_USED_WRITE_INTERVAL_MS) {
    return false;
  }
  lastUsedWrites.set(grantId, now);
  if (lastUsedWrites.size > 10_000) {
    for (const [k, t] of lastUsedWrites) {
      if (now - t >= LAST_USED_WRITE_INTERVAL_MS) lastUsedWrites.delete(k);
    }
  }
  try {
    await db
      .update(oauthGrants)
      .set({ lastUsedAt: new Date(now) })
      .where(eq(oauthGrants.id, grantId));
  } catch (e) {
    lastUsedWrites.delete(grantId);
    console.error(
      `[oauth] last_used_at 写入失败 grant=${grantId}：${e instanceof Error ? e.message : e}`,
    );
  }
  return true;
}

export async function listGrants(
  userId: string,
  now: Date = new Date(),
): Promise<OAuthGrantView[]> {
  const live = db
    .select({ one: sql`1` })
    .from(oauthTokens)
    .where(
      and(
        eq(oauthTokens.grantId, oauthGrants.id),
        gt(oauthTokens.expiresAt, now),
        isNull(oauthTokens.revokedAt),
        isNull(oauthTokens.rotatedAt),
      ),
    );
  const rows = await db
    .select({ grant: oauthGrants, client: oauthClients })
    .from(oauthGrants)
    .innerJoin(oauthClients, eq(oauthClients.id, oauthGrants.clientPk))
    .where(
      and(
        eq(oauthGrants.userId, userId),
        isNull(oauthGrants.revokedAt),
        sql`exists (${live})`,
      ),
    )
    .orderBy(desc(oauthGrants.createdAt), desc(oauthGrants.id));
  return rows.map(toGrantView);
}

export async function getGrantView(
  userId: string,
  grantId: string,
): Promise<OAuthGrantView | undefined> {
  const [row] = await db
    .select({ grant: oauthGrants, client: oauthClients })
    .from(oauthGrants)
    .innerJoin(oauthClients, eq(oauthClients.id, oauthGrants.clientPk))
    .where(and(eq(oauthGrants.id, grantId), eq(oauthGrants.userId, userId)));
  return row ? toGrantView(row) : undefined;
}

function toGrantView({
  grant,
  client,
}: {
  grant: typeof oauthGrants.$inferSelect;
  client: typeof oauthClients.$inferSelect;
}): OAuthGrantView {
  return {
    id: grant.id,
    client: clientDisplay(client),
    redirectHost: redirectHost(grant.redirectUri),
    scopes: grant.scopes,
    createdAt: grant.createdAt.getTime(),
    lastUsedAt: grant.lastUsedAt?.getTime() ?? null,
  };
}

export async function revokeGrantForUser(
  userId: string,
  grantId: string,
  now: Date = new Date(),
): Promise<boolean> {
  const rows = await db
    .update(oauthGrants)
    .set({ revokedAt: now, revokedReason: 'user' })
    .where(
      and(
        eq(oauthGrants.id, grantId),
        eq(oauthGrants.userId, userId),
        isNull(oauthGrants.revokedAt),
      ),
    )
    .returning({ id: oauthGrants.id });
  return rows.length > 0;
}
