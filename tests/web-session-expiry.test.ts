import { afterEach, beforeEach, expect, mock, test } from 'bun:test';

process.env.VITE_PRIVY_APP_ID = 'test-app';

let tokenQueue: Array<string | null | Promise<string | null>> = [];

mock.module('../apps/web/src/lib/privy-token', () => ({
  getAccessToken: async () => tokenQueue.shift() ?? null,
  providePrivyTokenSource: () => {},
}));

const actualAuth = await import('../apps/web/src/lib/auth');
mock.module('../apps/web/src/lib/auth', () => ({
  ...actualAuth,
  AUTH_ENABLED: true,
}));

const { api } = await import('../apps/web/src/lib/api');
const { useSessionStore } = actualAuth;

let sent: Array<string | null> = [];
let responses: number[] = [];
const realFetch = globalThis.fetch;

beforeEach(() => {
  sent = [];
  responses = [];
  tokenQueue = [];
  useSessionStore.getState().clearExpired();
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    sent.push(new Headers(init?.headers).get('Authorization'));
    return new Response('{}', { status: responses.shift() ?? 200 });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

const call = () => api.onboarding.consent.$get();
const expired = () => useSessionStore.getState().expired;

test('normal path: send once with the token and stop', async () => {
  tokenQueue = ['tok-1'];
  const res = await call();
  expect(res.status).toBe(200);
  expect(sent).toEqual(['Bearer tok-1']);
  expect(expired()).toBe(false);
});

test('still sends without a token (no Authorization)', async () => {
  tokenQueue = [null];
  const res = await call();
  expect(res.status).toBe(200);
  expect(sent).toEqual([null]);
  expect(expired()).toBe(false);
});

test('401 without a token: throws, not judged expired, no retry', async () => {
  tokenQueue = [null];
  responses = [401];
  const err = await call().catch((e: unknown) => e);
  expect((err as Error).name).toBe('AuthTokenUnavailableError');
  expect(sent.length).toBe(1);
  expect(expired()).toBe(false);
});

test('401 with a token → fetch the token again and resend; success means not expired', async () => {
  tokenQueue = ['stale', 'fresh'];
  responses = [401, 200];
  const res = await call();
  expect(res.status).toBe(200);
  expect(sent).toEqual(['Bearer stale', 'Bearer fresh']);
  expect(expired()).toBe(false);
});

test('session judged expired only when both calls get 401', async () => {
  tokenQueue = ['dead', 'dead'];
  responses = [401, 401];
  const res = await call();
  expect(res.status as number).toBe(401);
  expect(sent.length).toBe(2);
  expect(expired()).toBe(true);
});

test('token unavailable after a 401: throws instead of judging expired', async () => {
  tokenQueue = ['stale', null];
  responses = [401];
  const err = await call().catch((e: unknown) => e);
  expect((err as Error).name).toBe('AuthTokenUnavailableError');
  expect(sent.length).toBe(1);
  expect(expired()).toBe(false);
});

test('when getAccessToken hangs, the request is still sent after the capped wait', async () => {
  tokenQueue = [new Promise<string | null>(() => {})];
  const started = performance.now();
  const res = await call();
  const elapsed = performance.now() - started;
  expect(res.status).toBe(200);
  expect(sent).toEqual([null]);
  expect(elapsed).toBeGreaterThan(7_500);
  expect(elapsed).toBeLessThan(10_000);
}, 15_000);
