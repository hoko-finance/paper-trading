type LockableOrientation = ScreenOrientation & {
  lock?: (o: 'landscape') => Promise<void>;
  unlock?: () => void;
};

export function isRealPhone(
  env: { coarse: boolean; ua: string } = {
    coarse:
      typeof matchMedia === 'function' &&
      matchMedia('(pointer: coarse)').matches,
    ua: typeof navigator === 'undefined' ? '' : navigator.userAgent,
  },
): boolean {
  return env.coarse && /Android|iPhone|iPod|Mobile/i.test(env.ua);
}

export type LandscapeResult = 'locked' | 'manual';

const ENTER_TIMEOUT_MS = 1_500;

export async function enterLandscape(
  doc: Document = document,
  orientation: LockableOrientation | undefined = typeof screen === 'undefined'
    ? undefined
    : (screen.orientation as LockableOrientation | undefined),
  timeoutMs: number = ENTER_TIMEOUT_MS,
): Promise<LandscapeResult> {
  if (!orientation?.lock) return 'manual';
  const full = doc.fullscreenElement
    ? Promise.resolve()
    : doc.documentElement.requestFullscreen?.();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error('enterLandscape: timed out')),
      timeoutMs,
    );
  });
  try {
    await Promise.race([
      (async () => {
        await full;
        await orientation.lock('landscape');
      })(),
      deadline,
    ]);
    return 'locked';
  } catch {
    if (doc.fullscreenElement) await doc.exitFullscreen().catch(() => {});
    return 'manual';
  } finally {
    clearTimeout(timer);
  }
}

export async function exitLandscape(
  doc: Document = document,
  orientation: LockableOrientation | undefined = typeof screen === 'undefined'
    ? undefined
    : (screen.orientation as LockableOrientation | undefined),
): Promise<void> {
  try {
    orientation?.unlock?.();
  } catch {}
  if (doc.fullscreenElement) await doc.exitFullscreen().catch(() => {});
}

export function shouldRevertOnFullscreenChange(s: {
  fullscreenElement: unknown;
  manualRotate: boolean;
  entering: boolean;
}): boolean {
  return !s.fullscreenElement && !s.manualRotate && !s.entering;
}

export function fakeLandscape(s: {
  landscape: boolean;
  result: LandscapeResult | undefined;
  portrait: boolean;
}): boolean {
  return s.landscape && s.result === 'manual' && s.portrait;
}

export function shouldExitOnPortrait(s: {
  landscape: boolean;
  portrait: boolean;
  sawRealLandscape: boolean;
}): boolean {
  return s.landscape && s.portrait && s.sawRealLandscape;
}
