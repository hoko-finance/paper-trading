const STORAGE_KEY = 'hoko:preload-error-reload-at';
export const PRELOAD_RELOAD_WINDOW_MS = 10_000;

let reloading = false;

export function shouldReloadOnPreloadError(
  lastReloadAt: number | null,
  now: number,
  windowMs: number = PRELOAD_RELOAD_WINDOW_MS,
): boolean {
  if (lastReloadAt === null || !Number.isFinite(lastReloadAt)) return true;
  return now - lastReloadAt > windowMs || now < lastReloadAt;
}

export function isReloadingForStaleChunk(): boolean {
  return reloading;
}

interface PreloadReloadDeps {
  storage: Pick<Storage, 'getItem' | 'setItem'>;
  now: () => number;
  reload: () => void;
}

export function handlePreloadError(
  event: Pick<Event, 'preventDefault'>,
  deps: PreloadReloadDeps,
): boolean {
  if (reloading) {
    event.preventDefault();
    return true;
  }
  const now = deps.now();
  try {
    const raw = deps.storage.getItem(STORAGE_KEY);
    if (!shouldReloadOnPreloadError(raw === null ? null : Number(raw), now)) {
      return false;
    }
    deps.storage.setItem(STORAGE_KEY, String(now));
  } catch {
    return false;
  }
  reloading = true;
  event.preventDefault();
  console.warn(
    '[preload] 动态 import 失败，按旧页面要旧 chunk 处理，自动重载一次',
  );
  deps.reload();
  return true;
}

export function resetPreloadReloadStateForTest(): void {
  reloading = false;
}

export function installPreloadErrorReload(): void {
  window.addEventListener('vite:preloadError', (event) => {
    let storage: Storage;
    try {
      storage = window.sessionStorage;
    } catch {
      return;
    }
    handlePreloadError(event, {
      storage,
      now: Date.now,
      reload: () => window.location.reload(),
    });
  });
}
