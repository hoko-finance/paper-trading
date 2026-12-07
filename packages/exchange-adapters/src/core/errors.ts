import {
  type ExchangeId,
  isIpRejection,
  type NormalizedRejectReason,
} from '@hoko/schemas';
import { captureError, markErrorReported } from '@hoko/telemetry';

export class NormalizedError extends Error {
  constructor(
    public readonly exchange: ExchangeId,
    message: string,
    public readonly raw?: { code?: string; message?: string; reason?: string },
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = new.target.name;
    reportToTelemetry(this);
  }
}

function reportToTelemetry(error: NormalizedError): void {
  markErrorReported(error);
  queueMicrotask(() => {
    captureError(error, {
      source: 'exchange',
      level: error instanceof OrderGoneError ? 'warning' : 'error',
      exchange: error.exchange,
      error_type: error.name,
      exchange_code: error.raw?.code,
      exchange_reason: error.raw?.reason,
      from_exchange: Boolean(error.raw?.code),
      reject_reason:
        error instanceof InvalidOrderError ? error.reason : undefined,
    });
  });
}

export class AuthError extends NormalizedError {}

export function isIpRejectedError(err: unknown): err is AuthError {
  return (
    err instanceof AuthError &&
    isIpRejection(err.exchange, err.raw?.code, err.raw?.reason)
  );
}

export function authFailureCode(e: AuthError): 'ip_rejected' | 'invalid_key' {
  return isIpRejectedError(e) ? 'ip_rejected' : 'invalid_key';
}
export class PermissionError extends NormalizedError {}
export class RateLimitError extends NormalizedError {
  retryAfterMs?: number;
}
export class InvalidOrderError extends NormalizedError {
  constructor(
    exchange: ExchangeId,
    public readonly reason: NormalizedRejectReason,
    message: string,
    raw?: { code?: string; message?: string; reason?: string },
    options?: ErrorOptions,
  ) {
    super(exchange, message, raw, options);
  }
}
export class UnsupportedError extends NormalizedError {
  constructor(
    exchange: ExchangeId,
    public readonly capability: string,
    message: string,
  ) {
    super(exchange, message);
  }
}
export class OrderGoneError extends NormalizedError {}
export class ExchangeUnavailableError extends NormalizedError {}
export class NetworkError extends NormalizedError {}

const URL_IN_TEXT = /[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi;

export function fetchErrorCause(cause: unknown): Error | undefined {
  if (!(cause instanceof Error)) return undefined;
  const safe = new Error(cause.message.replace(URL_IN_TEXT, '<url>'));
  safe.name = cause.name;
  const code = (cause as { code?: unknown }).code;
  if (typeof code === 'string' || typeof code === 'number') {
    Object.assign(safe, { code });
  }
  return safe;
}

export class RequestTimeoutError extends NetworkError {
  constructor(
    exchange: ExchangeId,
    message: string,
    public readonly timeoutMs: number,
    options?: ErrorOptions,
  ) {
    super(exchange, message, undefined, options);
  }
}

export class PreWriteTimeoutError extends RequestTimeoutError {}
