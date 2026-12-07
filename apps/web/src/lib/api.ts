import type { AppType } from '@hoko/api';
import { hc } from 'hono/client';
import { t } from '../i18n';
import { withEditionHeaders } from './api-edition';
import { AUTH_ENABLED, notifyUnauthorized } from './auth';
import { getAccessToken } from './privy-token';

const TOKEN_TIMEOUT_MS = 8_000;

export class AuthTokenUnavailableError extends Error {
  constructor() {
    super(t('auth-could-not-obtain-session-token-check'));
    this.name = 'AuthTokenUnavailableError';
  }
}

async function readAccessToken(): Promise<string | null> {
  return Promise.race([
    getAccessToken().catch(() => null),
    new Promise<null>((resolve) =>
      setTimeout(() => resolve(null), TOKEN_TIMEOUT_MS),
    ),
  ]);
}

function withAuth(init: RequestInit | undefined, token: string): RequestInit {
  const headers = new Headers(init?.headers);
  headers.set('Authorization', `Bearer ${token}`);
  return { ...init, headers };
}

const traceIds = new WeakMap<Response, string>();

export function requestTraceId(res: Response): string | undefined {
  return traceIds.get(res);
}

function withTrace(init: RequestInit | undefined): {
  init: RequestInit;
  traceId: string;
} {
  const headers = new Headers(init?.headers);
  const traceId = headers.get('Idempotency-Key') || crypto.randomUUID();
  headers.set('X-Request-Id', traceId);
  return { init: { ...init, headers }, traceId };
}

export async function apiFetch(
  input: RequestInfo | URL,
  rawInit?: RequestInit,
): Promise<Response> {
  const { init, traceId } = withTrace(withEditionHeaders(rawInit));
  const stamp = (r: Response): Response => {
    traceIds.set(r, traceId);
    return r;
  };

  if (!AUTH_ENABLED) return stamp(await fetch(input, init));

  const token = await readAccessToken();
  const res = stamp(await fetch(input, token ? withAuth(init, token) : init));
  if (res.status !== 401) return res;
  if (!token) throw new AuthTokenUnavailableError();

  const retryToken = await readAccessToken();
  if (!retryToken) throw new AuthTokenUnavailableError();
  const retry = stamp(await fetch(input, withAuth(init, retryToken)));
  if (retry.status === 401) notifyUnauthorized();
  return retry;
}

export const api = hc<AppType>('/api', { fetch: apiFetch });

export function queryInit(
  signal?: AbortSignal,
  timeoutMs = 10_000,
): { init: { signal: AbortSignal } } {
  const timeout = AbortSignal.timeout(timeoutMs);
  return {
    init: { signal: signal ? AbortSignal.any([signal, timeout]) : timeout },
  };
}
