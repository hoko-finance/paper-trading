import type {
  AlpacaCredentials,
  MarketDataCredentialError,
  MarketDataEntitlements,
  MassiveCredentials,
  PutMarketDataCredentials,
} from '@hoko/schemas';

export const ALPACA_DATA_BASE = 'https://data.alpaca.markets';
export const MASSIVE_BASE = 'https://api.massive.com';

const VERIFY_TIMEOUT_MS = 8_000;

export type VerifyResult =
  | { ok: true; observed: MarketDataEntitlements }
  | { ok: false; error: MarketDataCredentialError };

type Fetch = (input: string, init: RequestInit) => Promise<Response>;

export function alpacaHeaders(c: AlpacaCredentials): Record<string, string> {
  return { 'APCA-API-KEY-ID': c.keyId, 'APCA-API-SECRET-KEY': c.secretKey };
}

export function massiveHeaders(c: MassiveCredentials): Record<string, string> {
  return { Authorization: `Bearer ${c.apiKey}` };
}

function requestFor(input: PutMarketDataCredentials): {
  url: string;
  headers: Record<string, string>;
} {
  if (input.provider === 'alpaca') {
    return {
      url: `${ALPACA_DATA_BASE}/v2/stocks/SPY/bars?timeframe=1Day&limit=1&feed=iex`,
      headers: alpacaHeaders(input.credentials),
    };
  }
  return {
    url: `${MASSIVE_BASE}/v2/aggs/ticker/AAPL/prev`,
    headers: massiveHeaders(input.credentials),
  };
}

export async function massivePlanRefusal(res: Response): Promise<boolean> {
  if (res.status !== 403) return false;
  try {
    const body: unknown = await res.json();
    return (
      typeof body === 'object' &&
      body !== null &&
      (body as { status?: unknown }).status === 'NOT_AUTHORIZED'
    );
  } catch {
    return false;
  }
}

export async function verifyMarketDataCredentials(
  input: PutMarketDataCredentials,
  fetchImpl: Fetch = fetch,
): Promise<VerifyResult> {
  const { url, headers } = requestFor(input);
  let res: Response;
  try {
    res = await fetchImpl(url, {
      headers: { ...headers, Accept: 'application/json' },
      signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
    });
  } catch {
    return { ok: false, error: 'vendor_unreachable' };
  }
  if (res.status === 403 && input.provider === 'massive') {
    return (await massivePlanRefusal(res))
      ? { ok: true, observed: { stock: false, etf: false } }
      : { ok: false, error: 'vendor_unreachable' };
  }
  await res.body?.cancel().catch(() => {});
  if (res.ok) return { ok: true, observed: { stock: true, etf: true } };
  if (res.status === 401 || res.status === 403) {
    return { ok: false, error: 'credentials_invalid' };
  }
  return { ok: false, error: 'vendor_unreachable' };
}
