import { trackEvent } from '@hoko/telemetry';
import type { Context, Env } from 'hono';
import { createMiddleware } from 'hono/factory';
import { matchedRoutes } from 'hono/route';
import { clientIp } from '../lib/client-ip';
import { redis } from '../lib/redis';
import type { ApiKeyEnv } from './api-key';
import { type AuthEnv, devAuthDid } from './auth';

const WINDOW_FULL_LUA = `
local cutoff = tonumber(ARGV[1]) - tonumber(ARGV[2])
redis.call('ZREMRANGEBYSCORE', KEYS[1], 0, cutoff)
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[3]) then
  local oldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
  if oldest[2] then
    return math.max(1, math.ceil(tonumber(oldest[2]) - cutoff))
  end
  return tonumber(ARGV[2])
end
`;
const SLIDING_WINDOW_LUA = `${WINDOW_FULL_LUA}
redis.call('ZADD', KEYS[1], ARGV[1], ARGV[4])
redis.call('PEXPIRE', KEYS[1], ARGV[2])
return -1
`;
const PEEK_LUA = `${WINDOW_FULL_LUA}
return -1
`;

redis.defineCommand('hokoRateLimit', {
  numberOfKeys: 1,
  lua: SLIDING_WINDOW_LUA,
});
redis.defineCommand('hokoRateLimitPeek', {
  numberOfKeys: 1,
  lua: PEEK_LUA,
});

const redisLimiter = redis as typeof redis & {
  hokoRateLimit(
    key: string,
    nowMs: number,
    windowMs: number,
    max: number,
    member: string,
  ): Promise<number>;
  hokoRateLimitPeek(
    key: string,
    nowMs: number,
    windowMs: number,
    max: number,
  ): Promise<number>;
};

const memberPrefix = Math.random().toString(36).slice(2, 10);
let memberSeq = 0;

async function redisCheck(
  key: string,
  now: number,
  windowMs: number,
  max: number,
  record: boolean,
): Promise<number | null> {
  if (redis.status === 'wait' || redis.status === 'end') {
    void redis.connect().catch(() => {});
    return null;
  }
  if (redis.status !== 'ready') return null;
  try {
    if (!record) {
      return await redisLimiter.hokoRateLimitPeek(
        `rl:${key}`,
        now,
        windowMs,
        max,
      );
    }
    return await redisLimiter.hokoRateLimit(
      `rl:${key}`,
      now,
      windowMs,
      max,
      `${memberPrefix}:${memberSeq++}`,
    );
  } catch {
    return null;
  }
}

export function windowCounter(windowMs: number, max: number) {
  const hits = new Map<string, number[]>();
  return async (key: string, record: boolean): Promise<number> => {
    const now = Date.now();
    const viaRedis = await redisCheck(key, now, windowMs, max, record);
    if (viaRedis !== null) return viaRedis;

    const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
    if (recent.length >= max) return (recent[0] ?? now) + windowMs - now;
    if (!record) return -1;
    recent.push(now);
    hits.set(key, recent);
    if (hits.size > 10_000) {
      for (const [k, v] of hits) {
        if (v.every((t) => now - t >= windowMs)) hits.delete(k);
      }
    }
    return -1;
  };
}

function tooManyRequests(c: Context, retryMs: number, scope: RateLimitScope) {
  c.header('Retry-After', String(Math.max(1, Math.ceil(retryMs / 1000))));
  trackEvent('rate_limit_hit', {
    scope,
    path: rateLimitRoute(c),
    method: c.req.method,
    retry_after_ms: retryMs,
  });
  return c.json({ error: 'rate_limited' as const }, 429);
}

export function rateLimitRoute(c: Context): string {
  const routes = matchedRoutes(c);
  for (let i = routes.length - 1; i >= 0; i--) {
    const r = routes[i];
    if (r && r.method !== 'ALL') return r.path;
  }
  return c.req.path;
}

type RateLimitScope =
  | 'authenticated'
  | 'public_ip'
  | 'internal_jobs'
  | 'api_key'
  | 'agent_oauth'
  | 'agent_auth_failure_ip';

