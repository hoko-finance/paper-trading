export class CandlesHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'CandlesHttpError';
  }
}

export function isRetriableCandleError(e: unknown): boolean {
  if (!(e instanceof CandlesHttpError)) return true;
  return e.status === 429 || e.status >= 500;
}

export const CANDLE_PAGE_RETRIES = 3;

export const candleRetryDelayMs = (attempt: number): number =>
  500 * 2 ** attempt;

export async function fetchCandlePage<T>(
  fetchPage: () => Promise<T>,
  retryDelayMs: (attempt: number) => number = candleRetryDelayMs,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetchPage();
    } catch (e) {
      if (attempt >= CANDLE_PAGE_RETRIES || !isRetriableCandleError(e)) {
        throw e;
      }
      await new Promise((r) => setTimeout(r, retryDelayMs(attempt)));
    }
  }
}
