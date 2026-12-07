import { isSafeProperty, scrubTokens } from '@hoko/telemetry/redact';
import posthog from 'posthog-js';

const TOKEN = __POSTHOG_TOKEN__;
const HOST = __POSTHOG_HOST__;
const DISABLED =
  __TELEMETRY_DISABLED__ === '1' ||
  __TELEMETRY_DISABLED__.toLowerCase() === 'true';

let ready = false;

const PROTOCOL_KEYS = new Set([
  'token',
  'distinct_id',
  'timestamp',
  'uuid',
  'event',
]);

const SENSITIVE_KEY_RE =
  /api_?key|secret|passphrase|password|credential|access_?token|auth_?token|signature|sign$|authorization|cookie|bearer|mnemonic|seed_?phrase/i;

export function scrubExceptionList(properties: Record<string, unknown>): void {
  const list = properties.$exception_list;
  if (!Array.isArray(list)) return;
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const e = item as { type?: unknown; value?: unknown };
    if (typeof e.value === 'string') e.value = scrubTokens(e.value);
    if (typeof e.type === 'string') e.type = scrubTokens(e.type);
  }
}

export function initTelemetry(): void {
  if (ready || !TOKEN || DISABLED) return;
  posthog.init(TOKEN, {
    api_host: HOST,
    capture_exceptions: true,
    autocapture: false,
    disable_session_recording: true,
    capture_performance: { web_vitals: true, network_timing: false },
    capture_pageview: 'history_change',
    person_profiles: 'identified_only',
    before_send: (event) => {
      if (event?.properties) {
        for (const [k, v] of Object.entries(event.properties)) {
          if (k.startsWith('$') || PROTOCOL_KEYS.has(k)) continue;
          if (SENSITIVE_KEY_RE.test(k)) event.properties[k] = '***';
          else if (isSafeProperty(k, v)) continue;
          else if (typeof v === 'string') {
            event.properties[k] = scrubTokens(v);
          }
        }
        scrubExceptionList(event.properties);
      }
      return event;
    },
  });

  posthog.register({
    service: 'web',
    environment: import.meta.env.MODE,
    source: 'browser',
  });

  ready = true;
}

export function identifyUser(privyDid: string | undefined): void {
  initTelemetry();
  if (!ready || !privyDid) return;
  posthog.identify(privyDid);
}

export function resetTelemetryIdentity(): void {
  if (!ready) return;
  posthog.reset();
}

export function captureError(
  error: unknown,
  props: Record<string, unknown> = {},
): void {
  initTelemetry();
  if (!ready) return;
  try {
    posthog.captureException(
      error instanceof Error ? error : new Error(String(error)),
      props,
    );
  } catch {}
}

const EVENT_NAME_RE = /^[a-z][a-z0-9]*(_[a-z0-9]+)+$/;
const PROP_NAME_RE = /^\$?[a-z][a-z0-9]*(_[a-z0-9]+)*$/;

function assertNaming(event: string, props: Record<string, unknown>): void {
  if (!import.meta.env.DEV) return;
  if (!EVENT_NAME_RE.test(event)) {
    console.warn(
      `[telemetry] 事件名不合规范：「${event}」。要求 [对象]_[动作] 全小写下划线，如 perp_order_submitted`,
    );
  }
  for (const key of Object.keys(props)) {
    if (!PROP_NAME_RE.test(key)) {
      console.warn(
        `[telemetry] 属性名不合规范：「${key}」（事件 ${event}）。要求 snake_case，如 duration_ms`,
      );
    }
  }
}

export function trackEvent(
  event: string,
  props: Record<string, unknown> = {},
): void {
  initTelemetry();
  if (!ready) return;
  assertNaming(event, props);
  try {
    posthog.capture(event, props);
  } catch {}
}

const seen = new Set<string>();

export function trackBlocker(
  event: string,
  props: Record<string, unknown>,
): void {
  const key = `${event}:${JSON.stringify(props)}`;
  if (seen.has(key)) return;
  seen.add(key);
  console.warn(`[blocker] ${event}`, props);
  initTelemetry();
  if (ready) posthog.capture(event, { ...props, kind: 'blocker' });
}
