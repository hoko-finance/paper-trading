import { useSessionStore } from './auth';

export const BUSINESS_REJECT_STATUS = 422;

export function isExpectedFailure(error: unknown): boolean {
  if (useSessionStore.getState().expired) return true;
  if (error instanceof DOMException && error.name === 'AbortError') return true;
  if (error instanceof Error && error.name === 'AuthTokenUnavailableError') {
    return true;
  }
  const status = (error as { status?: unknown } | null)?.status;
  return status === BUSINESS_REJECT_STATUS;
}

export function traceIdOf(error: unknown): string | undefined {
  const id = (error as { traceId?: unknown } | null)?.traceId;
  return typeof id === 'string' && id ? id : undefined;
}

export function mutationEventName(
  mutationKey: readonly unknown[] | undefined,
): string | undefined {
  const head = mutationKey?.[0];
  return typeof head === 'string' && head ? head : undefined;
}

export function errorCodeOf(error: unknown): string | undefined {
  const e = error as { code?: unknown; name?: unknown } | null;
  if (typeof e?.code === 'string' && e.code) return e.code;
  return typeof e?.name === 'string' ? e.name : undefined;
}

export function httpStatusOf(error: unknown): number | undefined {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === 'number' ? status : undefined;
}

export interface TelemetryEmitters {
  track: (event: string, props?: Record<string, unknown>) => void;
  capture: (error: unknown, props: Record<string, unknown>) => void;
}

export function mutationTelemetry(emit: TelemetryEmitters) {
  return {
    onMutate: (mutationKey: readonly unknown[] | undefined): void => {
      const name = mutationEventName(mutationKey);
      if (name) emit.track(`${name}_submitted`);
    },
    onSuccess: (mutationKey: readonly unknown[] | undefined): void => {
      const name = mutationEventName(mutationKey);
      if (name) emit.track(`${name}_succeeded`);
    },
    onError: (
      error: unknown,
      mutationKey: readonly unknown[] | undefined,
    ): void => {
      const name = mutationEventName(mutationKey);
      if (name) {
        emit.track(`${name}_failed`, {
          error_code: errorCodeOf(error),
          trace_id: traceIdOf(error),
        });
      }
      if (isExpectedFailure(error)) return;
      emit.capture(error, {
        source: 'react-query',
        kind: 'mutation',
        trace_id: traceIdOf(error),
        status: httpStatusOf(error),
        error_code: errorCodeOf(error),
        mutation_key: JSON.stringify(mutationKey ?? []),
      });
    },
  };
}

export function queryErrorThrottle(opts: {
  windowMs: number;
  now?: () => number;
}) {
  const now = opts.now ?? (() => Date.now());
  const windows = new Map<string, { openedAt: number; suppressed: number }>();
  return {
    admit(key: string): { suppressed: number } | null {
      const at = now();
      const w = windows.get(key);
      if (w !== undefined && at - w.openedAt < opts.windowMs) {
        w.suppressed += 1;
        return null;
      }
      windows.set(key, { openedAt: at, suppressed: 0 });
      return { suppressed: w?.suppressed ?? 0 };
    },
  };
}
