import { afterEach, describe, expect, test } from 'bun:test';
import {
  closeLockKey,
  heldLease,
  LOCK_MAX_HOLD_MS,
  LockUnavailableError,
  tpslOrderLockKey,
  tpslPropagateLockKey,
  withRequiredLock,
} from './lock';
import { redis } from './redis';

describe('closeLockKey (cross-process contract)', () => {
  test('format is fixed as lock:close:{accountId}:{symbol}', () => {
    expect(closeLockKey('acct-1', 'BTC-USD-250101-100000-C')).toBe(
      'lock:close:acct-1:BTC-USD-250101-100000-C',
    );
  });

  test('both account and symbol go into the key (different accounts/symbols never block each other)', () => {
    expect(closeLockKey('a', 'SYM')).not.toBe(closeLockKey('b', 'SYM'));
    expect(closeLockKey('a', 'SYM1')).not.toBe(closeLockKey('a', 'SYM2'));
  });
});

describe('tpslOrderLockKey / tpslPropagateLockKey (cross-process contract)', () => {
  test('order level: lock:tpsl-order:{localOrderId}', () => {
    expect(tpslOrderLockKey('ord-1')).toBe('lock:tpsl-order:ord-1');
  });

  test('template level: lock:tpsl-propagate:{templateId}', () => {
    expect(tpslPropagateLockKey('tpl-1')).toBe('lock:tpsl-propagate:tpl-1');
  });

  test('different prefix from the close lock (the two locks are held stacked in order and must not displace each other)', () => {
    expect(tpslOrderLockKey('x')).not.toBe(closeLockKey('x', 'x'));
  });
});

describe('division of labor among the lock primitives', () => {
  test('withLock stays fail-open, withRequiredLock is not fail-open', async () => {
    const src = await Bun.file(new URL('./lock.ts', import.meta.url)).text();
    expect(src).toContain('proceeding unlocked');
    expect(src).toContain('LockUnavailableError');
    const required = src.slice(
      src.indexOf('export async function withRequiredLock'),
    );
    expect(required).not.toContain('proceeding unlocked');
  });
});

describe('withRequiredLock acquisition timeout', () => {
  const originalSet = redis.set.bind(redis);
  const originalEval = redis.eval.bind(redis);
  afterEach(() => {
    redis.set = originalSet;
    redis.eval = originalEval;
  });

  test('throws LockUnavailableError and sends a RELEASE with the same token', async () => {
    const order: string[] = [];
    let setToken: unknown;
    let evalArgs: unknown[] = [];
    redis.set = ((_key: string, token: string) => {
      order.push('set');
      setToken = token;
      return new Promise((r) => setTimeout(() => r('OK'), 2_500));
    }) as unknown as typeof redis.set;
    redis.eval = (async (...args: unknown[]) => {
      order.push('eval');
      evalArgs = args;
      return 1;
    }) as unknown as typeof redis.eval;

    let ran = false;
    const p = withRequiredLock('lock:close:t:SYM', 30_000, async () => {
      ran = true;
    });
    await expect(p).rejects.toBeInstanceOf(LockUnavailableError);
    expect(ran).toBe(false);
    expect(order).toEqual(['set', 'eval']);
    expect(String(evalArgs[0])).toContain("redis.call('del', KEYS[1])");
    expect(evalArgs.slice(1)).toEqual([1, 'lock:close:t:SYM', setToken]);
  });
});

describe('heldLease: when confirm() stops answering true (#1571)', () => {
  const originalEval = redis.eval.bind(redis);
  afterEach(() => {
    redis.eval = originalEval;
  });
  const TTL = 150_000;
  const extend = (outcome: 'extended' | 'lost' | 'unavailable') => {
    redis.eval = (async () => {
      if (outcome === 'unavailable') throw new Error('connection is closed');
      return outcome === 'extended' ? 1 : 0;
    }) as unknown as typeof redis.eval;
  };

  test('Redis unreachable: still true within the TTL, false past it', async () => {
    let t = 1_000_000;
    const { lease, stop } = heldLease('lock:close:a:S', 'tok', TTL, () => t);
    try {
      extend('unavailable');
      t += TTL - 1;
      expect(await lease.confirm()).toBe(true);
      t += 2;
      expect(await lease.confirm()).toBe(false);
      expect(lease.lost).toBe(true);
    } finally {
      stop();
    }
  });

  test('a renewal that lands moves the window', async () => {
    let t = 1_000_000;
    const { lease, stop } = heldLease('lock:close:a:S', 'tok', TTL, () => t);
    try {
      t += TTL - 10;
      extend('extended');
      expect(await lease.confirm()).toBe(true);
      extend('unavailable');
      t += TTL - 10;
      expect(await lease.confirm()).toBe(true);
    } finally {
      stop();
    }
  });

  test('taken over: false at once', async () => {
    const { lease, stop } = heldLease('lock:close:a:S', 'tok', TTL);
    try {
      extend('lost');
      expect(await lease.confirm()).toBe(false);
    } finally {
      stop();
    }
  });

  test('held past LOCK_MAX_HOLD_MS: false, and Redis is no longer asked', async () => {
    let t = 1_000_000;
    let asked = 0;
    redis.eval = (async () => {
      asked += 1;
      return 1;
    }) as unknown as typeof redis.eval;
    const { lease, stop } = heldLease('lock:close:a:S', 'tok', TTL, () => t);
    try {
      t += LOCK_MAX_HOLD_MS - 1;
      expect(await lease.confirm()).toBe(true);
      t += 2;
      expect(await lease.confirm()).toBe(false);
      expect(asked).toBe(1);
    } finally {
      stop();
    }
  });
});
