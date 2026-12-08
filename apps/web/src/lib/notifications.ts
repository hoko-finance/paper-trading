import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { t } from '@/i18n';
import { useDisplayTimeZoneChoice } from '../stores/display-prefs';
import { AUTH_ENABLED } from './auth';
import { errDetail, TIMED_OUT, withTimeout } from './deadline';
import { displayTimeZone, zoneOffsetMin } from './display-time';
import {
  isQuietHourAt,
  isSuppressedAt,
  type NotificationCategory,
  type NotificationPayload,
} from './notification-payload';
import { getAccessToken } from './privy-token';

export {
  NOTIFICATION_CATEGORIES,
  QUIET_HOURS,
} from './notification-payload';
export type { NotificationCategory, NotificationPayload };

export interface NotificationChannelSetting {
  id: NotificationCategory;
  label: string;
  needsPush: boolean;
  defaultOn: boolean;
}

export const NOTIFICATION_SETTINGS: readonly NotificationChannelSetting[] = [
  {
    id: 'fill',
    label: t('notify-fill-reports'),
    needsPush: true,
    defaultOn: true,
  },
  {
    id: 'tpsl',
    label: t('notify-tp-sl-triggered'),
    needsPush: true,
    defaultOn: true,
  },
  {
    id: 'expiry',
    label: t('notify-expiry-alerts-option-expiry-order-lifetime'),
    needsPush: true,
    defaultOn: true,
  },
  {
    id: 'liq',
    label: t('notify-liquidation-warnings-margin-buffer-over-50'),
    needsPush: true,
    defaultOn: true,
  },
  {
    id: 'account',
    label: t('notify-account-problems-api-key-invalid-ip'),
    needsPush: true,
    defaultOn: true,
  },
  {
    id: 'price',
    label: t('notify-price-alerts'),
    needsPush: true,
    defaultOn: true,
  },
];

interface NotificationPrefsState {
  categories: Record<NotificationCategory, boolean>;
  quietHours: boolean;
  setCategory: (id: NotificationCategory, on: boolean) => void;
  setQuietHours: (on: boolean) => void;
}

const DEFAULT_CATEGORIES = Object.fromEntries(
  NOTIFICATION_SETTINGS.map((s) => [s.id, s.defaultOn]),
) as Record<NotificationCategory, boolean>;

export const useNotificationPrefs = create<NotificationPrefsState>()(
  persist(
    (set) => ({
      categories: DEFAULT_CATEGORIES,
      quietHours: true,
      setCategory: (id, on) =>
        set((s) => ({ categories: { ...s.categories, [id]: on } })),
      setQuietHours: (quietHours) => set({ quietHours }),
    }),
    {
      name: 'hoko-notifications',
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<NotificationPrefsState>;
        return {
          ...current,
          ...p,
          categories: { ...DEFAULT_CATEGORIES, ...(p.categories ?? {}) },
        };
      },
    },
  ),
);

const VAPID_PUBLIC_KEY = (
  import.meta.env.VITE_VAPID_PUBLIC_KEY as string | undefined
)?.trim();

export interface NotificationSupport {
  notifications: boolean;
  push: boolean;
  pushConfigured: boolean;
  standalone: boolean;
  needsInstall: boolean;
}

function isIos(): boolean {
  return (
    /iphone|ipad|ipod/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
}

export function isStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    (navigator as { standalone?: boolean }).standalone === true
  );
}

export function notificationSupport(): NotificationSupport {
  if (typeof window === 'undefined') {
    return {
      notifications: false,
      push: false,
      pushConfigured: false,
      standalone: false,
      needsInstall: false,
    };
  }
  const hasSw = 'serviceWorker' in navigator;
  const hasNotification = 'Notification' in window;
  const standalone = isStandalone();
  return {
    notifications: hasSw && hasNotification,
    push: hasSw && 'PushManager' in window,
    pushConfigured: Boolean(VAPID_PUBLIC_KEY),
    standalone,
    needsInstall: isIos() && !standalone && !hasNotification,
  };
}

