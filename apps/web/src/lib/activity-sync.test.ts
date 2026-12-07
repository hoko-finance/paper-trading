import { afterAll, beforeEach, describe, expect, mock, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';

mock.module('./privy-token', () => ({
  getAccessToken: async () => 'tok',
  providePrivyTokenSource: () => {},
}));

interface Shot {
  at: number;
  resolve: () => void;
}
let shots: Shot[] = [];

const realFetch = globalThis.fetch;
const realSetTimeout = globalThis.setTimeout;

globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : String(input);
  if (url.includes('/sync') && (init?.method ?? 'GET') === 'POST') {
    await new Promise<void>((resolve) => {
      shots.push({ at: Date.now(), resolve });
    });
    return new Response('{}', { status: 200 });
  }
  return new Response('{}', { status: 200 });
}) as typeof fetch;

globalThis.setTimeout = ((fn: () => void, ms?: number, ...rest: unknown[]) =>
  ms === 3_000
    ? (0 as unknown as ReturnType<typeof setTimeout>)
    : realSetTimeout(fn, ms, ...(rest as []))) as typeof setTimeout;

afterAll(() => {
  globalThis.fetch = realFetch;
  globalThis.setTimeout = realSetTimeout;
});

const { syncActivityAfterMutation } = await import('./activity-sync');

const tick = () => new Promise((r) => realSetTimeout(r, 20));

describe('sync does not piggyback on the in-flight round', () => {
  beforeEach(() => {
    shots = [];
  });

  test('while an in-flight round has not settled, a second write queues after it instead of reusing it', async () => {
    const qc = new QueryClient();
    syncActivityAfterMutation(qc, ['perp']);
    await tick();
    expect(shots.length).toBe(1);

    const secondCallAt = Date.now();
    syncActivityAfterMutation(qc, ['perp']);
    await tick();
    expect(shots.length).toBe(1);

    shots[0]?.resolve();
    await tick();
    await tick();
    expect(shots.length).toBe(2);
    expect(shots[1]?.at).toBeGreaterThanOrEqual(secondCallAt);
    shots[1]?.resolve();
    await tick();
  });

  test('consecutive writes share the same follow-up round (not queued one by one to exhaust the quota)', async () => {
    const qc = new QueryClient();
    syncActivityAfterMutation(qc, ['perp']);
    await tick();
    expect(shots.length).toBe(1);

    for (let i = 0; i < 5; i++) syncActivityAfterMutation(qc, ['perp']);
    await tick();
    expect(shots.length).toBe(1);

    shots[0]?.resolve();
    await tick();
    await tick();
    expect(shots.length).toBe(2);
    shots[1]?.resolve();
    await tick();
  });
});
