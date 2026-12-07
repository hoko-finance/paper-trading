import {
  isKnownPushEndpoint,
  type NotificationPayload,
} from '@hoko/schemas/notification-payload';
import webpush from 'web-push';
import { notificationConfig } from './config';
import { isSendTimeout, SEND_TIMEOUT_MS, withSendDeadline } from './deadline';

export function pushConfigured(): boolean {
  return notificationConfig().vapid !== null;
}

export interface PushTarget {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export type PushOutcome =
  | { ok: true }
  | {
      ok: false;
      dead: boolean;
      status: number | null;
      reason: string;
      timedOut?: boolean;
    };

let configured: string | null = null;

function ensureVapid(): boolean {
  const { vapid } = notificationConfig();
  if (!vapid) return false;
  if (configured !== vapid.publicKey) {
    webpush.setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);
    configured = vapid.publicKey;
  }
  return true;
}

export async function sendPush(
  target: PushTarget,
  payload: NotificationPayload,
): Promise<PushOutcome> {
  if (!isKnownPushEndpoint(target.endpoint)) {
    return {
      ok: false,
      dead: true,
      status: null,
      reason: 'endpoint_not_allowed',
    };
  }
  if (!ensureVapid()) {
    return {
      ok: false,
      dead: false,
      status: null,
      reason: 'vapid_not_configured',
    };
  }
  try {
    await withSendDeadline(
      webpush.sendNotification(
        {
          endpoint: target.endpoint,
          keys: { p256dh: target.p256dh, auth: target.auth },
        },
        JSON.stringify({
          title: payload.title,
          ...(payload.body ? { body: payload.body } : {}),
          ...(payload.category ? { category: payload.category } : {}),
          ...(payload.url ? { url: payload.url } : {}),
          ...(payload.tag ? { tag: payload.tag } : {}),
          timestamp: payload.timestamp ?? Date.now(),
        }),
        { TTL: 1800, timeout: SEND_TIMEOUT_MS },
      ),
      'web_push_send',
    );
    return { ok: true };
  } catch (error) {
    const status =
      typeof (error as { statusCode?: unknown } | null)?.statusCode === 'number'
        ? (error as { statusCode: number }).statusCode
        : null;
    return {
      ok: false,
      dead: status === 410 || status === 404 || status === 403,
      status,
      reason: error instanceof Error ? error.message : String(error),
      ...(isSendTimeout(error) ? { timedOut: true as const } : {}),
    };
  }
}