export type NotificationPermissionState =
  | NotificationPermission
  | 'unsupported';

function readPermission(): NotificationPermissionState {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  return Notification.permission;
}

export function useNotificationPermission(): {
  permission: NotificationPermissionState;
  request: () => Promise<NotificationPermissionState>;
} {
  const permission = useSyncExternalStore(
    subscribeToPermissionChanges,
    readPermission,
    () => 'unsupported' as const,
  );
  const request = useCallback(async () => {
    if (!('Notification' in window)) return 'unsupported' as const;
    const next = await Notification.requestPermission();
    emitPermissionChange();
    return next;
  }, []);
  return { permission, request };
}

const permissionListeners = new Set<() => void>();

function emitPermissionChange(): void {
  for (const l of permissionListeners) l();
}

function subscribeToPermissionChanges(onChange: () => void): () => void {
  permissionListeners.add(onChange);
  const onVisible = () => {
    if (document.visibilityState === 'visible') onChange();
  };
  document.addEventListener('visibilitychange', onVisible);
  return () => {
    permissionListeners.delete(onChange);
    document.removeEventListener('visibilitychange', onVisible);
  };
}

export type NotifyFailure =
  | 'unsupported'
  | 'denied'
  | 'category-off'
  | 'quiet-hours'
  | 'timeout'
  | 'failed';

export type NotifyOutcome =
  | { shown: true }
  | { shown: false; reason: NotifyFailure; detail?: string };

const SW_READY_TIMEOUT_MS = 8_000;
const PUSH_SUBSCRIBE_TIMEOUT_MS = 15_000;
const PUSH_UNSUBSCRIBE_TIMEOUT_MS = 15_000;
const SHOW_NOTIFICATION_TIMEOUT_MS = 5_000;

export async function notify(
  payload: NotificationPayload,
  options: { ignorePreferences?: boolean } = {},
): Promise<NotifyOutcome> {
  const support = notificationSupport();
  if (!support.notifications) return { shown: false, reason: 'unsupported' };
  if (Notification.permission !== 'granted') {
    return { shown: false, reason: 'denied' };
  }

  if (!options.ignorePreferences) {
    const prefs = useNotificationPrefs.getState();
    if (payload.category && prefs.categories[payload.category] === false) {
      return { shown: false, reason: 'category-off' };
    }
    if (
      prefs.quietHours &&
      isSuppressedAt(payload.category, Date.now(), quietOffsetNow())
    ) {
      return { shown: false, reason: 'quiet-hours' };
    }
  }

  const opts: NotificationOptions = {
    body: payload.body ?? '',
    tag: payload.tag ?? payload.category ?? 'hoko',
    icon: '/pwa-192.png',
    badge: '/pwa-192.png',
    data: { url: payload.url ?? '/notifications' },
  };

  try {
    const registration = await navigator.serviceWorker.getRegistration();
    if (registration) {
      const done = await withTimeout(
        registration.showNotification(payload.title, opts),
        SHOW_NOTIFICATION_TIMEOUT_MS,
      );
      if (done === TIMED_OUT) {
        console.error('[notify] showNotification 超时:', {
          active: registration.active?.state ?? null,
        });
        return { shown: false, reason: 'timeout' };
      }
      return { shown: true };
    }
    new Notification(payload.title, opts);
    return { shown: true };
  } catch (e) {
    console.error('[notify] 通知未能弹出:', e);
    return { shown: false, reason: 'failed', detail: errDetail(e) };
  }
}

const SUBSCRIPTIONS_PATH = '/api/notifications/subscriptions';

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

const LEDGER_FETCH_TIMEOUT_MS = 10_000;

