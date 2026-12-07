import {
  AuthError,
  InvalidOrderError,
  NetworkError,
  NormalizedError,
  RateLimitError,
  RequestTimeoutError,
} from '@hoko/exchange-adapters';
import { authFailureCode } from './auth-failure';

export interface SyncErrorCodes {
  error: string;
  detail?: string;
}

const DETAIL_RE = /^[a-z0-9_]{1,48}$/i;

function safeDetail(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  return DETAIL_RE.test(raw) ? raw : undefined;
}

function isTimeout(err: unknown): boolean {
  return (
    err instanceof RequestTimeoutError ||
    (err instanceof Error && err.message.startsWith('timeout after'))
  );
}

export function syncErrorCodes(err: unknown): SyncErrorCodes {
  if (err instanceof AuthError) {
    return { error: authFailureCode(err), detail: safeDetail(err.raw?.code) };
  }
  if (err instanceof InvalidOrderError) {
    return { error: err.reason, detail: safeDetail(err.raw?.code) };
  }
  if (err instanceof RateLimitError) {
    return { error: 'exchange_unavailable', detail: 'rate_limited' };
  }
  if (isTimeout(err)) {
    return { error: 'exchange_unavailable', detail: 'timeout' };
  }
  if (err instanceof NetworkError) {
    return {
      error: 'exchange_unavailable',
      detail: safeDetail(err.raw?.code) ?? 'network_error',
    };
  }
  if (err instanceof NormalizedError) {
    return { error: 'exchange_unavailable', detail: safeDetail(err.raw?.code) };
  }
  return { error: 'exchange_unavailable' };
}
