import { type Db, schema } from '@hoko/db';
import {
  isPushableCategory,
  isQuietHourAt,
  type NotificationCategory,
  type NotificationPreferences,
  QUIET_HOURS,
  quietHoursOffsetOf,
} from '@hoko/schemas/notification-payload';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { type NotifyLang, nt, resolveUserLang } from './i18n';
import { pushConfigured, sendPush } from './push';
import { sendTelegramNotification, telegramConfigured } from './telegram';

const {
  notifications,
  pushQuietDeferrals,
  pushSubscriptions,
  telegramBindings,
  telegramQuietDeferrals,
} = schema;

export const QUIET_DIGEST_MAX_ITEMS = 10;

export const QUIET_DIGEST_PUSH_MAX_ITEMS = 5;

const ITEM_BODY_MAX_CHARS = 300;

export interface QuietDigestItem {
  title: string;
  body: string | null;
  createdAt: Date;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function utcOffsetLabel(tzOffsetMinutes: number): string {
  const east = -tzOffsetMinutes;
  if (east === 0) return 'UTC';
  const sign = east > 0 ? '+' : '-';
  const abs = Math.abs(east);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  return `UTC${sign}${h}${m ? `:${pad2(m)}` : ''}`;
}

export function digestTimeLabel(atMs: number, tzOffsetMinutes: number): string {
  const d = new Date(atMs - tzOffsetMinutes * 60_000);
  return `${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} ${pad2(
    d.getUTCHours(),
  )}:${pad2(d.getUTCMinutes())}`;
}

export function renderQuietDigest(
  items: readonly QuietDigestItem[],
  lang: NotifyLang,
  preferences: NotificationPreferences | null | undefined,
): { title: string; body: string } {
  const offsetAt = (ms: number) => quietHoursOffsetOf(preferences, ms) ?? 0;
  const first = items[0]?.createdAt.getTime() ?? Date.now();
  const listed = items.slice(0, QUIET_DIGEST_MAX_ITEMS);
  const window = `${pad2(QUIET_HOURS.startHour)}:00–${pad2(QUIET_HOURS.endHour)}:00`;
  const blocks = [
    nt(lang, 'quiet-digest-intro', {
      window,
      tz: utcOffsetLabel(offsetAt(first)),
    }),
    ...listed.map((item) => {
      const at = item.createdAt.getTime();
      const head = `[${digestTimeLabel(at, offsetAt(at))}] ${item.title}`;
      const body = item.body?.trim();
      if (!body) return head;
      const clipped =
        body.length > ITEM_BODY_MAX_CHARS
          ? `${body.slice(0, ITEM_BODY_MAX_CHARS - 1)}…`
          : body;
      return `${head}\n${clipped}`;
    }),
  ];
  const rest = items.length - listed.length;
  if (rest > 0) blocks.push(nt(lang, 'quiet-digest-more', { count: rest }));
  return {
    title: nt(lang, 'quiet-digest-title', { count: items.length }),
    body: blocks.join('\n\n'),
  };
}

export function renderQuietDigestPush(
  items: readonly QuietDigestItem[],
  lang: NotifyLang,
  preferences: NotificationPreferences | null | undefined,
): { title: string; body: string } {
  const offsetAt = (ms: number) => quietHoursOffsetOf(preferences, ms) ?? 0;
  const first = items[0]?.createdAt.getTime() ?? Date.now();
  const listed = items.slice(0, QUIET_DIGEST_PUSH_MAX_ITEMS);
  const lines = [
    nt(lang, 'quiet-digest-push-intro', {
      tz: utcOffsetLabel(offsetAt(first)),
    }),
    ...listed.map((item) => {
      const at = item.createdAt.getTime();
      return `[${digestTimeLabel(at, offsetAt(at))}] ${item.title}`;
    }),
  ];
  const rest = items.length - listed.length;
  if (rest > 0) lines.push(nt(lang, 'quiet-digest-more', { count: rest }));
  return {
    title: nt(lang, 'quiet-digest-title', { count: items.length }),
    body: lines.join('\n'),
  };
}

export function stillQuiet(
  preferences: NotificationPreferences | null | undefined,
  nowMs: number,
): boolean {
  if (preferences?.quietHours === false) return false;
  const offset = quietHoursOffsetOf(preferences, nowMs);
  return offset !== undefined && isQuietHourAt(nowMs, offset);
}

async function claimedItems(
  db: Db,
  notificationIds: readonly string[],
  ownerId: string,
  preferences: NotificationPreferences | null,
): Promise<QuietDigestItem[]> {
  if (notificationIds.length === 0) return [];
  const rows = await db
    .select({
      category: notifications.category,
      title: notifications.title,
      body: notifications.body,
      createdAt: notifications.createdAt,
    })
    .from(notifications)
    .where(
      and(
        inArray(notifications.id, [...notificationIds]),
        eq(notifications.userId, ownerId),
      ),
    )
    .orderBy(asc(notifications.createdAt));
  return rows.filter(
    (row) =>
      isPushableCategory(row.category as NotificationCategory) &&
      preferences?.categories?.[row.category as NotificationCategory] !== false,
  );
}

export interface QuietDigestDeps {
  sendTelegram?: typeof sendTelegramNotification;
  sendPush?: typeof sendPush;
}

export async function flushQuietDigests(
  db: Db,
  nowMs: number,
  deps: QuietDigestDeps = {},
): Promise<number> {
  const [chats, devices] = await Promise.all([
    telegramConfigured()
      ? flushTelegram(db, nowMs, deps.sendTelegram ?? sendTelegramNotification)
      : 0,
    pushConfigured() ? flushPush(db, nowMs, deps.sendPush ?? sendPush) : 0,
  ]);
  return chats + devices;
}

async function flushTelegram(
  db: Db,
  nowMs: number,
  send: typeof sendTelegramNotification,
): Promise<number> {
  const pending = await db
    .selectDistinct({
      id: telegramBindings.id,
      userId: telegramBindings.userId,
      chatId: telegramBindings.chatId,
      enabled: telegramBindings.enabled,
      preferences: telegramBindings.preferences,
    })
    .from(telegramQuietDeferrals)
    .innerJoin(
      telegramBindings,
      eq(telegramQuietDeferrals.bindingId, telegramBindings.id),
    );

  let sent = 0;
  for (const binding of pending) {
    const preferences = binding.preferences as NotificationPreferences | null;
    if (binding.enabled && stillQuiet(preferences, nowMs)) continue;

    const claimed = await db
      .delete(telegramQuietDeferrals)
      .where(eq(telegramQuietDeferrals.bindingId, binding.id))
      .returning({ notificationId: telegramQuietDeferrals.notificationId });
    if (!binding.enabled) continue;
    const items = await claimedItems(
      db,
      claimed.map((c) => c.notificationId),
      binding.userId,
      preferences,
    );
    if (items.length === 0) continue;

    const lang = await resolveUserLang(db, binding.userId);
    const text = renderQuietDigest(items, lang, preferences);
    const outcome = await send(binding.chatId, {
      title: text.title,
      body: text.body,
      lang,
      url: '/notifications',
    });
    if (outcome.ok) {
      sent += 1;
      continue;
    }
    console.warn(
      `[notify] quiet-hours digest failed channel=telegram user=${binding.userId} binding=${binding.id} items=${items.length} reason=${outcome.reason}`,
    );
    if (outcome.dead) {
      await db
        .update(telegramBindings)
        .set({ enabled: false, lastErrorAt: new Date() })
        .where(eq(telegramBindings.id, binding.id))
        .catch(() => undefined);
    }
  }
  return sent;
}

async function flushPush(
  db: Db,
  nowMs: number,
  send: typeof sendPush,
): Promise<number> {
  const pending = await db
    .selectDistinct({
      id: pushSubscriptions.id,
      userId: pushSubscriptions.userId,
      endpoint: pushSubscriptions.endpoint,
      p256dh: pushSubscriptions.p256dh,
      auth: pushSubscriptions.auth,
      preferences: pushSubscriptions.preferences,
    })
    .from(pushQuietDeferrals)
    .innerJoin(
      pushSubscriptions,
      eq(pushQuietDeferrals.subscriptionId, pushSubscriptions.id),
    );

  let sent = 0;
  for (const device of pending) {
    const preferences = device.preferences as NotificationPreferences | null;
    if (stillQuiet(preferences, nowMs)) continue;

    const claimed = await db
      .delete(pushQuietDeferrals)
      .where(eq(pushQuietDeferrals.subscriptionId, device.id))
      .returning({ notificationId: pushQuietDeferrals.notificationId });
    const items = await claimedItems(
      db,
      claimed.map((c) => c.notificationId),
      device.userId,
      preferences,
    );
    if (items.length === 0) continue;

    const lang = await resolveUserLang(db, device.userId);
    const text = renderQuietDigestPush(items, lang, preferences);
    const outcome = await send(
      { endpoint: device.endpoint, p256dh: device.p256dh, auth: device.auth },
      {
        title: text.title,
        body: text.body,
        url: '/notifications',
        tag: `quiet-digest:${nowMs}`,
        timestamp: nowMs,
      },
    );
    if (outcome.ok) {
      sent += 1;
      continue;
    }
    console.warn(
      `[notify] quiet-hours digest failed channel=push user=${device.userId} status=${outcome.status ?? '-'} timeout=${outcome.timedOut ? 1 : 0} items=${items.length} reason=${outcome.reason}`,
    );
    if (outcome.dead) {
      await db
        .delete(pushSubscriptions)
        .where(eq(pushSubscriptions.id, device.id))
        .catch(() => undefined);
    }
  }
  return sent;
}