async function authorizedFetch(
  path: string,
  init: RequestInit,
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set('content-type', 'application/json');
  if (AUTH_ENABLED) {
    const token = await withTimeout(
      getAccessToken().catch(() => null),
      LEDGER_FETCH_TIMEOUT_MS,
    );
    if (typeof token === 'string')
      headers.set('Authorization', `Bearer ${token}`);
  }
  return fetch(path, {
    ...init,
    headers,
    signal: AbortSignal.timeout(LEDGER_FETCH_TIMEOUT_MS),
  });
}

export type PushSyncState = 'synced' | 'server-missing' | 'error';

async function postSubscription(
  subscription: PushSubscription,
): Promise<PushSyncState> {
  try {
    const res = await authorizedFetch(SUBSCRIPTIONS_PATH, {
      method: 'POST',
      body: JSON.stringify({
        subscription: subscription.toJSON(),
        preferences: preferencesPayload(),
      }),
    });
    if (res.ok) return 'synced';
    return res.status === 404 || res.status === 405 || res.status === 501
      ? 'server-missing'
      : 'error';
  } catch {
    return 'error';
  }
}

function quietOffsetNow(now: number = Date.now()): number {
  return -zoneOffsetMin(now);
}

export function isQuietHourNow(now: number = Date.now()): boolean {
  return isQuietHourAt(now, quietOffsetNow(now));
}

function preferencesPayload(): {
  categories: Record<NotificationCategory, boolean>;
  quietHours: boolean;
  tzOffsetMinutes: number;
  timeZone: string;
} {
  const { categories, quietHours } = useNotificationPrefs.getState();
  return {
    categories,
    quietHours,
    timeZone: displayTimeZone(),
    tzOffsetMinutes: quietOffsetNow(),
  };
}

type ReadyRegistration =
  | { kind: 'ready'; registration: ServiceWorkerRegistration }
  | { kind: 'none' }
  | { kind: 'stalled' };

async function readyRegistration(): Promise<ReadyRegistration> {
  if (!('serviceWorker' in navigator)) return { kind: 'none' };
  const existing = await navigator.serviceWorker.getRegistration();
  if (!existing) return { kind: 'none' };
  const ready = await withTimeout(
    navigator.serviceWorker.ready,
    SW_READY_TIMEOUT_MS,
  );
  if (ready === TIMED_OUT) {
    console.error('[push] serviceWorker.ready 超时，worker 可能没激活:', {
      active: existing.active?.state ?? null,
      installing: existing.installing?.state ?? null,
      waiting: existing.waiting?.state ?? null,
    });
    return { kind: 'stalled' };
  }
  return { kind: 'ready', registration: ready };
}

export async function currentPushSubscription(): Promise<PushSubscription | null> {
  const outcome = await readyRegistration();
  if (outcome.kind !== 'ready') return null;
  return outcome.registration.pushManager.getSubscription();
}

function usesServerKey(
  subscription: PushSubscription,
  key: Uint8Array<ArrayBuffer>,
): boolean {
  const applied = subscription.options?.applicationServerKey;
  if (!applied) return true;
  const bytes = new Uint8Array(applied);
  return bytes.length === key.length && bytes.every((b, i) => b === key[i]);
}

export type PushFailure =
  | 'unsupported'
  | 'not-configured'
  | 'denied'
  | 'sw-stalled'
  | 'timeout'
  | 'failed';

export async function subscribeToPush(): Promise<
  | { ok: true; sync: PushSyncState }
  | { ok: false; reason: PushFailure; detail?: string }
