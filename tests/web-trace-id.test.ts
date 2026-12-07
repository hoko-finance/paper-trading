import { afterEach, beforeEach, expect, mock, test } from 'bun:test';

process.env.VITE_PRIVY_APP_ID = 'test-app';

mock.module('../apps/web/src/lib/privy-token', () => ({
  getAccessToken: async () => 'tok',
  providePrivyTokenSource: () => {},
}));

const actualAuth = await import('../apps/web/src/lib/auth');
mock.module('../apps/web/src/lib/auth', () => ({
  ...actualAuth,
  AUTH_ENABLED: true,
}));

const { api, requestTraceId } = await import('../apps/web/src/lib/api');

let sent: Headers[] = [];
const realFetch = globalThis.fetch;

beforeEach(() => {
  sent = [];
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    sent.push(new Headers(init?.headers));
    return new Response('{}', { status: 200 });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

const traceIds = () => sent.map((h) => h.get('X-Request-Id'));

test('the idempotency key, when present, is used directly as the trace id — it is already the unique identity of this operation', async () => {
  await api.onboarding.consent.$get(undefined, {
    init: { headers: { 'Idempotency-Key': 'idem-xyz789' } },
  });
  expect(traceIds()).toEqual(['idem-xyz789']);
});

test('random generation without an idempotency key (market data reads, position queries and the like)', async () => {
  await api.onboarding.consent.$get();
  const [id] = traceIds();
  expect(id).toMatch(/^[0-9a-f-]{36}$/);
});

test('each request gets its own id', async () => {
  await api.onboarding.consent.$get();
  await api.onboarding.consent.$get();
  const [a, b] = traceIds();
  expect(a).not.toBe(b);
});

test('the idempotency key is passed through as is, not overwritten by trace — the server relies on it to detect replays', async () => {
  await api.onboarding.consent.$get(undefined, {
    init: { headers: { 'Idempotency-Key': 'idem-keep' } },
  });
  expect(sent[0]?.get('Idempotency-Key')).toBe('idem-keep');
});

test('Response → the same id can be recovered on throw (with idempotency key)', async () => {
  const res = await api.onboarding.consent.$get(undefined, {
    init: { headers: { 'Idempotency-Key': 'idem-roundtrip' } },
  });
  expect(requestTraceId(res as unknown as Response)).toBe('idem-roundtrip');
});

test('Response → the same id can be recovered on throw (without idempotency key)', async () => {
  const res = await api.onboarding.consent.$get();
  expect(requestTraceId(res as unknown as Response)).toMatch(/^[0-9a-f-]{36}$/);
});
