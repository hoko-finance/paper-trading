import type { ExchangeId } from '@hoko/schemas';
import { fetchErrorCause, PreWriteTimeoutError } from './errors';

export const PRE_WRITE_READ_TIMEOUT_MS = 6_000;

export interface PreWriteReads {
  readonly signal: AbortSignal;
  readonly timeoutMs: number;
}

export function preWriteReads(
  timeoutMs: number = PRE_WRITE_READ_TIMEOUT_MS,
): PreWriteReads {
  return { signal: AbortSignal.timeout(timeoutMs), timeoutMs };
}

export function preWriteReadSignal(
  base: AbortSignal | undefined,
  pre: PreWriteReads | undefined,
): AbortSignal | undefined {
  if (!pre) return base;
  return base ? AbortSignal.any([base, pre.signal]) : pre.signal;
}

export function preWriteTimeoutError(
  exchange: ExchangeId,
  pre: PreWriteReads,
  path: string,
  cause?: unknown,
): PreWriteTimeoutError {
  return new PreWriteTimeoutError(
    exchange,
    `${exchange} pre-write read timed out after ${pre.timeoutMs}ms: ${path}`,
    pre.timeoutMs,
    cause === undefined ? undefined : { cause: fetchErrorCause(cause) },
  );
}

export function assertPreWriteOpen(
  exchange: ExchangeId,
  pre: PreWriteReads | undefined,
  path: string,
): void {
  if (pre?.signal.aborted) throw preWriteTimeoutError(exchange, pre, path);
}
