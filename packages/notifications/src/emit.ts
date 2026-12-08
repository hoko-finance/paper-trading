import { type Db, schema } from '@hoko/db';
import {
  isPushableCategory,
  type NotificationCategory,
  type NotificationPayload,
  type NotificationPreferences,
  sanitizeNotificationPath,
  shouldDeliver,
} from '@hoko/schemas/notification-payload';
import { and, eq, gte, like, sql } from 'drizzle-orm';
import { type NotifyLang, resolveUserLang } from './i18n';
import { pushConfigured, sendPush } from './push';
import { sendTelegramNotification, telegramConfigured } from './telegram';

const {
  notifications,
  pushQuietDeferrals,
  pushSubscriptions,
  telegramBindings,
  telegramQuietDeferrals,
  telegramThreadAnchors,
} = schema;

export interface NotificationText {
  title: string;
  body?: string | undefined;
}

export interface NotificationEvent {
  userId: string;
  category: NotificationCategory;
  render: (lang: NotifyLang) => NotificationText;
  url?: string | undefined;
  dedupeKey: string;
  tag?: string | undefined;
  cooldown?: { keyPrefix: string; windowMs: number } | undefined;
  threadKey?: string | undefined;
  urgent?: boolean | undefined;
  channels?: DeliveryChannels | undefined;
}

export interface DeliveryChannels {
  push?: boolean | undefined;
  telegram?: boolean | undefined;
}

const PUSH_FAILURE_LIMIT = 5;

export async function emitNotification(
  db: Db,
  event: NotificationEvent,
): Promise<boolean> {
  if (event.cooldown && (await inCooldown(db, event.userId, event.cooldown))) {
    return false;
  }
  const url = sanitizeNotificationPath(event.url) ?? null;
  const lang = await resolveUserLang(db, event.userId);
  const text = event.render(lang);
  const inserted = await db
    .insert(notifications)
    .values({
      userId: event.userId,
      category: event.category,
      title: text.title,
      body: text.body ?? null,
      url,
      dedupeKey: event.dedupeKey,
      threadKey: event.threadKey ?? null,
    })
    .onConflictDoNothing({
      target: [notifications.userId, notifications.dedupeKey],
    })
    .returning({ id: notifications.id });

  if (inserted.length === 0) return false;

  await deliverToUser(
    db,
    event.userId,
    {
      title: text.title,
      ...(text.body ? { body: text.body } : {}),
      category: event.category,
      ...(url ? { url } : {}),
      tag: pushTagOf(event),
      timestamp: Date.now(),
    },
    {
      lang,
      ...(event.threadKey ? { threadKey: event.threadKey } : {}),
      ...(event.urgent ? { bypassQuietHours: true } : {}),
      ...(event.channels ? { channels: event.channels } : {}),
      notificationId: inserted[0]?.id,
    },
  );
  return true;
}

export function pushTagOf(event: {
  tag?: string | undefined;
  dedupeKey: string;
  threadKey?: string | undefined;
}): string {
  return event.tag ?? event.dedupeKey;
}

export function escapeLikePrefix(prefix: string): string {
  return prefix.replace(/[\\%_]/g, (c) => `\\${c}`);
}

async function inCooldown(
  db: Db,
  userId: string,
  cooldown: { keyPrefix: string; windowMs: number },
): Promise<boolean> {
  const since = new Date(Date.now() - cooldown.windowMs);
  const hit = await db.query.notifications.findFirst({
    columns: { id: true },
    where: and(
      eq(notifications.userId, userId),
      gte(notifications.createdAt, since),
      like(notifications.dedupeKey, `${escapeLikePrefix(cooldown.keyPrefix)}%`),
    ),
  });
  return hit !== undefined;
}

