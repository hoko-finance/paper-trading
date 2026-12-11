import { z } from 'zod';
import { apiKeyScope } from './api-key';

export const OAUTH_ACCESS_TOKEN_PREFIX = 'hkoa_';
export const OAUTH_REFRESH_TOKEN_PREFIX = 'hkor_';
export const OAUTH_CODE_PREFIX = 'hkoc_';
export const OAUTH_TOKEN_RANDOM_BYTES = 32;
export const OAUTH_ACCESS_TOKEN_RE = /^hkoa_[A-Za-z0-9_-]{43}$/;
export const OAUTH_REFRESH_TOKEN_RE = /^hkor_[A-Za-z0-9_-]{43}$/;
export const OAUTH_CODE_RE = /^hkoc_[A-Za-z0-9_-]{43}$/;

export const OAUTH_ACCESS_TOKEN_TTL_S = 3600;
export const OAUTH_REFRESH_TOKEN_TTL_S = 30 * 86_400;
export const OAUTH_CODE_TTL_S = 60;
export const OAUTH_REQUEST_TTL_S = 600;

export const oauthScope = z.enum(['read', 'read:notes', 'offline_access']);
export type OAuthScope = z.infer<typeof oauthScope>;
export const OAUTH_SCOPES_SUPPORTED = oauthScope.options;

export const oauthAuthRequestView = z.strictObject({
  id: z.uuid(),
  client: z.strictObject({
    kind: z.enum(['cimd', 'dcr']),
    verified: z.boolean(),
    name: z.string(),
    clientIdHost: z.string().nullable(),
    clientUri: z.string().nullable(),
  }),
  redirectUri: z.string(),
  redirectHost: z.string(),
  redirectIsLoopback: z.boolean(),
  loopbackOnly: z.boolean(),
  requestedScopes: z.array(oauthScope),
  resource: z.string(),
  expiresAt: z.number(),
});
export type OAuthAuthRequestView = z.infer<typeof oauthAuthRequestView>;

export const oauthApproveRequest = z.strictObject({
  scopes: z.array(oauthScope).max(oauthScope.options.length),
});
export type OAuthApproveRequest = z.infer<typeof oauthApproveRequest>;

export const oauthConsentRedirect = z.strictObject({
  redirectTo: z.string(),
});

export const oauthConsentError = z.object({
  error: z.enum(['not_found', 'request_expired', 'request_not_pending']),
});

export const oauthGrantView = z.strictObject({
  id: z.uuid(),
  client: z.strictObject({
    kind: z.enum(['cimd', 'dcr']),
    verified: z.boolean(),
    name: z.string(),
    clientIdHost: z.string().nullable(),
  }),
  redirectHost: z.string(),
  scopes: z.array(apiKeyScope),
  createdAt: z.number(),
  lastUsedAt: z.number().nullable(),
});
export type OAuthGrantView = z.infer<typeof oauthGrantView>;

export const oauthGrantList = z.object({ grants: z.array(oauthGrantView) });
