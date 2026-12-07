import { telemetryClient } from './client';
import { type TelemetryService, telemetryConfig } from './config';
import { scrubTokens } from './redact';
import { markErrorReported } from './reported';
import { fingerprintMessage, shouldSend } from './throttle';

export interface ErrorContext {
  source?: string;
  level?: 'error' | 'warning';
  userId?: string;
  account_id?: string;
  [key: string]: unknown;
}

let service: TelemetryService = 'api';

type ContextProvider = () => Record<string, unknown> | undefined;

let contextProvider: ContextProvider | undefined;

export function setTelemetryContextProvider(fn: ContextProvider): void {
  contextProvider = fn;
}

export function setTelemetryService(next: TelemetryService): void {
  service = next;
}

let processProperties: Record<string, unknown> = {};

export function setTelemetryProcessProperties(
  next: Record<string, unknown>,
): void {
  processProperties = { ...next };
}

export function currentTelemetryService(): TelemetryService {
  return service;
}

function describe(error: unknown): { name: string; message: string } {
  if (error instanceof Error) {
    return { name: error.name || 'Error', message: error.message };
  }
  if (typeof error === 'string') return { name: 'Error', message: error };
  try {
    return { name: 'Error', message: JSON.stringify(error) ?? String(error) };
  } catch {
    return { name: 'Error', message: String(error) };
  }
}

export function captureError(error: unknown, ctx: ErrorContext = {}): void {
  markErrorReported(error);
  try {
    const client = telemetryClient();
    if (!client) return;

    let ambient: Record<string, unknown> | undefined;
    try {
      ambient = contextProvider?.();
    } catch {}

    const { level = 'error', source, userId, ...rest } = { ...ambient, ...ctx };
    const { name, message } = describe(error);
    const fingerprint = [
      service,
      level,
      source ?? '-',
      name,
      fingerprintMessage(message),
    ].join('|');

    const accountId =
      typeof rest.account_id === 'string' ? rest.account_id : undefined;
    const decision = shouldSend(fingerprint, Date.now(), accountId);
    if (!decision.send) return;

    const cfg = telemetryConfig();
    client.captureException(error, userId ?? `service:${service}`, {
      ...processProperties,
      ...rest,
      service,
      environment: cfg.environment,
      source: source ?? 'unknown',
      $exception_level: level,
      error_message: scrubTokens(message),
      suppressed_since_last: decision.suppressed,
      dedupe_window_ms: decision.windowMs,
      ...(decision.firstForSubject ? { first_for_account: true } : {}),
      global_dropped_last_window: decision.globalDropped,
      ...(userId ? {} : { $process_person_profile: false }),
    });
  } catch {}
}

export function trackEvent(
  event: string,
  properties: Record<string, unknown> = {},
): void {
  try {
    const client = telemetryClient();
    if (!client) return;
    const cfg = telemetryConfig();
    let ambient: Record<string, unknown> | undefined;
    try {
      ambient = contextProvider?.();
    } catch {}
    client.capture({
      distinctId: `service:${service}`,
      event,
      properties: {
        ...processProperties,
        ...ambient,
        ...properties,
        service,
        environment: cfg.environment,
        $process_person_profile: false,
      },
    });
  } catch {}
}
