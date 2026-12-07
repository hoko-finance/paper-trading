import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { act, render } from '@testing-library/react';
import { setDisplayTimeZone } from '@/lib/display-time';
import { updateDisplayTimeZone } from '@/stores/display-prefs';
import { setupDom } from '../test/dom';
import { useSyncNotificationPreferences } from './notifications';
import { providePrivyTokenSource } from './privy-token';

setupDom();

interface Call {
  method: string;
  path: string;
  body: unknown;
}

const calls: Call[] = [];
let releaseGet: () => void = () => {};
const realFetch = globalThis.fetch;

beforeAll(() => {
  providePrivyTokenSource(async () => 'test-token');
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? 'GET';
    calls.push({
      method,
      path,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    if (method === 'GET') {
      await new Promise<void>((resolve) => {
        releaseGet = resolve;
      });
      return Response.json({
        preferences: { categories: { fill: false }, quietHours: true },
      });
    }
    return Response.json({ ok: true });
  }) as typeof fetch;
});

afterAll(() => {
  globalThis.fetch = realFetch;
  updateDisplayTimeZone('browser');
  setDisplayTimeZone(undefined);
});

function Host() {
  useSyncNotificationPreferences();
  return null;
}

const posts = () =>
  calls.filter(
    (c) => c.method === 'POST' && c.path.endsWith('/notifications/preferences'),
  );
const flush = () => new Promise((r) => setTimeout(r, 0));
async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !check(); i++) await flush();
}

describe('display time zone re-sync waits for the refill', () => {
  test('a zone applied before the refill posts nothing; the post after it carries the zone and the server toggles', async () => {
    render(<Host />);
    await flush();
    expect(calls.map((c) => c.method)).toEqual(['GET']);

    await act(async () => {
      updateDisplayTimeZone('America/New_York');
      await flush();
    });
    expect(posts()).toHaveLength(0);

    await act(async () => {
      releaseGet();
      await until(() => posts().length > 0);
    });
    expect(posts()).toHaveLength(1);
    const body = posts()[0]?.body as {
      timeZone: string;
      categories: Record<string, boolean>;
    };
    expect(body.timeZone).toBe('America/New_York');
    expect(body.categories.fill).toBe(false);
  });

  test('after the refill a zone change is reported once', async () => {
    render(<Host />);
    await flush();
    const before = posts().length;
    const tokyo = () =>
      posts()
        .slice(before)
        .filter(
          (c) => (c.body as { timeZone: string }).timeZone === 'Asia/Tokyo',
        );
    await act(async () => {
      updateDisplayTimeZone('Asia/Tokyo');
      await until(() => tokyo().length > 0);
    });
    expect(tokyo()).toHaveLength(1);
  });
});
