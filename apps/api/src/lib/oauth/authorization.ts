import { schema } from '@hoko/db';
import {
  type ApiKeyScope,
  normalizeApiKeyScopes,
  OAUTH_CODE_PREFIX,
  OAUTH_CODE_TTL_S,
  OAUTH_REQUEST_TTL_S,
  type OAuthAuthRequestView,
  type OAuthScope,
  oauthScope,
} from '@hoko/schemas';
import { eq, lt } from 'drizzle-orm';
import { db } from '../db';
import { mcpResourceUrl, oauthIssuer } from '../public-urls';
import { clientDisplay, resolveClient } from './clients';
import {
  isLoopbackRedirect,
  redirectHost,
  redirectUriRegistered,
} from './redirect-uri';
import { hashSecret, mintSecret, S256_CHALLENGE_RE } from './secrets';

const { oauthAuthRequests, oauthClients } = schema;

export type AuthorizeParams = {
  response_type?: string | undefined;
  client_id?: string | undefined;
  redirect_uri?: string | undefined;
  scope?: string | undefined;
  state?: string | undefined;
  code_challenge?: string | undefined;
  code_challenge_method?: string | undefined;
  resource?: string | undefined;
};

export type AuthorizeError = {
  error:
    | 'invalid_request'
    | 'invalid_client'
    | 'unsupported_response_type'
    | 'invalid_scope'
    | 'invalid_target';
  description: string;
};

const STATE_MAX_CHARS = 2048;

export function sameResource(a: string, b: string): boolean {
  try {
    return new URL(a).href === new URL(b).href;
  } catch {
    return false;
  }
}

const SCOPE_PARAM_RE =
  /^[\x21\x23-\x5B\x5D-\x7E]+(?: [\x21\x23-\x5B\x5D-\x7E]+)*$/;

export function parseScopeParam(
  raw: string | undefined,
): { ok: true; scopes: OAuthScope[] } | { ok: false } {
  if (raw === undefined || raw === '') return { ok: true, scopes: ['read'] };
  if (raw.length > 1000 || !SCOPE_PARAM_RE.test(raw)) return { ok: false };
  const want = new Set<string>(['read', ...raw.split(' ')]);
  return { ok: true, scopes: oauthScope.options.filter((s) => want.has(s)) };
}

export async function createAuthorizationRequest(
  p: AuthorizeParams,
  now: Date = new Date(),
): Promise<{ ok: true; requestId: string } | ({ ok: false } & AuthorizeError)> {
  const fail = (error: AuthorizeError['error'], description: string) =>
    ({ ok: false, error, description }) as const;
  if (!p.client_id) return fail('invalid_request', 'client_id is missing');
  const client = await resolveClient(p.client_id, now);
  if (!client.ok) return fail('invalid_client', client.reason);
  if (!p.redirect_uri)
    return fail('invalid_request', 'redirect_uri is missing');
  if (!redirectUriRegistered(client.client.redirectUris, p.redirect_uri)) {
    return fail(
      'invalid_request',
      'redirect_uri is not registered for this client',
    );
  }
  if (p.response_type !== 'code') {
    return fail('unsupported_response_type', 'response_type must be "code"');
  }
  if (p.code_challenge_method !== 'S256') {
    return fail('invalid_request', 'code_challenge_method must be "S256"');
  }
  if (!p.code_challenge || !S256_CHALLENGE_RE.test(p.code_challenge)) {
    return fail('invalid_request', 'code_challenge is missing or malformed');
  }
  if (p.resource && !sameResource(p.resource, mcpResourceUrl())) {
    return fail('invalid_target', `resource must be ${mcpResourceUrl()}`);
  }
  const scopes = parseScopeParam(p.scope);
  if (!scopes.ok) {
    return fail(
      'invalid_scope',
      'scope must be a space-separated list of scope tokens (RFC 6749 §3.3)',
    );
  }
  if (p.state !== undefined && p.state.length > STATE_MAX_CHARS) {
    return fail('invalid_request', 'state is too long');
  }
  await db
    .delete(oauthAuthRequests)
    .where(
      lt(oauthAuthRequests.expiresAt, new Date(now.getTime() - 86_400_000)),
    );
  const [row] = await db
    .insert(oauthAuthRequests)
    .values({
      clientPk: client.client.id,
      redirectUri: p.redirect_uri,
      state: p.state ?? null,
      codeChallenge: p.code_challenge,
      resource: mcpResourceUrl(),
      requestedScopes: scopes.scopes,
      status: 'pending',
      createdAt: now,
      expiresAt: new Date(now.getTime() + OAUTH_REQUEST_TTL_S * 1000),
    })
    .returning({ id: oauthAuthRequests.id });
  if (!row) throw new Error('oauth_auth_requests insert returned no row');
  return { ok: true, requestId: row.id };
}

