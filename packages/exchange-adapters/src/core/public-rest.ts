import type { ExchangeId } from '@hoko/schemas';
import { NetworkError, RequestTimeoutError } from './errors';

export const PUBLIC_REST_TIMEOUT_MS = 8_000;

export async function publicGet(
  exchange: ExchangeId,
  url: string,
  path: string,
  opts: {
    headers?: Record<string, string> | undefined;
    timeoutMs?: number | undefined;
  } = {},
): Promise<{ res: Response; body: unknown }> {
  const timeoutMs = opts.timeoutMs ?? PUBLIC_REST_TIMEOUT_MS;
  const signal = AbortSignal.timeout(timeoutMs);
  let res: Response;
  let text: string;
  try {
    res = await fetch(url, {
      ...(opts.headers ? { headers: opts.headers } : {}),
      signal,
    });
    text = await res.text();
  } catch (cause) {
    if (signal.aborted) {
      throw new RequestTimeoutError(
        exchange,
        `${exchange} request timed out after ${timeoutMs}ms: ${path}`,
        timeoutMs,
        { cause },
      );
    }
    throw new NetworkError(
      exchange,
      `${exchange} request failed: ${path}`,
      undefined,
      { cause },
    );
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    body = undefined;
  }
  return { res, body };
}
