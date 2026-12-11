import type { ApiKeyScope } from '@hoko/schemas';
import { API_KEY_PREFIX, OAUTH_ACCESS_TOKEN_PREFIX } from '@hoko/schemas';
import { authenticateApiKey } from './api-keys';
import { touchGrantLastUsed, verifyOAuthAccessToken } from './oauth/tokens';

export type AgentPrincipal = {
  kind: 'api_key' | 'oauth';
  userId: string;
  scopes: readonly ApiKeyScope[];
  ownerDid: string;
  expiresAt?: number;
  apiKeyId?: string;
  grantId?: string;
};

export type AgentTokenError =
  | 'invalid_token'
  | 'token_expired'
  | 'token_revoked'
  | 'invalid_audience';

export type VerifyAgentTokenResult =
  | { ok: true; principal: AgentPrincipal }
  | { ok: false; error: AgentTokenError };

export async function verifyAgentToken(
  token: string | undefined,
): Promise<VerifyAgentTokenResult> {
  if (!token) return { ok: false, error: 'invalid_token' };
  if (token.startsWith(API_KEY_PREFIX)) {
    const r = await authenticateApiKey(token);
    if (!r.ok) {
      return {
        ok: false,
        error:
          r.error === 'api_key_expired'
            ? 'token_expired'
            : r.error === 'api_key_revoked'
              ? 'token_revoked'
              : 'invalid_token',
      };
    }
    return {
      ok: true,
      principal: {
        kind: 'api_key',
        userId: r.userId,
        scopes: r.scopes,
        ownerDid: r.ownerDid,
        apiKeyId: r.apiKeyId,
      },
    };
  }
  if (token.startsWith(OAUTH_ACCESS_TOKEN_PREFIX)) {
    const r = await verifyOAuthAccessToken(token);
    if (!r.ok) return r;
    await touchGrantLastUsed(r.grantId);
    return {
      ok: true,
      principal: {
        kind: 'oauth',
        userId: r.userId,
        scopes: r.scopes,
        ownerDid: r.ownerDid,
        expiresAt: r.expiresAt,
        grantId: r.grantId,
      },
    };
  }
  return { ok: false, error: 'invalid_token' };
}
