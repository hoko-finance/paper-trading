/// <reference lib="webworker" />

import { clientsClaim } from 'workbox-core';
import {
  cleanupOutdatedCaches,
  createHandlerBoundToURL,
  precacheAndRoute,
} from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';
import {
  type NotificationPayload,
  parseNotificationPayload,
  safeNotificationUrl,
} from './lib/notification-payload';

declare const self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST: Array<{ url: string; revision: string | null }>;
};

precacheAndRoute(self.__WB_MANIFEST);
cleanupOutdatedCaches();

registerRoute(
  new NavigationRoute(createHandlerBoundToURL('index.html'), {
    denylist: [/^\/api(\/|$)/],
  }),
);

self.addEventListener('message', (event: ExtendableMessageEvent) => {
  const data = event.data as { type?: string } | undefined;
  if (data?.type === 'SKIP_WAITING') void self.skipWaiting();
});

clientsClaim();

const LANG_CACHE = 'hoko-meta';
const LANG_CACHE_KEY = '/__hoko_lang';

async function readLang(): Promise<'zh' | 'en'> {
  try {
    const hit = await (await caches.open(LANG_CACHE)).match(LANG_CACHE_KEY);
    return (await hit?.text()) === 'en' ? 'en' : 'zh';
  } catch {
    return 'zh';
  }
}

const FALLBACK_BODY = {
  zh: '有一条新通知，点击查看',
  en: 'You have a new notification — tap to view',
} as const;

function fallback(lang: 'zh' | 'en'): NotificationPayload {
  return {
    title: 'Hoko Terminal',
    body: FALLBACK_BODY[lang],
    url: '/notifications',
  };
}

function readPushData(
  event: PushEvent,
): { payload: NotificationPayload } | { text: string } {
  if (!event.data) return { text: '' };
  try {
    const parsed = parseNotificationPayload(event.data.json());
    if (parsed) return { payload: parsed };
  } catch {}
  try {
    return { text: event.data.text().trim() };
  } catch {
    return { text: '' };
  }
}

self.addEventListener('push', (event: PushEvent) => {
  const raw = readPushData(event);
  event.waitUntil(showPush(raw));
});

async function showPush(
  raw: { payload: NotificationPayload } | { text: string },
): Promise<void> {
  const payload =
    'payload' in raw
      ? raw.payload
      : await readLang().then((lang) => {
          const fb = fallback(lang);
          return raw.text ? { ...fb, body: raw.text } : fb;
        });
  const options: NotificationOptions & {
    timestamp?: number;
    renotify?: boolean;
  } = {
    body: payload.body ?? '',
    tag: payload.tag ?? payload.category ?? 'hoko',
    renotify: true,
    icon: '/pwa-192.png',
    badge: '/pwa-192.png',
    timestamp: payload.timestamp ?? Date.now(),
    data: { url: payload.url ?? '/notifications' },
  };
  await self.registration.showNotification(payload.title, options);
}

self.addEventListener('notificationclick', (event: NotificationEvent) => {
  event.notification.close();
  const target = safeNotificationUrl(
    (event.notification.data as { url?: unknown } | null)?.url,
    self.location.origin,
  );
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      });
      for (const client of windows) {
        if (new URL(client.url).origin !== self.location.origin) continue;
        await client.focus();
        if (!('navigate' in client)) return;
        const navigated = await client.navigate(target).catch(() => null);
        if (!navigated) await self.clients.openWindow(target);
        return;
      }
      await self.clients.openWindow(target);
    })(),
  );
});

const VAPID_PUBLIC_KEY = import.meta.env.VITE_VAPID_PUBLIC_KEY as
  | string
  | undefined;

function urlBase64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const padded = base64.padEnd(
    base64.length + ((4 - (base64.length % 4)) % 4),
    '=',
  );
  const raw = atob(padded.replace(/-/g, '+').replace(/_/g, '/'));
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

self.addEventListener('pushsubscriptionchange', (event) => {
  if (!VAPID_PUBLIC_KEY) return;
  const e = event as ExtendableEvent & {
    oldSubscription?: PushSubscription | null;
  };
  e.waitUntil(
    (async () => {
      const next = await self.registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY),
      });
      await fetch('/api/notifications/subscriptions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          subscription: next.toJSON(),
          previousEndpoint: e.oldSubscription?.endpoint,
        }),
      }).catch(() => {});
    })(),
  );
});