> {
  const support = notificationSupport();
  if (!support.push) return { ok: false, reason: 'unsupported' };
  if (!VAPID_PUBLIC_KEY) return { ok: false, reason: 'not-configured' };

  if (Notification.permission !== 'granted') {
    const granted = await Notification.requestPermission();
    emitPermissionChange();
    if (granted !== 'granted') return { ok: false, reason: 'denied' };
  }

  const outcome = await readyRegistration();
  if (outcome.kind === 'none') return { ok: false, reason: 'unsupported' };
  if (outcome.kind === 'stalled') return { ok: false, reason: 'sw-stalled' };
  const registration = outcome.registration;

  const key = urlBase64ToUint8Array(VAPID_PUBLIC_KEY);
  try {
    const existing = await registration.pushManager.getSubscription();
    if (existing && !usesServerKey(existing, key)) {
      await existing.unsubscribe().catch(() => undefined);
    }
    const current = await registration.pushManager.getSubscription();
    if (current) return { ok: true, sync: await postSubscription(current) };
    const subscription = await withTimeout(
      registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: key,
      }),
      PUSH_SUBSCRIBE_TIMEOUT_MS,
    );
    if (subscription === TIMED_OUT) {
      console.error('[push] pushManager.subscribe 超时，多半是连不上推送服务');
      return { ok: false, reason: 'timeout' };
    }
    return { ok: true, sync: await postSubscription(subscription) };
  } catch (e) {
    console.error('[push] 订阅失败:', e);
    return { ok: false, reason: 'failed', detail: errDetail(e) };
  }
}

export async function unsubscribeFromPush(): Promise<boolean> {
  const subscription = await currentPushSubscription();
  if (!subscription) return true;
  await authorizedFetch(SUBSCRIPTIONS_PATH, {
    method: 'DELETE',
    body: JSON.stringify({ endpoint: subscription.endpoint }),
  }).catch(() => undefined);
  const done = await withTimeout(
    subscription.unsubscribe().catch(() => false),
    PUSH_UNSUBSCRIBE_TIMEOUT_MS,
  );
  if (done === TIMED_OUT) {
    console.error('[push] pushManager.unsubscribe 超时，多半是连不上推送服务');
    return false;
  }
  return done;
}

export async function releasePushOnLogout(): Promise<void> {
  const release = (async () => {
    const subscription = await currentPushSubscription();
    if (!subscription) return;
    await authorizedFetch(SUBSCRIPTIONS_PATH, {
      method: 'DELETE',
      body: JSON.stringify({ endpoint: subscription.endpoint }),
    });
  })().catch(() => undefined);
  await withTimeout(release, 3_000);
}

const PREFERENCES_PATH = '/api/notifications/preferences';

export async function syncPreferences(): Promise<void> {
  const subscription = await currentPushSubscription();
  await Promise.all([
    subscription ? postSubscription(subscription) : Promise.resolve(),
    authorizedFetch(PREFERENCES_PATH, {
      method: 'POST',
      body: JSON.stringify(preferencesPayload()),
    }).catch(() => undefined),
  ]);
}

async function hydratePreferencesFromServer(): Promise<void> {
  try {
    const res = await authorizedFetch(PREFERENCES_PATH, { method: 'GET' });
    if (!res.ok) return;
    const body = (await res.json()) as {
      preferences?: {
        categories?: Partial<Record<NotificationCategory, boolean>>;
        quietHours?: boolean;
      } | null;
    };
    const server = body.preferences;
    if (!server) return;
    useNotificationPrefs.setState({
      categories: { ...DEFAULT_CATEGORIES, ...(server.categories ?? {}) },
      quietHours: server.quietHours ?? true,
    });
  } catch {}
}

let syncedThisSession = false;

let reportedZone: string | undefined;

let hydrated = false;

export function useSyncNotificationPreferences(): void {
  useEffect(() => {
    if (!syncedThisSession) {
      syncedThisSession = true;
      void hydratePreferencesFromServer().then(() => {
        hydrated = true;
        return syncPreferences();
      });
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsub = useNotificationPrefs.subscribe(() => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void syncPreferences(), 800);
    });
    return () => {
      if (timer) clearTimeout(timer);
      unsub();
    };
  }, []);
  const zone = useDisplayTimeZoneChoice();
  useEffect(() => {
    if (reportedZone === undefined || !hydrated) {
      reportedZone = zone;
      return;
    }
    if (zone === reportedZone) return;
    reportedZone = zone;
    void syncPreferences();
  }, [zone]);
}
