import type {
  Candle,
  CandleInterval,
  MarketDataAssetClass,
} from '@hoko/schemas';

export interface MarketDataSymbol {
  ticker: string;
  description: string;
  type: MarketDataAssetClass;
  prefix?: string;
}

export interface BarsRequest {
  ticker: string;
  interval: CandleInterval;
  limit: number;
  before?: number;
}

export interface MarketDataQuote {
  ticker: string;
  price: string;
  prevClose: string | null;
  ts: number;
}

export type MarketDataFailure =
  | 'no_source'
  | 'interval_not_served'
  | 'credentials_invalid'
  | 'plan_not_entitled'
  | 'rate_limited'
  | 'not_found'
  | 'vendor_unreachable';

export class MarketDataError extends Error {
  constructor(
    readonly failure: MarketDataFailure,
    readonly detail?: string,
  ) {
    super(`market-data: ${failure}${detail ? ` (${detail})` : ''}`);
    this.name = 'MarketDataError';
  }
}

export function failureOfStatus(status: number): MarketDataFailure {
  if (status === 401) return 'credentials_invalid';
  if (status === 403) return 'plan_not_entitled';
  if (status === 404) return 'not_found';
  if (status === 429) return 'rate_limited';
  return 'vendor_unreachable';
}

export const VENDOR_TIMEOUT_MS = 10_000;

export type Fetch = (input: string, init: RequestInit) => Promise<Response>;

export async function getJson<T>(
  fetchImpl: Fetch,
  url: string,
  headers: Record<string, string>,
  planRefusal?: (res: Response) => Promise<boolean>,
): Promise<T> {
  let res: Response;
  try {
    res = await fetchImpl(url, {
      headers: { ...headers, Accept: 'application/json' },
      signal: AbortSignal.timeout(VENDOR_TIMEOUT_MS),
    });
  } catch (err) {
    throw new MarketDataError('vendor_unreachable', (err as Error).name);
  }
  if (!res.ok) {
    if (res.status === 403 && planRefusal) {
      const plan = await planRefusal(res);
      throw new MarketDataError(
        plan ? 'plan_not_entitled' : 'vendor_unreachable',
        'HTTP 403',
      );
    }
    await res.body?.cancel().catch(() => {});
    throw new MarketDataError(
      failureOfStatus(res.status),
      `HTTP ${res.status}`,
    );
  }
  try {
    return (await res.json()) as T;
  } catch {
    throw new MarketDataError('vendor_unreachable', 'bad json');
  }
}

export type { Candle };
