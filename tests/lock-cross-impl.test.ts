import { afterAll, describe, expect, test } from 'bun:test';
import {
  closeLockKey as apiCloseLockKey,
  withLock as apiWithLock,
} from '../apps/api/src/lib/lock';
import { redis as apiRedis } from '../apps/api/src/lib/redis';
import {
  closeLockKey as engineCloseLockKey,
  withLock as engineWithLock,
} from '../apps/engine/src/lib/lock';
import { redis as engineRedis } from '../apps/engine/src/lib/redis';
import { infraUp } from './infra';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const REDIS_UP = await infraUp({
  tag: 'lock-cross-impl',
  probe: () => apiRedis.ping(),
  what: 'Redis',
  group: '跨实现互斥测试',
});

const ACCT = 'test-cross-impl-account';
const SYM = 'BTC-01JAN99-99999-P';
const OTHER_SYM = 'BTC-01JAN99-88888-P';

afterAll(() => {
  if (REDIS_UP) {
    void apiRedis.del(apiCloseLockKey(ACCT, SYM));
    void apiRedis.del(apiCloseLockKey(ACCT, OTHER_SYM));
  }
});

describe.skipIf(!REDIS_UP)(
  'close lock · api ↔ engine cross-implementation',
  () => {
    test('both sides compute the same key for the same (account, contract)', () => {
      expect(apiCloseLockKey(ACCT, SYM)).toBe(engineCloseLockKey(ACCT, SYM));
    });

    test('engine cannot take the lock while api holds it (engine conditional orders and a manual user close never sell independently)', async () => {
      const key = apiCloseLockKey(ACCT, SYM);
      await apiRedis.del(key);

      const held = apiWithLock(key, 10_000, async () => {
        await sleep(400);
        return 'api';
      });
      await sleep(100);
      const e = await engineWithLock(
        engineCloseLockKey(ACCT, SYM),
        10_000,
        async () => 'engine-body-ran',
      );
      const engineAcquired = e.acquired;
      const a = await held;

      expect(a.acquired).toBe(true);
      expect(engineAcquired).toBe(false);
    });

    test('api cannot take the lock while engine holds it (the reverse holds too)', async () => {
      const key = engineCloseLockKey(ACCT, SYM);
      await engineRedis.del(key);

      const held = engineWithLock(key, 10_000, async () => {
        await sleep(400);
        return 'engine';
      });
      await sleep(100);
      const a = await apiWithLock(
        apiCloseLockKey(ACCT, SYM),
        10_000,
        async () => 'api-body-ran',
      );
      const e = await held;

      expect(e.acquired).toBe(true);
      expect(a.acquired).toBe(false);
    });

    test('the side that fails to take the lock does not run fn (not "run later" but not at all)', async () => {
      const key = apiCloseLockKey(ACCT, SYM);
      await apiRedis.del(key);

      let bodyRuns = 0;
      const held = apiWithLock(key, 10_000, async () => {
        bodyRuns += 1;
        await sleep(300);
        return 1;
      });
      await sleep(100);
      await engineWithLock(engineCloseLockKey(ACCT, SYM), 10_000, async () => {
        bodyRuns += 1;
        return 2;
      });
      await held;

      expect(bodyRuns).toBe(1);
    });

    test('lock granularity is account × contract: different contracts never block each other', async () => {
      await apiRedis.del(apiCloseLockKey(ACCT, SYM));
      await apiRedis.del(apiCloseLockKey(ACCT, OTHER_SYM));

      const held = apiWithLock(apiCloseLockKey(ACCT, SYM), 5_000, async () => {
        await sleep(300);
        return 1;
      });
      await sleep(80);
      const other = await engineWithLock(
        engineCloseLockKey(ACCT, OTHER_SYM),
        5_000,
        async () => 2,
      );
      await held;

      expect(other.acquired).toBe(true);
    });

    test('released on normal completion (finally works), the next caller gets it immediately', async () => {
      const key = apiCloseLockKey(ACCT, SYM);
      await apiRedis.del(key);

      await apiWithLock(key, 10_000, async () => 'first');
      const leftover = await apiRedis.get(key);
      const second = await engineWithLock(
        engineCloseLockKey(ACCT, SYM),
        10_000,
        async () => 'second',
      );

      expect(leftover).toBeNull();
      expect(second.acquired).toBe(true);
    });

    test('token-compare release: after TTL expiry it never deletes a lock now owned by someone else', async () => {
      const key = apiCloseLockKey(ACCT, SYM);
      await apiRedis.del(key);
      await apiRedis.set(key, 'someone-elses-token', 'PX', 5_000);

      await apiRedis.del(key);
      await apiWithLock(key, 200, async () => {
        await sleep(350);
        await apiRedis.set(key, 'someone-elses-token', 'PX', 5_000);
      });

      expect(await apiRedis.get(key)).toBe('someone-elses-token');
      await apiRedis.del(key);
    });
  },
);

describe.skipIf(!REDIS_UP)(
  'close lock · fail-open when Redis is unavailable',
  () => {
    test('runs fn even when taking the lock fails, and returns acquired=true', async () => {
      apiRedis.disconnect();
      try {
        let ran = false;
        const r = await apiWithLock(
          apiCloseLockKey(ACCT, 'FAILOPEN-SYM'),
          10_000,
          async () => {
            ran = true;
            return 'executed';
          },
        );
        expect(ran).toBe(true);
        expect(r.acquired).toBe(true);
      } finally {
        await apiRedis.connect().catch(() => {});
      }
    }, 15_000);
  },
);
