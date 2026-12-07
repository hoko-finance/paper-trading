export interface LockManagerLike {
  request(
    name: string,
    options: { signal?: AbortSignal },
    callback: (lock: unknown) => Promise<void> | void,
  ): Promise<unknown>;
}

function defaultLocks(): LockManagerLike | null {
  const nav = globalThis.navigator as
    | { locks?: Partial<LockManagerLike> }
    | undefined;
  return typeof nav?.locks?.request === 'function'
    ? (nav.locks as LockManagerLike)
    : null;
}

export function acquireLeadership(
  name: string,
  onLeader: (leader: boolean) => void,
  locks: LockManagerLike | null = defaultLocks(),
): () => void {
  if (!locks) {
    onLeader(true);
    return () => onLeader(false);
  }
  const abort = new AbortController();
  let release: (() => void) | undefined;
  let disposed = false;
  locks
    .request(name, { signal: abort.signal }, () => {
      if (disposed) return;
      onLeader(true);
      return new Promise<void>((resolve) => {
        release = resolve;
      });
    })
    .catch(() => {});
  return () => {
    if (disposed) return;
    disposed = true;
    abort.abort();
    if (release) {
      release();
      release = undefined;
      onLeader(false);
    }
  };
}
