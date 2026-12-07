import { describe, expect, test } from 'bun:test';
import {
  ENGINE_MONITOR_ALIVE_KEY,
  ENGINE_MONITOR_ALIVE_TTL_MS,
} from '@hoko/schemas';
import { LivenessKey, type LivenessRedis } from './liveness-key';

describe('ENGINE_MONITOR_ALIVE_KEY (cross-process contract)', () => {
  test('is engine:alive:conditional', () => {
    expect(ENGINE_MONITOR_ALIVE_KEY).toBe('engine:alive:conditional');
  });
});

function fakeRedis(opts: { failSet?: boolean } = {}) {
  const store = new Map<string, { value: string; px: number }>();
  const calls: string[] = [];
  let releaseSet: (() => void) | undefined;
  const client = {
    async set(key: string, value: string, _px: 'PX', ttl: number) {
      calls.push('set');
      if (opts.failSet) throw new Error('ECONNREFUSED');
      if (holdSets) await new Promise<void>((r) => (releaseSet = r));
      store.set(key, { value, px: ttl });
      return 'OK';
    },
    async eval(_script: string, _n: number, key: string, prefix: string) {
      calls.push('eval');
      const cur = store.get(key);
      if (cur?.value.startsWith(prefix)) {
        store.delete(key);
        return 1;
      }
      return 0;
    },
  };
  let holdSets = false;
  return {
    client: client as unknown as LivenessRedis,
    store,
    calls,
    hold: () => {
      holdSets = true;
    },
    release: () => releaseSet?.(),
  };
}

describe('LivenessKey', () => {
  test('a beat writes the key with the TTL and a timestamp', async () => {
    const r = fakeRedis();
    const k = new LivenessKey(r.client, 'k', ENGINE_MONITOR_ALIVE_TTL_MS);
    const before = Date.now();
    await k.beat();
    const v = r.store.get('k');
    expect(v?.px).toBe(ENGINE_MONITOR_ALIVE_TTL_MS);
    const ts = Number(v?.value.split('|')[1]);
    expect(ts).toBeGreaterThanOrEqual(before);
  });

  test('stop deletes our own key, then no further beats', async () => {
    const r = fakeRedis();
    const k = new LivenessKey(r.client, 'k', 30_000);
    await k.beat();
    await k.stop();
    expect(r.store.has('k')).toBe(false);
    await k.beat();
    expect(r.store.has('k')).toBe(false);
  });

  test("stop leaves a successor's key alone (rolling deploy)", async () => {
    const r = fakeRedis();
    const old = new LivenessKey(r.client, 'k', 30_000);
    const next = new LivenessKey(r.client, 'k', 30_000);
    await old.beat();
    await next.beat();
    await old.stop();
    expect(r.store.has('k')).toBe(true);
  });

  test('stop waits for a beat in flight, so the key is not resurrected', async () => {
    const r = fakeRedis();
    r.hold();
    const k = new LivenessKey(r.client, 'k', 30_000);
    void k.beat();
    const stopped = k.stop();
    r.release();
    await stopped;
    expect(r.store.has('k')).toBe(false);
  });

  test('a beat still pending is not stacked', async () => {
    const r = fakeRedis();
    r.hold();
    const k = new LivenessKey(r.client, 'k', 30_000);
    void k.beat();
    void k.beat();
    void k.beat();
    expect(r.calls.filter((c) => c === 'set')).toHaveLength(1);
    r.release();
  });

  test('a Redis error never throws to the loop', async () => {
    const r = fakeRedis({ failSet: true });
    let t = 0;
    const k = new LivenessKey(r.client, 'k', 30_000, 5_000, () => t);
    await expect(k.beat()).resolves.toBeUndefined();
    t = 1_000;
    await k.beat();
    expect(r.calls.filter((c) => c === 'set')).toHaveLength(1);
    t = 5_000;
    await k.beat();
    expect(r.calls.filter((c) => c === 'set')).toHaveLength(2);
    await expect(k.stop()).resolves.toBeUndefined();
  });
});

function expiringRedis(clock: () => number) {
  const store = new Map<string, { value: string; expiresAt: number }>();
  let sets = 0;
  const client = {
    async set(key: string, value: string, _px: 'PX', ttl: number) {
      sets += 1;
      store.set(key, { value, expiresAt: clock() + ttl });
      return 'OK';
    },
    async eval() {
      return 0;
    },
  };
  return {
    client: client as unknown as LivenessRedis,
    alive: (key: string) => {
      const v = store.get(key);
      return v !== undefined && clock() < v.expiresAt;
    },
    sets: () => sets,
  };
}

describe('LivenessKey driven by progress (scan + every row)', () => {
  const TTL = ENGINE_MONITOR_ALIVE_TTL_MS;

  test('beats closer together than the interval are one write', async () => {
    let t = 0;
    const r = expiringRedis(() => t);
    const k = new LivenessKey(r.client, 'k', TTL, 5_000, () => t);
    for (let i = 0; i < 100; i++) {
      t = i * 10;
      await k.beat();
    }
    expect(r.sets()).toBe(1);
  });

  test('a slow round that keeps moving never lapses', async () => {
    let t = 0;
    const r = expiringRedis(() => t);
    const k = new LivenessKey(r.client, 'k', TTL, 5_000, () => t);
    await k.beat();
    for (let row = 0; row < 40; row++) {
      for (let s = 0; s < 4; s++) {
        t += 1_000;
        expect(r.alive('k')).toBe(true);
      }
      await k.beat();
    }
    expect(r.alive('k')).toBe(true);
    expect(r.sets()).toBeLessThanOrEqual(Math.ceil(160_000 / 5_000) + 1);
  });

  test('stuck on one row: the key expires one TTL after the last progress', async () => {
    let t = 0;
    const r = expiringRedis(() => t);
    const k = new LivenessKey(r.client, 'k', TTL, 5_000, () => t);
    await k.beat();
    t = 6_000;
    await k.beat();
    t = 6_000 + TTL - 1;
    expect(r.alive('k')).toBe(true);
    t = 6_000 + TTL;
    expect(r.alive('k')).toBe(false);
  });

  test('a throttled beat does not extend the key (it was never written)', async () => {
    let t = 0;
    const r = expiringRedis(() => t);
    const k = new LivenessKey(r.client, 'k', TTL, 5_000, () => t);
    await k.beat();
    t = 4_000;
    await k.beat();
    t = TTL;
    expect(r.alive('k')).toBe(false);
  });
});
