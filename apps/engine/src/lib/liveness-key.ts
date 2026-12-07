import { randomBytes } from 'node:crypto';
import type { Redis } from 'ioredis';
import { errMsg } from './util';

export type LivenessRedis = Pick<Redis, 'set' | 'eval'>;

const DEL_IF_OURS_LUA =
  "local v = redis.call('get', KEYS[1]) if v and string.sub(v, 1, string.len(ARGV[1])) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";

const MIN_BEAT_INTERVAL_MS = 5_000;

export class LivenessKey {
  private readonly owner = `${process.pid}-${randomBytes(3).toString('hex')}`;
  private pending?: Promise<void>;
  private stopped = false;
  private lastErrorLogAt = 0;
  private lastBeatAt = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly redis: LivenessRedis,
    private readonly key: string,
    private readonly ttlMs: number,
    private readonly minIntervalMs = MIN_BEAT_INTERVAL_MS,
    private readonly now: () => number = Date.now,
  ) {}

  beat(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.pending) return this.pending;
    const now = this.now();
    if (now - this.lastBeatAt < this.minIntervalMs) return Promise.resolve();
    this.lastBeatAt = now;
    const p = this.redis
      .set(this.key, `${this.owner}|${now}`, 'PX', this.ttlMs)
      .then(
        () => {},
        (e: unknown) => {
          const at = this.now();
          if (at - this.lastErrorLogAt > 30_000) {
            this.lastErrorLogAt = at;
            console.warn(`[liveness] ${this.key} write failed: ${errMsg(e)}`);
          }
        },
      )
      .finally(() => {
        if (this.pending === p) this.pending = undefined;
      });
    this.pending = p;
    return p;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    await this.pending;
    try {
      await this.redis.eval(DEL_IF_OURS_LUA, 1, this.key, `${this.owner}|`);
    } catch {}
  }
}