export async function deliverToUser(
  db: Db,
  userId: string,
  payload: NotificationPayload,
  options: {
    ignorePreferences?: boolean;
    threadKey?: string;
    lang?: NotifyLang;
    bypassQuietHours?: boolean;
    notificationId?: string | undefined;
    channels?: DeliveryChannels;
  } = {},
): Promise<void> {
  const category = payload.category;
  if (category && !isPushableCategory(category) && !options.ignorePreferences) {
    return;
  }
  const now = Date.now();
  const allow = (preferences: unknown): boolean =>
    options.ignorePreferences ||
    !category ||
    shouldDeliver(
      category,
      preferences as NotificationPreferences | null,
      now,
      {
        bypassQuietHours: options.bypassQuietHours === true,
      },
    );

  const heldByQuietHours = (preferences: unknown): boolean =>
    !options.ignorePreferences &&
    category !== undefined &&
    options.notificationId !== undefined &&
    !allow(preferences) &&
    shouldDeliver(
      category,
      preferences as NotificationPreferences | null,
      now,
      { bypassQuietHours: true },
    );

  const lang = options.lang ?? (await resolveUserLang(db, userId));
  const quiet = {
    held: heldByQuietHours,
    notificationId: options.notificationId,
  };
  await Promise.all([
    options.channels?.push === false
      ? undefined
      : fanoutPush(db, userId, payload, allow, quiet),
    options.channels?.telegram === false
      ? undefined
      : fanoutTelegram(
          db,
          userId,
          payload,
          allow,
          lang,
          options.threadKey,
          quiet,
        ),
  ]);
}

interface QuietHold {
  held: (preferences: unknown) => boolean;
  notificationId: string | undefined;
}

function logHoldFailure(
  channel: 'push' | 'telegram',
  userId: string,
  notificationId: string,
): (error: unknown) => void {
  return (error) =>
    console.warn(
      `[notify] quiet-hours hold failed channel=${channel} user=${userId} notification=${notificationId}: ${
        error instanceof Error ? error.message : error
      }`,
    );
}

async function fanoutPush(
  db: Db,
  userId: string,
  payload: NotificationPayload,
  allow: (preferences: unknown) => boolean,
  quiet: QuietHold,
): Promise<void> {
  const rows = await db.query.pushSubscriptions.findMany({
    where: eq(pushSubscriptions.userId, userId),
  });
  const notificationId = quiet.notificationId;
  if (notificationId && pushConfigured()) {
    const held = rows.filter((row) => quiet.held(row.preferences));
    if (held.length > 0) {
      await db
        .insert(pushQuietDeferrals)
        .values(held.map((row) => ({ subscriptionId: row.id, notificationId })))
        .onConflictDoNothing()
        .catch(logHoldFailure('push', userId, notificationId));
    }
  }
  await Promise.all(
    rows
      .filter((row) => allow(row.preferences))
      .map(async (row) => {
        const outcome = await sendPush(
          { endpoint: row.endpoint, p256dh: row.p256dh, auth: row.auth },
          payload,
        );
        if (outcome.ok) {
          if (row.failureCount > 0) {
            await db
              .update(pushSubscriptions)
              .set({
                failureCount: 0,
                lastErrorAt: null,
                lastSeenAt: new Date(),
              })
              .where(eq(pushSubscriptions.id, row.id))
              .catch(() => undefined);
          }
          return;
        }
        if (outcome.reason === 'vapid_not_configured') return;
        console.warn(
          `[notify] push delivery failed user=${userId} status=${outcome.status ?? '-'} timeout=${outcome.timedOut ? 1 : 0} reason=${outcome.reason}`,
        );
        if (outcome.timedOut) {
          await db
            .update(pushSubscriptions)
            .set({ lastErrorAt: new Date() })
            .where(eq(pushSubscriptions.id, row.id))
            .catch(() => undefined);
          return;
        }
        const next = row.failureCount + 1;
        if (outcome.dead || next >= PUSH_FAILURE_LIMIT) {
          console.warn(
            `[notify] dropping push endpoint user=${userId} status=${outcome.status} reason=${outcome.reason}`,
          );
          await db
            .delete(pushSubscriptions)
            .where(eq(pushSubscriptions.id, row.id))
            .catch(() => undefined);
          return;
        }
        await db
          .update(pushSubscriptions)
          .set({ failureCount: next, lastErrorAt: new Date() })
          .where(eq(pushSubscriptions.id, row.id))
          .catch(() => undefined);
      }),
  );
}

