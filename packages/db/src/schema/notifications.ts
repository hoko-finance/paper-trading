import { sql } from 'drizzle-orm';
import {
  boolean,
  index,
  integer,
  jsonb,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { hoko, notificationCategoryEnum } from './hoko';
import { users } from './users';

export const notifications = hoko.table(
  'notifications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    category: notificationCategoryEnum('category').notNull(),
    title: text('title').notNull(),
    body: text('body'),
    url: text('url'),
    dedupeKey: text('dedupe_key').notNull(),
    threadKey: text('thread_key'),
    readAt: timestamp('read_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('notifications_user_dedupe_uq').on(t.userId, t.dedupeKey),
    index('notifications_user_created_idx').on(
      t.userId,
      t.createdAt.desc(),
      t.id.desc(),
    ),
    index('notifications_user_unread_idx')
      .on(t.userId)
      .where(sql`${t.readAt} is null`),
    index('notifications_user_thread_idx')
      .on(t.userId, t.threadKey)
      .where(sql`${t.threadKey} is not null`),
  ],
);

export const telegramThreadAnchors = hoko.table(
  'telegram_thread_anchors',
  {
    chatId: text('chat_id').notNull(),
    threadKey: text('thread_key').notNull(),
    messageId: text('message_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.chatId, t.threadKey] }),
    index('telegram_thread_anchors_created_idx').on(t.createdAt),
  ],
);

export const pushSubscriptions = hoko.table(
  'push_subscriptions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    endpoint: text('endpoint').notNull(),
    p256dh: text('p256dh').notNull(),
    auth: text('auth').notNull(),
    preferences: jsonb('preferences').notNull().default({}),
    userAgent: text('user_agent'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    failureCount: integer('failure_count').notNull().default(0),
    lastErrorAt: timestamp('last_error_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('push_subscriptions_endpoint_uq').on(t.endpoint),
    index('push_subscriptions_user_idx').on(t.userId),
  ],
);

export const telegramBindings = hoko.table(
  'telegram_bindings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    chatId: text('chat_id').notNull(),
    chatType: text('chat_type', {
      enum: ['private', 'group', 'supergroup', 'channel'],
    })
      .notNull()
      .default('private'),
    telegramUserId: text('telegram_user_id'),
    displayName: text('display_name'),
    enabled: boolean('enabled').notNull().default(true),
    preferences: jsonb('preferences').notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    failureCount: integer('failure_count').notNull().default(0),
    lastErrorAt: timestamp('last_error_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('telegram_bindings_chat_uq').on(t.chatId),
    index('telegram_bindings_user_idx').on(t.userId),
  ],
);

export const telegramQuietDeferrals = hoko.table(
  'telegram_quiet_deferrals',
  {
    bindingId: uuid('binding_id')
      .notNull()
      .references(() => telegramBindings.id, { onDelete: 'cascade' }),
    notificationId: uuid('notification_id')
      .notNull()
      .references(() => notifications.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.bindingId, t.notificationId] })],
);

export const pushQuietDeferrals = hoko.table(
  'push_quiet_deferrals',
  {
    subscriptionId: uuid('subscription_id')
      .notNull()
      .references(() => pushSubscriptions.id, { onDelete: 'cascade' }),
    notificationId: uuid('notification_id')
      .notNull()
      .references(() => notifications.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.subscriptionId, t.notificationId] })],
);
