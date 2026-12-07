import { schema } from '@hoko/db';
import type {
  ListNotificationsResponse,
  NotificationCategory,
  NotificationGroup,
  NotificationItem,
  NotificationPreferences,
  PushSubscriptionInput,
} from '@hoko/schemas';
import {
  NOTIFICATION_GROUPS,
  NOTIFICATION_PAGE_SIZE,
  notificationPreferences,
} from '@hoko/schemas';
import {
  and,
  count,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
} from 'drizzle-orm';
import { db } from './db';
import { decodeCursor, encodeCursor } from './keyset';

const { notifications, pushSubscriptions, telegramBindings } = schema;

export async function listNotifications(
  userId: string,
  opts: {
    cursor?: string;
    limit?: number;
    category?: NotificationCategory;
    group?: NotificationGroup;
    unread?: boolean;
  },
): Promise<ListNotificationsResponse> {
  const cursor = decodeCursor(opts.cursor);
  const pageSize =
    opts.limit && Number.isFinite(opts.limit)
      ? Math.min(Math.max(Math.trunc(opts.limit), 1), 200)
      : NOTIFICATION_PAGE_SIZE;
  const groupCategories =
    !opts.category && opts.group ? NOTIFICATION_GROUPS[opts.group] : null;
  const filters = [
    eq(notifications.userId, userId),
    ...(opts.category ? [eq(notifications.category, opts.category)] : []),
    ...(groupCategories
      ? [inArray(notifications.category, [...groupCategories])]
      : []),
    ...(opts.unread ? [isNull(notifications.readAt)] : []),
    ...(cursor?.ts
      ? [
          or(
            lt(notifications.createdAt, cursor.ts),
            and(
              eq(notifications.createdAt, cursor.ts),
              lt(notifications.id, cursor.id),
            ),
          ) as ReturnType<typeof or>,
        ]
      : []),
  ];

  const rows = await db.query.notifications.findMany({
    where: and(...filters),
    orderBy: [desc(notifications.createdAt), desc(notifications.id)],
    limit: pageSize + 1,
  });
  const page = rows.slice(0, pageSize);
  const last = page.at(-1);

  return {
    items: page.map(toItem),
    unreadCount: await unreadCount(userId),
    nextCursor:
      rows.length > pageSize && last
        ? encodeCursor(last.createdAt, last.id)
        : null,
  };
}

