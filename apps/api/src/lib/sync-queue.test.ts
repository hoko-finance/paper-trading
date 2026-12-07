import { describe, expect, test } from 'bun:test';
import { queueAfter } from './sync-queue';

function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void } {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('queueAfter', () => {
  test('calls that hit an in-flight run share one successor round (rather than each running its own)', async () => {
    const queued = new Map<string, Promise<number>>();
    const running = deferred<void>();
    let started = 0;
    const start = async () => {
      started++;
      return started;
    };

    const a = queueAfter(queued, 'acc', running.promise, start);
    const b = queueAfter(queued, 'acc', running.promise, start);
    const c = queueAfter(queued, 'acc', running.promise, start);
    await tick();
    expect(started).toBe(0);

    running.resolve();
    expect(await Promise.all([a, b, c])).toEqual([1, 1, 1]);
    expect(started).toBe(1);
  });

  test('callers arriving after the successor round starts queue behind it instead of receiving it', async () => {
    const queued = new Map<string, Promise<number>>();
    const running = deferred<void>();
    const second = deferred<number>();
    let started = 0;
    const starts: Promise<number>[] = [second.promise];
    const start = () => {
      started++;
      return starts[started - 1] ?? Promise.resolve(started);
    };

    const first = queueAfter(queued, 'acc', running.promise, start);
    running.resolve();
    await tick();
    expect(started).toBe(1);
    expect(queued.has('acc')).toBe(false);

    const later = queueAfter(queued, 'acc', first, start);
    await tick();
    expect(started).toBe(1);
    second.resolve(1);
    await later;
    expect(started).toBe(2);
  });

  test('the successor still runs when the in-flight round fails (its failure does not mean this round should not run)', async () => {
    const queued = new Map<string, Promise<string>>();
    const running = Promise.reject(new Error('上游 500'));
    const next = await queueAfter(queued, 'acc', running, async () => 'ok');
    expect(next).toBe('ok');
  });

  test('keyed per account: two accounts do not queue behind each other', async () => {
    const queued = new Map<string, Promise<string>>();
    const running = deferred<void>();
    const seen: string[] = [];
    const a = queueAfter(queued, 'acc-1', running.promise, async () => {
      seen.push('acc-1');
      return 'a';
    });
    const b = queueAfter(queued, 'acc-2', running.promise, async () => {
      seen.push('acc-2');
      return 'b';
    });
    running.resolve();
    await Promise.all([a, b]);
    expect(seen.sort()).toEqual(['acc-1', 'acc-2']);
  });
});
