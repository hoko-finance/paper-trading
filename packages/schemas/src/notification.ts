import { z } from 'zod';
import {
  hasUrlControlChar,
  isKnownPushEndpoint,
  NOTIFICATION_CATEGORIES,
  type NotificationCategory,
} from './notification-payload';

export * from './notification-payload';

export const notificationCategory = z.enum(
  NOTIFICATION_CATEGORIES as readonly [
    NotificationCategory,
    ...NotificationCategory[],
  ],
);

export const inAppPath = z
  .string()
  .max(512)
  .refine(
    (v) =>
      v.startsWith('/') &&
      !v.startsWith('//') &&
      !v.includes('\\') &&
      !hasUrlControlChar(v),
    '必须是同源站内相对路径',
  );

function isKnownTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

export const notificationPreferences = z.object({
  categories: z.partialRecord(notificationCategory, z.boolean()).default({}),
  quietHours: z.boolean().default(true),
  tzOffsetMinutes: z.number().int().min(-840).max(840).optional(),
  timeZone: z
    .string()
    .max(64)
    .refine(isKnownTimeZone, 'unknown time zone')
    .optional()
    .catch(undefined),
});
export type NotificationPreferences = z.infer<typeof notificationPreferences>;

export const pushSubscriptionInput = z.object({
  endpoint: z
    .url()
    .max(2048)
    .refine(isKnownPushEndpoint, '不是已知推送服务的端点'),
  keys: z.object({
    p256dh: z.string().min(1).max(256),
    auth: z.string().min(1).max(256),
  }),
});
export type PushSubscriptionInput = z.infer<typeof pushSubscriptionInput>;

export const upsertPushSubscriptionRequest = z.object({
  subscription: pushSubscriptionInput,
  preferences: notificationPreferences.optional(),
  previousEndpoint: z.url().max(2048).optional(),
});
export type UpsertPushSubscriptionRequest = z.infer<
  typeof upsertPushSubscriptionRequest
>;

export const deletePushSubscriptionRequest = z.object({
  endpoint: z.url().max(2048),
});

export const pushSubscriptionResult = z.object({
  ok: z.literal(true),
  claimed: z.boolean(),
});

export const notificationItem = z.object({
  id: z.uuid(),
  category: notificationCategory,
  title: z.string(),
  body: z.string().nullable(),
  url: z.string().nullable(),
  readAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
});
export type NotificationItem = z.infer<typeof notificationItem>;

export const NOTIFICATION_PAGE_SIZE = 30;

export const NOTIFICATION_GROUPS = {
  trade: ['fill', 'tpsl', 'expiry', 'liq', 'price'],
  copy: ['copy'],
  system: ['market', 'commission', 'account'],
} as const satisfies Record<string, readonly NotificationCategory[]>;

export const notificationGroup = z.enum(
  Object.keys(NOTIFICATION_GROUPS) as ['trade', 'copy', 'system'],
);
export type NotificationGroup = z.infer<typeof notificationGroup>;

export const listNotificationsQuery = z.object({
  cursor: z.string().max(128).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  category: notificationCategory.optional(),
  group: notificationGroup.optional(),
  unread: z.enum(['1']).optional(),
});

export const listNotificationsResponse = z.object({
  items: z.array(notificationItem),
  nextCursor: z.string().nullable(),
  unreadCount: z.number().int().nonnegative(),
});
export type ListNotificationsResponse = z.infer<
  typeof listNotificationsResponse
>;

export const markNotificationsReadRequest = z.object({
  ids: z.array(z.uuid()).max(200).optional(),
});

export const markNotificationsReadResponse = z.object({
  updated: z.number().int().nonnegative(),
  unreadCount: z.number().int().nonnegative(),
});

export const telegramLinkCode = z.object({
  code: z.string(),
  deepLink: z.string().nullable(),
  botUserName: z.string().nullable(),
  expiresAt: z.iso.datetime(),
});
export type TelegramLinkCode = z.infer<typeof telegramLinkCode>;

export const telegramBinding = z.object({
  id: z.uuid(),
  displayName: z.string().nullable(),
  chatType: z.enum(['private', 'group', 'supergroup', 'channel']),
  enabled: z.boolean(),
  createdAt: z.iso.datetime(),
  lastErrorAt: z.iso.datetime().nullable(),
});
export type TelegramBinding = z.infer<typeof telegramBinding>;

export const telegramStatus = z.object({
  configured: z.boolean(),
  botUserName: z.string().nullable(),
  bindings: z.array(telegramBinding),
});
export type TelegramStatus = z.infer<typeof telegramStatus>;

export const updateTelegramBindingRequest = z.object({
  enabled: z.boolean(),
});
