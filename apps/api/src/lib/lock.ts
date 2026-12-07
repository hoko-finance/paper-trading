import { randomBytes } from 'node:crypto';
import { redis } from './redis';

export function closeLockKey(accountId: string, symbol: string): string {
  return `lock:close:${accountId}:${symbol}`;
}

const RELEASE_LUA = `
if redis.call('get', KEYS[1]) == ARGV[1] then
  return redis.call('del', KEYS[1])
end
return 0
`;

const REDIS_OP_TIMEOUT_MS = 2_000;

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    p,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`timeout after ${ms}ms`)), ms),
    ),
  ]);
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export type LockOutcome<T> = { acquired: true; value: T } | { acquired: false };

export async function withLock<T>(
  key: string,
  ttlMs: number,
  fn: () => Promise<T>,
): Promise<LockOutcome<T>> {
  const token = randomBytes(16).toString('hex');
  let contended = false;
  try {
    const set = await withTimeout(
      redis.set(key, token, 'PX', ttlMs, 'NX'),
      REDIS_OP_TIMEOUT_MS,
    );
    contended = set !== 'OK';
  } catch (e) {
    console.warn(
      `[lock] acquire failed, proceeding unlocked key=${key}: ${errMsg(e)}`,
    );
  }
  if (contended) return { acquired: false };

  try {
    return { acquired: true, value: await fn() };
  } finally {
    try {
      await withTimeout(
        redis.eval(RELEASE_LUA, 1, key, token),
        REDIS_OP_TIMEOUT_MS,
      );
    } catch (e) {
      console.warn(`[lock] release failed key=${key}: ${errMsg(e)}`);
    }
  }
}

export function tpslOrderLockKey(localOrderId: string): string {
  return `lock:tpsl-order:${localOrderId}`;
}

export function tpslPropagateLockKey(templateId: string): string {
  return `lock:tpsl-propagate:${templateId}`;
}

export type RequiredLockOutcome<T> =
  | { acquired: true; value: T }
  | { acquired: false };

export class LockUnavailableError extends Error {
  constructor(cause: string) {
    super(`lock unavailable: ${cause}`);
    this.name = 'LockUnavailableError';
  }
}

function abandonAcquire(key: string, token: string): void {
  redis.eval(RELEASE_LUA, 1, key, token).catch(() => undefined);
}

export async function withRequiredLock<T>(
  key: string,
  ttlMs: number,
  fn: (token: string) => Promise<T>,
): Promise<RequiredLockOutcome<T>> {
  const token = randomBytes(16).toString('hex');
  let set: string | null;
  try {
    set = await withTimeout(
      redis.set(key, token, 'PX', ttlMs, 'NX'),
      REDIS_OP_TIMEOUT_MS,
    );
  } catch (e) {
    abandonAcquire(key, token);
    throw new LockUnavailableError(errMsg(e));
  }
  if (set !== 'OK') return { acquired: false };
  try {
    return { acquired: true, value: await fn(token) };
  } finally {
    try {
      await withTimeout(
        redis.eval(RELEASE_LUA, 1, key, token),
        REDIS_OP_TIMEOUT_MS,
      );
    } catch (e) {
      console.warn(`[lock] release failed key=${key}: ${errMsg(e)}`);
    }
  }
}

const EXTEND_LUA = `
if redis.call('get', KEYS[1]) == ARGV[1] then
  return redis.call('pexpire', KEYS[1], ARGV[2])
end
return 0
`;

export type ExtendOutcome = 'extended' | 'lost' | 'unavailable';

export async function tryExtendLock(
  key: string,
  token: string,
  ttlMs: number,
): Promise<ExtendOutcome> {
  try {
    const r = await withTimeout(
      redis.eval(EXTEND_LUA, 1, key, token, String(ttlMs)),
      REDIS_OP_TIMEOUT_MS,
    );
    return Number(r) === 1 ? 'extended' : 'lost';
  } catch (e) {
    console.warn(`[lock] extend failed key=${key}: ${errMsg(e)}`);
    return 'unavailable';
  }
}

export async function extendLock(
  key: string,
  token: string,
  ttlMs: number,
): Promise<boolean> {
  return (await tryExtendLock(key, token, ttlMs)) === 'extended';
}

export type LockRenewFailure = 'lock_lost' | 'lock_unavailable';

export function lockRenewFailureStatus(reason: LockRenewFailure): 409 | 503 {
  return reason === 'lock_unavailable' ? 503 : 409;
}

export type LockRenew = (() => Promise<boolean>) & {
  readonly failure: LockRenewFailure;
};

export function lockRenewer(
  locks: [key: string, token: string][],
  ttlMs: number,
): LockRenew {
  let last = Date.now();
  let failure: LockRenewFailure = 'lock_lost';
  const renew = async () => {
    if (Date.now() - last < ttlMs / 3) return true;
    for (const [key, token] of locks) {
      const r = await tryExtendLock(key, token, ttlMs);
      if (r !== 'extended') {
        failure = r === 'unavailable' ? 'lock_unavailable' : 'lock_lost';
        return false;
      }
    }
    last = Date.now();
    return true;
  };
  return Object.defineProperty(renew, 'failure', {
    get: () => failure,
  }) as LockRenew;
}
