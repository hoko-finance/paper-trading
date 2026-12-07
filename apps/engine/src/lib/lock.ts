import { randomBytes } from 'node:crypto';
import { redis } from './redis';
import { errMsg, withTimeout } from './util';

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

export interface LockLease {
  readonly lost: boolean;
  confirm(): Promise<boolean>;
}

const UNLOCKED_LEASE: LockLease = {
  lost: false,
  confirm: async () => true,
};

export const LOCK_MAX_HOLD_MS = 10 * 60_000;

export function heldLease(
  key: string,
  token: string,
  ttlMs: number,
  now: () => number = Date.now,
): { lease: LockLease; stop: () => void } {
  let lost = false;
  let inFlight = false;
  const since = now();
  let lastExtended = since;
  const lose = (why: string) => {
    lost = true;
    console.warn(`[lock] lost while held key=${key} (${why})`);
  };
  const renew = async (): Promise<boolean> => {
    if (lost) return false;
    if (now() - since > LOCK_MAX_HOLD_MS) {
      lose(`held past ${LOCK_MAX_HOLD_MS}ms`);
      return false;
    }
    const r = await tryExtendLock(key, token, ttlMs);
    if (r === 'extended') {
      lastExtended = now();
    } else if (r === 'lost') {
      lose('taken over or expired');
    } else if (now() - lastExtended > ttlMs) {
      lose(`no renewal for over ${ttlMs}ms`);
    }
    return !lost;
  };
  const timer = setInterval(
    () => {
      if (inFlight) return;
      inFlight = true;
      void renew()
        .catch(() => false)
        .finally(() => {
          inFlight = false;
        });
    },
    Math.max(1, Math.floor(ttlMs / 3)),
  );
  timer.unref?.();
  return {
    lease: {
      get lost() {
        return lost;
      },
      confirm: renew,
    },
    stop: () => clearInterval(timer),
  };
}

export type LockOutcome<T> = { acquired: true; value: T } | { acquired: false };

export async function withLock<T>(
  key: string,
  ttlMs: number,
  fn: (lease: LockLease) => Promise<T>,
): Promise<LockOutcome<T>> {
  const token = randomBytes(16).toString('hex');
  let contended = false;
  let held = false;
  try {
    const set = await withTimeout(
      redis.set(key, token, 'PX', ttlMs, 'NX'),
      REDIS_OP_TIMEOUT_MS,
    );
    contended = set !== 'OK';
    held = set === 'OK';
  } catch (e) {
    console.warn(
      `[lock] acquire failed, proceeding unlocked key=${key}: ${errMsg(e)}`,
    );
  }
  if (contended) return { acquired: false };

  const run = held ? heldLease(key, token, ttlMs) : undefined;
  try {
    return { acquired: true, value: await fn(run?.lease ?? UNLOCKED_LEASE) };
  } finally {
    run?.stop();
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