function slidingWindow<E extends Env>(
  opts: {
    windowMs: number;
    max: number;
    methods: string[];
    bucket?: string;
    anyMethod?: boolean;
  },
  who: (c: Context<E>) => string,
  scope: RateLimitScope,
) {
  const check = windowCounter(opts.windowMs, opts.max);
  const bucket = `${opts.windowMs}/${opts.max}/${opts.methods.join(',')}`;
  return createMiddleware<E>(async (c, next) => {
    if (!opts.methods.includes(c.req.method)) return next();

    const route = opts.bucket ? `bucket:${opts.bucket}` : rateLimitRoute(c);
    const method = opts.anyMethod ? '*' : c.req.method;
    const key = `${bucket}:${who(c)}:${method}:${route}`;
    const retryMs = await check(key, true);
    if (retryMs >= 0) return tooManyRequests(c, retryMs, scope);
    return next();
  });
}

export function rateLimit(opts: {
  windowMs: number;
  max: number;
  methods: string[];
  bucket?: string;
}) {
  return slidingWindow<AuthEnv>(
    opts,
    (c) => {
      const did = c.get('privyDid');
      if (!did || did === devAuthDid) return `${did ?? 'anon'}:${clientIp(c)}`;
      return did;
    },
    'authenticated',
  );
}

export function publicRateLimit(opts: { windowMs: number; max: number }) {
  return slidingWindow({ ...opts, methods: ['GET'] }, clientIp, 'public_ip');
}

export function agentIpRateLimit() {
  return slidingWindow(
    {
      windowMs: 60_000,
      max: 180,
      methods: ['GET', 'HEAD'],
      bucket: 'agent-ip',
      anyMethod: true,
    },
    clientIp,
    'public_ip',
  );
}

export const AGENT_AUTH_FAILURE_QUOTA = { windowMs: 60_000, max: 180 };

export function agentAuthFailureLimit() {
  const { windowMs, max } = AGENT_AUTH_FAILURE_QUOTA;
  const check = windowCounter(windowMs, max);
  const key = (c: Context) =>
    `${windowMs}/${max}/agent-auth-fail:${clientIp(c)}`;
  return {
    async refuse(c: Context): Promise<Response | undefined> {
      const retryMs = await check(key(c), false);
      return retryMs >= 0
        ? tooManyRequests(c, retryMs, 'agent_auth_failure_ip')
        : undefined;
    },
    async record(c: Context): Promise<void> {
      await check(key(c), true);
    },
  };
}

export function oauthIpRateLimit(opts: {
  windowMs: number;
  max: number;
  methods: string[];
}) {
  return slidingWindow(opts, clientIp, 'public_ip');
}

export function jobsRateLimit(opts: { windowMs: number; max: number }) {
  return slidingWindow(
    { ...opts, methods: ['POST'] },
    () => 'jobs',
    'internal_jobs',
  );
}

const AGENT_CREDENTIAL_QUOTA = {
  windowMs: 60_000,
  max: 60,
  methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'],
  bucket: 'agent',
  anyMethod: true,
};

export function agentCredentialRateLimit<E extends Env>(
  subject: (c: Context<E>) => string,
  scope: 'api_key' | 'agent_oauth' = 'api_key',
) {
  return slidingWindow<E>(AGENT_CREDENTIAL_QUOTA, subject, scope);
}

export function agentCredentialSubject(p: {
  kind: 'api_key' | 'oauth';
  apiKeyId?: string;
  grantId?: string;
}): string {
  if (p.kind === 'api_key' && p.apiKeyId) return `apikey:${p.apiKeyId}`;
  if (p.kind === 'oauth' && p.grantId) return `oauth:${p.grantId}`;
  return `${p.kind}:unidentified`;
}

export function apiKeyRateLimit() {
  return agentCredentialRateLimit<ApiKeyEnv>((c) =>
    agentCredentialSubject({ kind: 'api_key', apiKeyId: c.get('apiKeyId') }),
  );
}
