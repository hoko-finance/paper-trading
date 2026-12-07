import { registerSecret } from '@hoko/telemetry';

let cached: NotificationConfig | null = null;

export interface VapidConfig {
  publicKey: string;
  privateKey: string;
  subject: string;
}

export interface TelegramConfig {
  botToken: string;
  botUserName: string | null;
  webhookUrl: string | null;
  webhookSecret: string | null;
}

export interface NotificationConfig {
  vapid: VapidConfig | null;
  telegram: TelegramConfig | null;
  webOrigin: string;
}

function trimmed(key: string): string {
  return (process.env[key] ?? '').trim();
}

export function normalizeBotUserName(raw: string): string | null {
  const value = raw
    .trim()
    .replace(/^https?:\/\/(?:t|telegram)\.me\//i, '')
    .replace(/^@/, '');
  if (!value || /\s/.test(value)) return null;
  return value;
}

export function notificationConfig(): NotificationConfig {
  if (cached) return cached;
  const publicKey = trimmed('VITE_VAPID_PUBLIC_KEY');
  const privateKey = trimmed('VAPID_PRIVATE_KEY');
  const botToken = trimmed('TELEGRAM_BOT_TOKEN');
  const webhookSecret = trimmed('TELEGRAM_WEBHOOK_SECRET_TOKEN');
  for (const secret of [privateKey, botToken, webhookSecret]) {
    registerSecret(secret);
  }
  cached = {
    vapid:
      publicKey && privateKey
        ? {
            publicKey,
            privateKey,
            subject: trimmed('VAPID_SUBJECT') || 'mailto:support@hoko.finance',
          }
        : null,
    telegram: botToken
      ? {
          botToken,
          botUserName: normalizeBotUserName(trimmed('TELEGRAM_BOT_USERNAME')),
          webhookUrl: trimmed('TELEGRAM_WEBHOOK_URL') || null,
          webhookSecret: webhookSecret || null,
        }
      : null,
    webOrigin: (
      trimmed('PUBLIC_WEB_ORIGIN') || 'http://localhost:5173'
    ).replace(/\/+$/, ''),
  };
  return cached;
}

export function resetNotificationConfig(): void {
  cached = null;
}

export function absoluteUrl(path: string | null | undefined): string {
  const { webOrigin } = notificationConfig();
  if (!path) return `${webOrigin}/notifications`;
  return `${webOrigin}${path}`;
}

export function telegramLinkable(): boolean {
  try {
    const u = new URL(notificationConfig().webOrigin);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const host = u.hostname;
    if (host === 'localhost' || host.endsWith('.localhost')) return false;
    if (host === '::1' || host === '[::1]' || host === '0.0.0.0') return false;
    if (/^127\./.test(host)) return false;
    if (/^10\./.test(host) || /^192\.168\./.test(host)) return false;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return false;
    return host.includes('.');
  } catch {
    return false;
  }
}
