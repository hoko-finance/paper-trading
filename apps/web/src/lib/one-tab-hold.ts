export function holdInOneTab(
  name: string,
  hold: () => () => void,
  locks: Pick<LockManager, 'request'> | undefined = browserLocks(),
): () => void {
  if (!locks) return hold();
  const abort = new AbortController();
  let done = false;
  let letGo: (() => void) | undefined;
  void locks
    .request(
      name,
      { signal: abort.signal },
      () =>
        new Promise<void>((resolve) => {
          if (done) {
            resolve();
            return;
          }
          const release = hold();
          letGo = () => {
            release();
            resolve();
          };
        }),
    )
    .catch(() => {});
  return () => {
    if (done) return;
    done = true;
    abort.abort();
    letGo?.();
  };
}

function browserLocks(): Pick<LockManager, 'request'> | undefined {
  const n = (globalThis as { navigator?: { locks?: LockManager } }).navigator;
  return n?.locks;
}
