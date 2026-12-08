export type NotificationCategory =
  | 'fill'
  | 'tpsl'
  | 'expiry'
  | 'liq'
  | 'copy'
  | 'market'
  | 'commission'
  | 'account'
  | 'price';

export const NOTIFICATION_CATEGORIES: readonly NotificationCategory[] = [
  'fill',
  'tpsl',
  'expiry',
  'liq',
  'copy',
  'market',
  'commission',
  'account',
  'price',
];

export function isNotificationCategory(
  value: unknown,
): value is NotificationCategory {
  return (
    typeof value === 'string' &&
    (NOTIFICATION_CATEGORIES as readonly string[]).includes(value)
  );
}

const IN_APP_ONLY: readonly NotificationCategory[] = ['market', 'commission'];

export function isPushableCategory(category: NotificationCategory): boolean {
  return !IN_APP_ONLY.includes(category);
}

export interface NotificationPayload {
  title: string;
  body?: string;
  category?: NotificationCategory;
  url?: string;
  tag?: string;
  timestamp?: number;
}

export function parseNotificationPayload(
  raw: unknown,
): NotificationPayload | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const o = raw as Record<string, unknown>;
  const title = typeof o.title === 'string' ? o.title.trim() : '';
  if (!title) return null;
  return {
    title,
    ...(typeof o.body === 'string' ? { body: o.body } : {}),
    ...(isNotificationCategory(o.category) ? { category: o.category } : {}),
    ...(typeof o.url === 'string' ? { url: o.url } : {}),
    ...(typeof o.tag === 'string' ? { tag: o.tag } : {}),
    ...(typeof o.timestamp === 'number' ? { timestamp: o.timestamp } : {}),
  };
}

export const QUIET_HOURS = { startHour: 23, endHour: 8 } as const;

const QUIET_EXEMPT: readonly NotificationCategory[] = ['liq'];

export function isQuietHourAt(nowMs: number, tzOffsetMinutes: number): boolean {
  const localHour = new Date(nowMs - tzOffsetMinutes * 60_000).getUTCHours();
  return localHour >= QUIET_HOURS.startHour || localHour < QUIET_HOURS.endHour;
}

export function isQuietHour(now: Date): boolean {
  return isQuietHourAt(now.getTime(), now.getTimezoneOffset());
}

export function isSuppressedAt(
  category: NotificationCategory | undefined,
  nowMs: number,
  tzOffsetMinutes: number,
): boolean {
  if (category && QUIET_EXEMPT.includes(category)) return false;
  return isQuietHourAt(nowMs, tzOffsetMinutes);
}

export function isSuppressedNow(
  category: NotificationCategory | undefined,
  now: Date,
): boolean {
  return isSuppressedAt(category, now.getTime(), now.getTimezoneOffset());
}

export interface NotificationPreferences {
  categories: Partial<Record<NotificationCategory, boolean>>;
  quietHours: boolean;
  tzOffsetMinutes?: number;
  timeZone?: string;
}

export function tzOffsetMinutesOf(
  zone: string,
  nowMs: number,
): number | undefined {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    }).formatToParts(nowMs);
  } catch {
    return undefined;
  }
  const n = (type: string) =>
    Number(parts.find((p) => p.type === type)?.value ?? Number.NaN);
  const wall = Date.UTC(
    n('year'),
    n('month') - 1,
    n('day'),
    n('hour'),
    n('minute'),
    n('second'),
  );
  if (!Number.isFinite(wall)) return undefined;
  return Math.round((Math.floor(nowMs / 1000) * 1000 - wall) / 60_000);
}

export function quietHoursOffsetOf(
  preferences: NotificationPreferences | null | undefined,
  nowMs: number,
): number | undefined {
  const named = preferences?.timeZone
    ? tzOffsetMinutesOf(preferences.timeZone, nowMs)
    : undefined;
  if (named !== undefined) return named;
  return typeof preferences?.tzOffsetMinutes === 'number'
    ? preferences.tzOffsetMinutes
    : undefined;
}

export function shouldDeliver(
  category: NotificationCategory,
  preferences: NotificationPreferences | null | undefined,
  nowMs: number,
  options: { bypassQuietHours?: boolean } = {},
): boolean {
  if (!isPushableCategory(category)) return false;
  if (preferences?.categories?.[category] === false) return false;

  const tzOffsetMinutes = quietHoursOffsetOf(preferences, nowMs);
  if (
    !options.bypassQuietHours &&
    tzOffsetMinutes !== undefined &&
    preferences?.quietHours !== false &&
    isSuppressedAt(category, nowMs, tzOffsetMinutes)
  ) {
    return false;
  }
  return true;
}

export function safeNotificationUrl(raw: unknown, origin: string): string {
  const fallback = new URL('/notifications', origin).href;
  if (typeof raw !== 'string' || !raw.startsWith('/')) return fallback;
  if (raw.startsWith('//') || hasUrlControlChar(raw)) return fallback;
  const resolved = new URL(raw, origin);
  return resolved.origin === new URL(origin).origin ? resolved.href : fallback;
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: blocking control characters is the whole point
const URL_CONTROL_CHAR = /[\u0000-\u001f\u007f]/;
export function hasUrlControlChar(value: string): boolean {
  return URL_CONTROL_CHAR.test(value);
}

export function sanitizeNotificationPath(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const value = raw.trim();
  if (!value.startsWith('/') || value.startsWith('//')) return undefined;
  if (value.includes('\\')) return undefined;
  if (hasUrlControlChar(value)) return undefined;
  return value;
}

export const PUSH_SERVICE_HOST_SUFFIXES = [
  'fcm.googleapis.com',
  'android.googleapis.com',
  'push.services.mozilla.com',
  'push.apple.com',
  'notify.windows.com',
] as const;

export function isKnownPushEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.port !== '') return false;
  const host = url.hostname.toLowerCase();
  return PUSH_SERVICE_HOST_SUFFIXES.some(
    (suffix) => host === suffix || host.endsWith(`.${suffix}`),
  );
}
