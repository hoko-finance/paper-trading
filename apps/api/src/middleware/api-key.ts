import type { ApiKeyScope } from '@hoko/schemas';
import { trackEvent } from '@hoko/telemetry';
import type { Context } from 'hono';
import { createMiddleware } from 'hono/factory';
import { authenticateApiKey, touchApiKeyLastUsed } from '../lib/api-keys';
import { apiKeyRateLimit } from './rate-limit';
import { annotateTelemetryContext } from './trace';

export type ApiKeyEnv = {
  Variables: {
    userId: string;
    apiKeyId: string;
    scopes: readonly ApiKeyScope[];
    telemetryUserId: string;
  };
};

const perKeyLimit = apiKeyRateLimit({
  windowMs: 60_000,
  max: 60,
  methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'],
});

export function bearerToken(c: Context): string | undefined {
  const m = /^Bearer\s+(\S+)\s*$/i.exec(c.req.header('Authorization') ?? '');
  return m?.[1];
}

export function requireApiKey(scope: ApiKeyScope) {
  return createMiddleware<ApiKeyEnv>(async (c, next) => {
    if (c.var.apiKeyId === undefined) {
      const r = await authenticateApiKey(bearerToken(c));
      if (!r.ok) {
        trackEvent('api_key_auth_failed', {
          reason: r.error,
          path: c.req.routePath || c.req.path,
        });
        return c.json({ error: r.error }, 401);
      }
      c.set('userId', r.userId);
      c.set('apiKeyId', r.apiKeyId);
      c.set('scopes', r.scopes);
      c.set('telemetryUserId', r.ownerDid);
      annotateTelemetryContext({ userId: r.ownerDid });
      void touchApiKeyLastUsed(r.apiKeyId);
      let denied: Response | undefined;
      const limited = await perKeyLimit(c, async () => {
        if (!r.scopes.includes(scope)) {
          denied = scopeDenied(c, scope);
          return;
        }
        await next();
      });
      return denied ?? limited;
    }
    if (!c.var.scopes.includes(scope)) return scopeDenied(c, scope);
    await next();
  });
}

function scopeDenied(c: Context<ApiKeyEnv>, scope: ApiKeyScope) {
  return c.json({ error: 'insufficient_scope' as const, required: scope }, 403);
}
