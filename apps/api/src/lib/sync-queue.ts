export function queueAfter<T>(
  queued: Map<string, Promise<T>>,
  key: string,
  running: Promise<unknown>,
  start: () => Promise<T>,
): Promise<T> {
  const already = queued.get(key);
  if (already) return already;
  const next = running
    .catch(() => {})
    .then(() => {
      if (queued.get(key) === next) queued.delete(key);
      return start();
    });
  queued.set(key, next);
  return next;
}
