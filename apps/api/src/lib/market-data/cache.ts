const MAX_ENTRIES = 500;
const store = new Map<string, { exp: number; value: unknown }>();
const inflight = new Map<string, Promise<unknown>>();

function evictForInsert(now: number): void {
  if (store.size < MAX_ENTRIES) return;
  for (const [k, v] of store) if (v.exp <= now) store.delete(k);
  while (store.size >= MAX_ENTRIES) {
    const oldest = store.keys().next().value;
    if (oldest === undefined) break;
    store.delete(oldest);
  }
}

export async function cachedPerUser<T>(
  key: string,
  ttlMs: number,
  fn: () => Promise<T>,
): Promise<T> {
  const hit = store.get(key);
  if (hit && hit.exp > Date.now()) return hit.value as T;
  const pending = inflight.get(key);
  if (pending !== undefined) return (await pending) as T;
  const task = fn()
    .then((value) => {
      const now = Date.now();
      if (store.delete(key) === false) evictForInsert(now);
      store.set(key, { exp: now + ttlMs, value });
      return value;
    })
    .finally(() => inflight.delete(key));
  inflight.set(key, task);
  return (await task) as T;
}

export function forgetUser(userId: string): void {
  const prefix = `${userId}:`;
  for (const k of store.keys()) if (k.startsWith(prefix)) store.delete(k);
}
