import { PreWriteTimeoutError } from '@hoko/exchange-adapters';

export function isPreWriteTimeout(err: unknown): err is PreWriteTimeoutError {
  return err instanceof PreWriteTimeoutError;
}

export const PRE_WRITE_TIMEOUT = 'pre_write_timeout';

export const PRE_WRITE_TIMEOUT_STATUS = 409;

export function rejectedReplayStatus(
  reason: string | null | undefined,
): 409 | 422 {
  return reason === PRE_WRITE_TIMEOUT ||
    reason === 'lock_lost' ||
    reason === 'lock_unavailable'
    ? 409
    : 422;
}