export type ConsentError =
  | 'not_found'
  | 'request_expired'
  | 'request_not_pending';

async function pendingRequest(
  tx: Pick<typeof db, 'select'>,
  id: string,
  now: Date,
  lock: boolean,
) {
  if (lock) {
    await tx
      .select({ id: oauthAuthRequests.id })
      .from(oauthAuthRequests)
      .where(eq(oauthAuthRequests.id, id))
      .for('update');
  }
  const [row] = await tx
    .select({ req: oauthAuthRequests, client: oauthClients })
    .from(oauthAuthRequests)
    .innerJoin(oauthClients, eq(oauthClients.id, oauthAuthRequests.clientPk))
    .where(eq(oauthAuthRequests.id, id));
  if (!row) return { ok: false as const, error: 'not_found' as const };
  if (row.req.status !== 'pending') {
    return { ok: false as const, error: 'request_not_pending' as const };
  }
  if (row.req.expiresAt.getTime() <= now.getTime()) {
    return { ok: false as const, error: 'request_expired' as const };
  }
  return { ok: true as const, ...row };
}

export async function getAuthorizationRequestView(
  id: string,
  now: Date = new Date(),
): Promise<
  { ok: true; view: OAuthAuthRequestView } | { ok: false; error: ConsentError }
> {
  const r = await pendingRequest(db, id, now, false);
  if (!r.ok) return r;
  const display = clientDisplay(r.client);
  return {
    ok: true,
    view: {
      id: r.req.id,
      client: { ...display, clientUri: r.client.clientUri },
      redirectUri: r.req.redirectUri,
      redirectHost: redirectHost(r.req.redirectUri),
      redirectIsLoopback: isLoopbackRedirect(r.req.redirectUri),
      loopbackOnly: r.client.redirectUris.every(isLoopbackRedirect),
      requestedScopes: oauthScope.options.filter((s) =>
        r.req.requestedScopes.includes(s),
      ),
      resource: r.req.resource,
      expiresAt: r.req.expiresAt.getTime(),
    },
  };
}

function redirectWith(
  redirectUri: string,
  params: Record<string, string | null>,
) {
  const url = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) {
    if (v !== null) url.searchParams.append(k, v);
  }
  url.searchParams.append('iss', oauthIssuer());
  return url.toString();
}

export async function approveAuthorizationRequest(
  id: string,
  userId: string,
  chosen: readonly OAuthScope[],
  now: Date = new Date(),
): Promise<
  { ok: true; redirectTo: string } | { ok: false; error: ConsentError }
> {
  const code = mintSecret(OAUTH_CODE_PREFIX);
  return db.transaction(async (tx) => {
    const r = await pendingRequest(tx, id, now, true);
    if (!r.ok) return r;
    const granted: ApiKeyScope[] = normalizeApiKeyScopes(
      chosen.filter((s): s is ApiKeyScope => s !== 'offline_access'),
    );
    await tx
      .update(oauthAuthRequests)
      .set({
        status: 'approved',
        userId,
        grantedScopes: granted,
        codeHash: hashSecret(code),
        codeExpiresAt: new Date(now.getTime() + OAUTH_CODE_TTL_S * 1000),
      })
      .where(eq(oauthAuthRequests.id, id));
    return {
      ok: true as const,
      redirectTo: redirectWith(r.req.redirectUri, { code, state: r.req.state }),
    };
  });
}

export async function denyAuthorizationRequest(
  id: string,
  now: Date = new Date(),
): Promise<
  { ok: true; redirectTo: string } | { ok: false; error: ConsentError }
> {
  return db.transaction(async (tx) => {
    const r = await pendingRequest(tx, id, now, true);
    if (!r.ok) return r;
    await tx
      .update(oauthAuthRequests)
      .set({ status: 'denied' })
      .where(eq(oauthAuthRequests.id, id));
    return {
      ok: true as const,
      redirectTo: redirectWith(r.req.redirectUri, {
        error: 'access_denied',
        state: r.req.state,
      }),
    };
  });
}
