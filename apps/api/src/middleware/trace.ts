import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { setTelemetryContextProvider } from '@hoko/telemetry';
import { createMiddleware } from 'hono/factory';

type TraceContext = {
  trace_id: string;
  userId?: string;
  account_id?: string;
  [key: string]: unknown;
};

const store = new AsyncLocalStorage<TraceContext>();

const TRACE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

function readTraceId(header: string | undefined): string {
  return header && TRACE_ID_RE.test(header) ? header : randomUUID();
}

export const traceMiddleware = createMiddleware(async (c, next) => {
  const traceId = readTraceId(c.req.header('x-request-id'));
  c.set('traceId', traceId);
  await store.run({ trace_id: traceId }, next);
  c.res.headers.set('X-Request-Id', traceId);
});

export function annotateTelemetryContext(
  extra: Pick<TraceContext, 'userId'>,
): void {
  const cur = store.getStore();
  if (cur) Object.assign(cur, extra);
}

export function withTelemetryContext<T>(
  extra: Pick<TraceContext, 'userId' | 'account_id'>,
  fn: () => T,
): T {
  const cur = store.getStore();
  const defined = Object.fromEntries(
    Object.entries(extra).filter(([, v]) => v !== undefined),
  );
  return store.run(
    { ...(cur ?? { trace_id: randomUUID() }), ...defined } as TraceContext,
    fn,
  );
}

export function currentTelemetryContext(): Readonly<TraceContext> | undefined {
  const cur = store.getStore();
  return cur ? { ...cur } : undefined;
}

export function currentTraceId(): string | undefined {
  return store.getStore()?.trace_id;
}

export function installTraceContext(): void {
  setTelemetryContextProvider(() => store.getStore());
}