async function anchorFor(
  db: Db,
  chatId: string,
  threadKey: string,
): Promise<string | undefined> {
  const row = await db.query.telegramThreadAnchors
    .findFirst({
      columns: { messageId: true },
      where: and(
        eq(telegramThreadAnchors.chatId, chatId),
        eq(telegramThreadAnchors.threadKey, threadKey),
      ),
    })
    .catch(() => undefined);
  return row?.messageId;
}

async function recordAnchor(
  db: Db,
  chatId: string,
  threadKey: string,
  messageId: string,
): Promise<void> {
  await db
    .insert(telegramThreadAnchors)
    .values({ chatId, threadKey, messageId })
    .onConflictDoNothing({
      target: [telegramThreadAnchors.chatId, telegramThreadAnchors.threadKey],
    })
    .catch(() => undefined);
}

async function fanoutTelegram(
  db: Db,
  userId: string,
  payload: NotificationPayload,
  allow: (preferences: unknown) => boolean,
  lang: NotifyLang,
  threadKey: string | undefined,
  quiet: QuietHold,
): Promise<void> {
  const rows = await db.query.telegramBindings.findMany({
    where: and(
      eq(telegramBindings.userId, userId),
      eq(telegramBindings.enabled, true),
    ),
  });
  const notificationId = quiet.notificationId;
  if (notificationId && telegramConfigured()) {
    const held = rows.filter((row) => quiet.held(row.preferences));
    if (held.length > 0) {
      await db
        .insert(telegramQuietDeferrals)
        .values(held.map((row) => ({ bindingId: row.id, notificationId })))
        .onConflictDoNothing()
        .catch(logHoldFailure('telegram', userId, notificationId));
    }
  }
  await Promise.all(
    rows
      .filter((row) => allow(row.preferences))
      .map(async (row) => {
        const replyTo = threadKey
          ? await anchorFor(db, row.chatId, threadKey)
          : undefined;
        const outcome = await sendTelegramNotification(
          row.chatId,
          {
            title: payload.title,
            body: payload.body,
            url: payload.url,
            lang,
            ...(threadKey ? { threadKey } : {}),
          },
          { ...(replyTo ? { replyToMessageId: replyTo } : {}) },
        );
        if (outcome.ok) {
          if (threadKey) {
            await recordAnchor(db, row.chatId, threadKey, outcome.messageId);
          }
          if (row.failureCount > 0) {
            await db
              .update(telegramBindings)
              .set({ failureCount: 0, lastErrorAt: null })
              .where(eq(telegramBindings.id, row.id))
              .catch(() => undefined);
          }
          return;
        }
        if (outcome.reason === 'telegram_not_configured') return;
        if (outcome.dead) {
          console.warn(
            `[notify] disabling telegram binding user=${userId} reason=${outcome.reason}`,
          );
          await db
            .update(telegramBindings)
            .set({ enabled: false, lastErrorAt: new Date() })
            .where(eq(telegramBindings.id, row.id))
            .catch(() => undefined);
          return;
        }
        console.warn(
          `[notify] telegram delivery failed user=${userId} binding=${row.id} category=${payload.category ?? '-'} reason=${outcome.reason}`,
        );
        await db
          .update(telegramBindings)
          .set({
            failureCount: sql`${telegramBindings.failureCount} + 1`,
            lastErrorAt: new Date(),
          })
          .where(eq(telegramBindings.id, row.id))
          .catch(() => undefined);
      }),
  );
}
