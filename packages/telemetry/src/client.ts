import { PostHog } from 'posthog-node';
import { telemetryConfig } from './config';
import { scrubMeta, scrubTokens } from './redact';

function scrubFrame(frame: unknown): unknown {
  if (!frame || typeof frame !== 'object') return frame;
  const out = { ...(frame as Record<string, unknown>) };
  if (typeof out.context_line === 'string') {
    out.context_line = scrubTokens(out.context_line);
  }
  for (const key of ['pre_context', 'post_context'] as const) {
    const lines = out[key];
    if (Array.isArray(lines)) {
      out[key] = lines.map((l) => (typeof l === 'string' ? scrubTokens(l) : l));
    }
  }
  return out;
}

function scrubException(exception: unknown): unknown {
  if (!exception || typeof exception !== 'object') return exception;
  const out = { ...(exception as Record<string, unknown>) };
  if (typeof out.value === 'string') out.value = scrubTokens(out.value);
  const stack = out.stacktrace as { frames?: unknown } | undefined;
  if (stack && Array.isArray(stack.frames)) {
    out.stacktrace = { ...stack, frames: stack.frames.map(scrubFrame) };
  }
  return out;
}

export function scrubEventProperties(
  properties: Record<string, unknown>,
): Record<string, unknown> {
  const { $exception_list: exceptions, ...rest } = properties;
  const out = scrubMeta(rest) as Record<string, unknown>;
  if (exceptions !== undefined) {
    out.$exception_list = Array.isArray(exceptions)
      ? exceptions.map(scrubException)
      : exceptions;
  }
  return out;
}

let client: PostHog | null = null;
let created = false;

export function telemetryClient(): PostHog | null {
  if (created) return client;
  created = true;
  const cfg = telemetryConfig();
  if (!cfg.enabled) return null;
  if ((process.env.NODE_ENV ?? '').trim() === 'test') return null;

  client = new PostHog(cfg.projectToken, {
    host: cfg.apiHost,
    flushAt: 20,
    flushInterval: 10_000,
    maxQueueSize: 1_000,
    enableLocalEvaluation: false,
    enableExceptionAutocapture: false,
    before_send: (event) => {
      if (!event) return null;
      if (event.properties) {
        event.properties = scrubEventProperties(event.properties);
      }
      return event;
    },
  });

  client.on('error', (err: unknown) => {
    console.warn(
      `[telemetry] posthog client error: ${err instanceof Error ? err.message : String(err)}`,
    );
  });

  return client;
}

export async function shutdownTelemetryClient(
  timeoutMs = 3_000,
): Promise<void> {
  if (!client) return;
  const c = client;
  client = null;
  try {
    await c.shutdown(timeoutMs);
  } catch {}
}

export function resetTelemetryClient(): void {
  client = null;
  created = false;
}
