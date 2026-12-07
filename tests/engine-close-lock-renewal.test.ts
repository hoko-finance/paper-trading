import { afterAll, describe, expect, test } from 'bun:test';
import {
  closeLockKey as apiCloseLockKey,
  withLock as apiWithLock,
} from '../apps/api/src/lib/lock';
import { closeLockKey, withLock } from '../apps/engine/src/lib/lock';
import { redis } from '../apps/engine/src/lib/redis';
import { infraUp } from './infra';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const REDIS_UP = await infraUp({
  tag: 'engine-close-lock-renewal',
  probe: () => redis.ping(),
  what: 'Redis',
  group: '平仓锁续期',
});

const ACCT = 'test-1546-account';
const SYM = 'BTC-01JAN99-15460-C';
const KEY = closeLockKey(ACCT, SYM);
const TTL = 300;

afterAll(() => {
  if (REDIS_UP) void redis.del(KEY);
});

describe.skipIf(!REDIS_UP)('engine close lock renewal (#1546)', () => {
  test('clearing 5 conflicts past the TTL keeps the lock; nobody else gets in; released after', async () => {
    await redis.del(KEY);
    const secondCloser: boolean[] = [];
    const out = await withLock(KEY, TTL, async (lease) => {
      for (let i = 0; i < 5; i++) {
        await sleep(TTL + 50);
        const other = await apiWithLock(
          apiCloseLockKey(ACCT, SYM),
          TTL,
          async () => 'api-closed',
        );
        secondCloser.push(other.acquired);
      }
      return { lost: lease.lost, confirmed: await lease.confirm() };
    });
    expect(out).toEqual({
      acquired: true,
      value: { lost: false, confirmed: true },
    });
    expect(secondCloser).toEqual([false, false, false, false, false]);
    expect(await redis.get(KEY)).toBeNull();
    await sleep(TTL);
    expect(await redis.get(KEY)).toBeNull();
  });

  test('a lock taken over mid-hold: confirm() refuses, and the release leaves the new holder alone', async () => {
    await redis.del(KEY);
    const out = await withLock(KEY, TTL, async (lease) => {
      await redis.set(KEY, 'someone-else', 'PX', 10_000);
      await sleep(TTL);
      return { lost: lease.lost, confirmed: await lease.confirm() };
    });
    expect(out).toEqual({
      acquired: true,
      value: { lost: true, confirmed: false },
    });
    expect(await redis.get(KEY)).toBe('someone-else');
    await redis.del(KEY);
  });
});
