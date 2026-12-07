export type InstallHintKind =
  | 'ios'
  | 'android-prompt'
  | 'android-manual'
  | 'in-app';

export interface InstallHintEnv {
  userAgent: string;
  maxTouchPoints: number;
  standalone: boolean;
  canPrompt: boolean;
}

export const INSTALL_HINT_SNOOZE_MS = 14 * 24 * 60 * 60 * 1000;

const IN_APP_UA =
  /MicroMessenger|\bQQ\/|FBAN|FBAV|Instagram|\bLine\/|DingTalk|Weibo|BytedanceWebview|musical_ly|; wv\)/i;

export function isIosDevice(userAgent: string, maxTouchPoints: number) {
  return (
    /iP(hone|ad|od)/.test(userAgent) ||
    (/Macintosh/.test(userAgent) && maxTouchPoints > 1)
  );
}

export function installHintKind(env: InstallHintEnv): InstallHintKind | null {
  if (env.standalone) return null;
  const ios = isIosDevice(env.userAgent, env.maxTouchPoints);
  const android = /Android/i.test(env.userAgent);
  if (!ios && !android) return null;
  if (IN_APP_UA.test(env.userAgent)) return 'in-app';
  if (ios) return 'ios';
  return env.canPrompt ? 'android-prompt' : 'android-manual';
}

const NO_HINT_PATH = /^\/(perps|options)(\/|$)/;

export function installHintAllowedOn(pathname: string): boolean {
  return !NO_HINT_PATH.test(pathname);
}

export function installHintSnoozed(dismissedAt: number | null, now: number) {
  if (dismissedAt == null || !Number.isFinite(dismissedAt)) return false;
  return now - dismissedAt >= 0 && now - dismissedAt < INSTALL_HINT_SNOOZE_MS;
}
