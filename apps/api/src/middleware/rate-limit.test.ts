import { describe, expect, test } from 'bun:test';
import { Hono } from 'hono';
import { redis } from '../lib/redis';
import {
  AGENT_AUTH_FAILURE_QUOTA,
  agentAuthFailureLimit,
  agentCredentialRateLimit,
  rateLimit,
} from './rate-limit';

async function readyRedis(): Promise<boolean> {
  const ready = (): boolean => (redis.status as string) === 'ready';
  if (ready()) return true;
  await redis.connect().catch(() => {});
  for (let i = 0; i < 20 && !ready(); i++) {
    await new Promise((r) => setTimeout(r, 50));
  }
  return ready();
}

function stackedApp(did: string) {
  const app = new Hono();
  app.use('*', (c, next) => {
    c.set('privyDid' as never, did as never);
    return next();
  });
  app.use('*', rateLimit({ windowMs: 60_000, max: 60, methods: ['POST'] }));
  app.use('/test', rateLimit({ windowMs: 60_000, max: 5, methods: ['POST'] }));
  app.post('/test', (c) => c.json({ ok: true }));
  return app;
}

describe('rate limiting: multiple limiters stacked on one path', () => {
  test('each keeps its own count; one request must not be charged twice in the tightest tier', async () => {
    await readyRedis();
    const app = stackedApp(`did:test:${crypto.randomUUID()}`);
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) {
      codes.push((await app.request('/test', { method: 'POST' })).status);
    }
    expect(codes).toEqual([200, 200, 200, 200, 200]);
    expect((await app.request('/test', { method: 'POST' })).status).toBe(429);
  });
});

describe('rate limiting: counted per route template, not per resource', () => {
  const withDid = (app: Hono, did: string) =>
    app.use('*', (c, next) => {
      c.set('privyDid' as never, did as never);
      return next();
    });
  const post = async (app: Hono, path: string) =>
    (await app.request(path, { method: 'POST' })).status;

  test('route-level limiter: two different ids of one route share the user quota', async () => {
    await readyRedis();
    const app = new Hono();
    withDid(app, `did:test:${crypto.randomUUID()}`);
    app.post(
      '/legs/:id/cancel',
      rateLimit({ windowMs: 60_000, max: 3, methods: ['POST'] }),
      (c) => c.json({ ok: true }),
    );
    expect([
      await post(app, '/legs/a/cancel'),
      await post(app, '/legs/b/cancel'),
      await post(app, '/legs/a/cancel'),
    ]).toEqual([200, 200, 200]);
    expect(await post(app, '/legs/b/cancel')).toBe(429);
  });

  test('router-wide limiter (`use("*")`): keyed by the handler template, not "*" — other routes keep their own count', async () => {
    await readyRedis();
    const app = new Hono();
    withDid(app, `did:test:${crypto.randomUUID()}`);
    app.use('*', rateLimit({ windowMs: 60_000, max: 2, methods: ['POST'] }));
    app.post('/items/:id', (c) => c.json({ ok: true }));
    app.post('/other', (c) => c.json({ ok: true }));
    expect(await post(app, '/items/1')).toBe(200);
    expect(await post(app, '/items/2')).toBe(200);
    expect(await post(app, '/items/3')).toBe(429);
    expect(await post(app, '/other')).toBe(200);
  });

  test('a named bucket is shared by the routes that name it (an operation and its legacy alias)', async () => {
    await readyRedis();
    const app = new Hono();
    withDid(app, `did:test:${crypto.randomUUID()}`);
    const rate = {
      windowMs: 60_000,
      max: 2,
      methods: ['PATCH'],
      bucket: `amend-${crypto.randomUUID()}`,
    };
    app.patch('/new/:id', rateLimit(rate), (c) => c.json({ ok: true }));
    app.patch('/old/:id', rateLimit(rate), (c) => c.json({ ok: true }));
    const patch = async (path: string) =>
      (await app.request(path, { method: 'PATCH' })).status;
    expect(await patch('/new/1')).toBe(200);
    expect(await patch('/old/2')).toBe(200);
    expect(await patch('/new/3')).toBe(429);
  });

  test('another user has a quota of their own', async () => {
    await readyRedis();
    const build = (did: string) => {
      const app = new Hono();
      withDid(app, did);
      app.post(
        '/legs/:id/cancel',
        rateLimit({ windowMs: 60_000, max: 1, methods: ['POST'] }),
        (c) => c.json({ ok: true }),
      );
      return app;
    };
    const one = build(`did:test:${crypto.randomUUID()}`);
    const two = build(`did:test:${crypto.randomUUID()}`);
    expect(await post(one, '/legs/a/cancel')).toBe(200);
    expect(await post(one, '/legs/b/cancel')).toBe(429);
    expect(await post(two, '/legs/a/cancel')).toBe(200);
  });
});

describe('agent credential quota: one series across routes and verbs', () => {
  test('GETs on one route and POSTs on another draw on the same 60', async () => {
    await readyRedis();
    const build = (who: string) => {
      const app = new Hono();
      const limit = agentCredentialRateLimit(() => who);
      app.get('/agent/v1/me', limit, (c) => c.json({ ok: true }));
      app.post('/mcp', limit, (c) => c.json({ ok: true }));
      return app;
    };
    const app = build(`apikey:test-${crypto.randomUUID()}`);
    const codes: number[] = [];
    for (let i = 0; i < 60; i++) {
      codes.push(
        i % 2
          ? (await app.request('/mcp', { method: 'POST' })).status
          : (await app.request('/agent/v1/me')).status,
      );
    }
    expect(codes.every((s) => s === 200)).toBe(true);
    const overGet = await app.request('/agent/v1/me');
    expect(overGet.status).toBe(429);
    expect(await overGet.json()).toEqual({ error: 'rate_limited' });
    expect(Number(overGet.headers.get('Retry-After'))).toBeGreaterThan(0);
    expect((await app.request('/mcp', { method: 'POST' })).status).toBe(429);
    const other = build(`apikey:test-${crypto.randomUUID()}`);
    expect((await other.request('/mcp', { method: 'POST' })).status).toBe(200);
  });
});

describe('agent auth failure window: peek and record', () => {
  const fromIp = (ip: string) => ({
    requestIP: () => ({ address: ip, family: 'IPv4', port: 0 }),
  });

  test('refusing looks without counting; recording fills the window', async () => {
    await readyRedis();
    const limiter = agentAuthFailureLimit();
    const app = new Hono();
    app.post('/peek', async (c) => (await limiter.refuse(c)) ?? c.text('ok'));
    app.post('/fail', async (c) => {
      await limiter.record(c);
      return c.text('counted');
    });
    const env = fromIp(`peek-${crypto.randomUUID()}`);
    const hit = async (path: string) =>
      (await app.request(path, { method: 'POST' }, env)).status;

    const { max } = AGENT_AUTH_FAILURE_QUOTA;
    for (let i = 0; i < max + 20; i++) expect(await hit('/peek')).toBe(200);
    for (let i = 0; i < max - 1; i++) await hit('/fail');
    expect(await hit('/peek')).toBe(200);
    await hit('/fail');
    const refused = await app.request('/peek', { method: 'POST' }, env);
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({ error: 'rate_limited' });
    expect(Number(refused.headers.get('Retry-After'))).toBeGreaterThan(0);
    const elsewhere = fromIp(`peek-${crypto.randomUUID()}`);
    expect(
      (await app.request('/peek', { method: 'POST' }, elsewhere)).status,
    ).toBe(200);
  });
});
