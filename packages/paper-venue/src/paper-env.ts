import { PAPER_ONLY_BUILD } from '@hoko/schemas/paper-only';

export const PAPER_SCRUBBED_NOTIFICATION_KEYS = [
  'TELEGRAM_BOT_TOKEN',
  'TELEGRAM_BOT_USERNAME',
  'TELEGRAM_WEBHOOK_URL',
  'TELEGRAM_WEBHOOK_SECRET_TOKEN',
  'VITE_VAPID_PUBLIC_KEY',
  'VAPID_PRIVATE_KEY',
  'VAPID_SUBJECT',
] as const;

export function paperFlagOn(raw: string | undefined): boolean {
  if (PAPER_ONLY_BUILD) return true;
  const v = raw ?? '';
  return v === '1' || v.toLowerCase() === 'true';
}

export function scrubPaperNotificationEnv(
  target: Record<string, string | undefined>,
): string[] {
  if (!paperFlagOn(target.HOKO_PAPER)) return [];
  const had: string[] = [];
  for (const key of PAPER_SCRUBBED_NOTIFICATION_KEYS) {
    if ((target[key] ?? '').trim()) had.push(key);
    target[key] = '';
  }
  return had;
}
