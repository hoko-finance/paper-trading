import { trackEvent } from '@hoko/telemetry';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { type Context, Hono } from 'hono';
import { cors } from 'hono/cors';
import { createMiddleware } from 'hono/factory';
import {
  type AgentPrincipal,
  type AgentTokenError,
  verifyAgentToken,
} from '../lib/agent-token';
import { touchApiKeyLastUsed } from '../lib/api-keys';
import { env } from '../lib/env';
import {
  authInfoFor,
  createHokoMcpServer,
  principalOf,
} from '../lib/mcp-tools';
import { protectedResourceMetadataUrl, publicOrigin } from '../lib/public-urls';
import { bearerToken } from '../middleware/api-key';
import {
  agentAuthFailureLimit,
  agentCredentialRateLimit,
  agentCredentialSubject,
} from '../middleware/rate-limit';
import { annotateTelemetryContext } from '../middleware/trace';

type McpEnv = {
  Variables: {
    agentPrincipal: AgentPrincipal;
    telemetryUserId: string;
  };
};

const BASE_SCOPE = 'read';

export const MCP_MAX_BODY_BYTES = 64 * 1024;

export function mcpAllowedOrigins(): ReadonlySet<string> {
  const list = [...env.CORS_ORIGINS.split(','), publicOrigin()];
  const out = new Set<string>();
  for (const raw of list) {
    const o = normalizeOrigin(raw.trim());
    if (o) out.add(o);
  }
  return out;
}

function normalizeOrigin(value: string): string | undefined {
  if (!value || value === 'null') return undefined;
  try {
    const u = new URL(value);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined;
    return u.origin;
  } catch {
    return undefined;
  }
}

export function mcpOriginAllowed(
  origin: string | undefined,
  allowed: ReadonlySet<string>,
): boolean {
  if (origin === undefined) return true;
  const o = normalizeOrigin(origin.trim());
  return o !== undefined && allowed.has(o);
}

const TOKEN_ERROR_TEXT: Record<AgentTokenError, string> = {
  invalid_token: 'The access token is invalid',
  token_expired: 'The access token has expired',
  token_revoked: 'The access token has been revoked',
  invalid_audience: 'The access token was not issued for this resource',
};

function quoted(value: string): string {
  return `"${value.replaceAll(/[\\"]/g, '\\$&').replaceAll(/[^\x20-\x7e]/g, ' ')}"`;
}

export function mcpUnauthorized(
  c: Context,
  error: AgentTokenError | undefined,
): Response {
  const params = [
    ...(error
      ? [
          `error=${quoted('invalid_token')}`,
          `error_description=${quoted(TOKEN_ERROR_TEXT[error])}`,
        ]
      : []),
    `resource_metadata=${quoted(protectedResourceMetadataUrl())}`,
    `scope=${quoted(BASE_SCOPE)}`,
  ];
  c.header('WWW-Authenticate', `Bearer ${params.join(', ')}`);
  c.header('Cache-Control', 'no-store');
  return c.json(
    error
      ? { error: 'invalid_token', error_description: TOKEN_ERROR_TEXT[error] }
      : { error: 'unauthorized', error_description: 'Bearer token required' },
    401,
  );
}

function mcpCors(allowed: ReadonlySet<string>) {
  return cors({
    origin: (origin) => (mcpOriginAllowed(origin, allowed) ? origin : null),
    allowMethods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
    allowHeaders: [
      'Authorization',
      'Content-Type',
      'Accept',
      'MCP-Protocol-Version',
      'Mcp-Session-Id',
      'Mcp-Method',
      'Mcp-Name',
      'Last-Event-ID',
    ],
    exposeHeaders: [
      'WWW-Authenticate',
      'Mcp-Session-Id',
      'MCP-Protocol-Version',
      'X-Request-Id',
    ],
    maxAge: 600,
  });
}

export function createMcpRoutes(
  deps: {
    verify?: typeof verifyAgentToken;
    now?: () => number;
    allowedOrigins?: ReadonlySet<string>;
  } = {},
) {
  const verify = deps.verify ?? verifyAgentToken;
  const allowed = deps.allowedOrigins ?? mcpAllowedOrigins();

  const handler = createMcpHandler(
    (ctx) => {
      const principal = principalOf(ctx.authInfo);
      if (!principal) throw new Error('mcp: no principal on the request');
      return createHokoMcpServer(principal, {
        ...(deps.now ? { now: deps.now } : {}),
      });
    },
    {
      legacy: 'stateless',
      maxRequestBodySize: MCP_MAX_BODY_BYTES,
      onerror: (err) => console.log(`[mcp] ${err.message}`),
    },
  );

  const originGuard = createMiddleware(async (c, next) => {
    if (mcpOriginAllowed(c.req.header('Origin'), allowed)) return next();
    return c.json(
      {
        jsonrpc: '2.0',
        error: { code: -32000, message: 'Forbidden: Origin not allowed' },
        id: null,
      },
      403,
    );
  });

  const authFailures = agentAuthFailureLimit();

  const authenticate = createMiddleware<McpEnv>(async (c, next) => {
    const token = bearerToken(c);
    if (!token) return mcpUnauthorized(c, undefined);
    const refused = await authFailures.refuse(c);
    if (refused) return refused;
    const r = await verify(token);
    if (!r.ok) {
      await authFailures.record(c);
      trackEvent('mcp_auth_failed', { reason: r.error });
      return mcpUnauthorized(c, r.error);
    }
    const p = r.principal;
    c.set('agentPrincipal', p);
    c.set('telemetryUserId', p.ownerDid);
    annotateTelemetryContext({ userId: p.ownerDid });
    if (p.kind === 'api_key' && p.apiKeyId)
      void touchApiKeyLastUsed(p.apiKeyId);
    await next();
  });

  const subject = (c: Context<McpEnv>) =>
    agentCredentialSubject(c.get('agentPrincipal'));
  const keyLimit = agentCredentialRateLimit<McpEnv>(subject, 'api_key');
  const grantLimit = agentCredentialRateLimit<McpEnv>(subject, 'agent_oauth');
  const credentialLimit = createMiddleware<McpEnv>((c, next) =>
    c.get('agentPrincipal').kind === 'oauth'
      ? grantLimit(c, next)
      : keyLimit(c, next),
  );

  return new Hono<McpEnv>()
    .use('*', mcpCors(allowed))
    .use('*', originGuard)
    .use('*', authenticate)
    .use('*', credentialLimit)
    .all('/', async (c) => {
      const res = await handler.fetch(c.req.raw, {
        authInfo: authInfoFor(c.get('agentPrincipal')),
      });
      const headers = new Headers(res.headers);
      headers.set('X-Accel-Buffering', 'no');
      return new Response(res.body, {
        status: res.status,
        statusText: res.statusText,
        headers,
      });
    });
}
