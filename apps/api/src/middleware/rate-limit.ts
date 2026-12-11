import { trackEvent } from '@hoko/telemetry';
import type { Context, Env } from 'hono';
import { createMiddleware } from 'hono/factory';
import { matchedRoutes } from 'hono/route';
import { clientIp } from '../lib/client-ip';
import { redis } from '../lib/redis';
import type { ApiKeyEnv } from './api-key';
import { type AuthEnv, devAuthDid } from './auth';

const SLIDING_WINDOW_LUA = `
local cutoff = tonumber(ARGV[1]) - tonumber(ARGV[2])
redis.call('ZREMRANGEBYSCORE', KEYS[1], 0, cutoff)
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[3]) then
  local oldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
  if oldest[2] then
    return math.max(1, math.ceil(tonumber(oldest[2]) - cutoff))
  end
  return tonumber(ARGV[2])
end
redis.call('ZADD', KEYS[1], ARGV[1], ARGV[4])
redis.call('PEXPIRE', KEYS[1], ARGV[2])
return -1
`;

redis.defineCommand('hokoRateLimit', {
  numberOfKeys: 1,
  lua: SLIDING_WINDOW_LUA,
});

const redisLimiter = redis as typeof redis & {
  hokoRateLimit(
    key: string,
    nowMs: number,
    windowMs: number,
    max: number,
    member: string,
  ): Promise<number>;
};

const memberPrefix = Math.random().toString(36).slice(2, 10);
let memberSeq = 0;

async function redisCheck(
  key: string,
  now: number,
  windowMs: number,
  max: number,
): Promise<number | null> {
  if (redis.status === 'wait' || redis.status === 'end') {
    void redis.connect().catch(() => {});
    return null;
  }
  if (redis.status !== 'ready') return null;
  try {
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
  | 'api_key';

function slidingWindow<E extends Env>(
  opts: {
    windowMs: number;
    max: number;
    methods: string[];
    bucket?: string;
  },
  who: (c: Context<E>) => string,
  scope: RateLimitScope,
) {
  const hits = new Map<string, number[]>();
  const bucket = `${opts.windowMs}/${opts.max}/${opts.methods.join(',')}`;
  return createMiddleware<E>(async (c, next) => {
    if (!opts.methods.includes(c.req.method)) return next();

    const route = opts.bucket ? `bucket:${opts.bucket}` : rateLimitRoute(c);
    const key = `${bucket}:${who(c)}:${c.req.method}:${route}`;
    const now = Date.now();

    const viaRedis = await redisCheck(key, now, opts.windowMs, opts.max);
    if (viaRedis !== null) {
      if (viaRedis >= 0) return tooManyRequests(c, viaRedis, scope);
      return next();
    }

    const recent = (hits.get(key) ?? []).filter((t) => now - t < opts.windowMs);
    if (recent.length >= opts.max) {
      return tooManyRequests(
        c,
        (recent[0] ?? now) + opts.windowMs - now,
        scope,
      );
    }
    recent.push(now);
    hits.set(key, recent);
    if (hits.size > 10_000) {
      for (const [k, v] of hits) {
        if (v.every((t) => now - t >= opts.windowMs)) hits.delete(k);
      }
    }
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

export function agentIpRateLimit(opts: { windowMs: number; max: number }) {
  return slidingWindow(
    { ...opts, methods: ['GET', 'HEAD'], bucket: 'agent-ip' },
    clientIp,
    'public_ip',
  );
}

export function jobsRateLimit(opts: { windowMs: number; max: number }) {
  return slidingWindow(
    { ...opts, methods: ['POST'] },
    () => 'jobs',
    'internal_jobs',
  );
}

export function apiKeyRateLimit(opts: {
  windowMs: number;
  max: number;
  methods: string[];
}) {
  return slidingWindow<ApiKeyEnv>(
    { ...opts, bucket: 'agent' },
    (c) => `apikey:${c.get('apiKeyId')}`,
    'api_key',
  );
}