function toItem(row: typeof notifications.$inferSelect): NotificationItem {
  return {
    id: row.id,
    category: row.category,
    title: row.title,
    body: row.body,
    url: row.url,
    readAt: row.readAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function unreadCount(userId: string): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(notifications)
    .where(and(eq(notifications.userId, userId), isNull(notifications.readAt)));
  return row?.n ?? 0;
}

export async function markNotificationsRead(
  userId: string,
  ids: string[] | undefined,
): Promise<{ updated: number; unreadCount: number }> {
  if (ids && ids.length === 0) {
    return { updated: 0, unreadCount: await unreadCount(userId) };
  }
  const updated = await db
    .update(notifications)
    .set({ readAt: new Date() })
    .where(
      and(
        eq(notifications.userId, userId),
        isNull(notifications.readAt),
        ...(ids ? [inArray(notifications.id, ids)] : []),
      ),
    )
    .returning({ id: notifications.id });
  return { updated: updated.length, unreadCount: await unreadCount(userId) };
}

export async function upsertPushSubscription(
  userId: string,
  subscription: PushSubscriptionInput,
  preferences: NotificationPreferences | undefined,
): Promise<void> {
  const now = new Date();
  await db
    .insert(pushSubscriptions)
    .values({
      userId,
      endpoint: subscription.endpoint,
      p256dh: subscription.keys.p256dh,
      auth: subscription.keys.auth,
      preferences: preferences ?? {},
      lastSeenAt: now,
    })
    .onConflictDoUpdate({
      target: pushSubscriptions.endpoint,
      set: {
        userId,
        p256dh: subscription.keys.p256dh,
        auth: subscription.keys.auth,
        ...(preferences ? { preferences } : {}),
        userAgent: null,
        lastSeenAt: now,
        failureCount: 0,
        lastErrorAt: null,
      },
    });
  await trimPushSubscriptions(userId);
}

export async function clearPushSubscriptionUserAgents(): Promise<number> {
  const cleared = await db
    .update(pushSubscriptions)
    .set({ userAgent: null })
    .where(isNotNull(pushSubscriptions.userAgent))
    .returning({ id: pushSubscriptions.id });
  return cleared.length;
}

const MAX_PUSH_SUBSCRIPTIONS_PER_USER = 20;

async function trimPushSubscriptions(userId: string): Promise<void> {
  const stale = await db
    .select({ id: pushSubscriptions.id })
    .from(pushSubscriptions)
    .where(eq(pushSubscriptions.userId, userId))
    .orderBy(desc(pushSubscriptions.lastSeenAt))
    .offset(MAX_PUSH_SUBSCRIPTIONS_PER_USER);
  if (stale.length === 0) return;
  await db.delete(pushSubscriptions).where(
    inArray(
      pushSubscriptions.id,
      stale.map((r) => r.id),
    ),
  );
}

export async function claimPushSubscription(
  previousEndpoint: string,
  subscription: PushSubscriptionInput,
): Promise<boolean> {
  const previous = await db.query.pushSubscriptions.findFirst({
    where: eq(pushSubscriptions.endpoint, previousEndpoint),
  });
  if (!previous) return false;
  if (!samePushService(previous.endpoint, subscription.endpoint)) return false;
  if (previous.endpoint !== subscription.endpoint) {
    await db
      .delete(pushSubscriptions)
      .where(eq(pushSubscriptions.endpoint, subscription.endpoint));
  }
  await db
    .update(pushSubscriptions)
    .set({
      endpoint: subscription.endpoint,
      p256dh: subscription.keys.p256dh,
      auth: subscription.keys.auth,
      lastSeenAt: new Date(),
      failureCount: 0,
      lastErrorAt: null,
    })
    .where(eq(pushSubscriptions.id, previous.id));
  return true;
}

function samePushService(a: string, b: string): boolean {
  try {
    return new URL(a).host === new URL(b).host;
  } catch {
    return false;
  }
}

export async function deletePushSubscription(
  userId: string,
  endpoint: string,
): Promise<void> {
  await db
    .delete(pushSubscriptions)
    .where(
      and(
        eq(pushSubscriptions.userId, userId),
        eq(pushSubscriptions.endpoint, endpoint),
      ),
    );
}

export async function syncNotificationPreferences(
  userId: string,
  preferences: NotificationPreferences,
): Promise<void> {
  await Promise.all([
    db
      .update(pushSubscriptions)
      .set({ preferences })
      .where(eq(pushSubscriptions.userId, userId)),
    db
      .update(telegramBindings)
      .set({ preferences })
      .where(eq(telegramBindings.userId, userId)),
  ]);
}

export async function latestPreferences(
  userId: string,
): Promise<NotificationPreferences | null> {
  const pushRows = await db
    .select({ preferences: pushSubscriptions.preferences })
    .from(pushSubscriptions)
    .where(eq(pushSubscriptions.userId, userId))
    .orderBy(desc(pushSubscriptions.lastSeenAt))
    .limit(5);
  const tgRows = await db
    .select({ preferences: telegramBindings.preferences })
    .from(telegramBindings)
    .where(eq(telegramBindings.userId, userId))
    .limit(5);
  for (const row of [...pushRows, ...tgRows]) {
    const parsed = notificationPreferences.safeParse(row.preferences);
    if (parsed.success && hasUserChoice(row.preferences)) return parsed.data;
  }
  return null;
}

function hasUserChoice(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object') return false;
  const categories = (raw as { categories?: unknown }).categories;
  return (
    'quietHours' in raw ||
    (!!categories &&
      typeof categories === 'object' &&
      Object.keys(categories).length > 0)
  );
}
