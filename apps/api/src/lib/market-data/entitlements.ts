import {
  entitlementKey,
  type MarketDataAssetClass,
  type MarketDataEntitlements,
  type MassiveCredentials,
  type PutMarketDataCredentials,
} from '@hoko/schemas';
import { INDICES } from './massive';
import type { Fetch } from './types';
import { MASSIVE_BASE, massiveHeaders, massivePlanRefusal } from './verify';

const PROBE_TIMEOUT_MS = 8_000;

const MASSIVE_PROBES: readonly {
  vendorTicker: string;
  cls: MarketDataAssetClass;
  ticker?: string;
}[] = [
  { vendorTicker: 'I:SPX', cls: 'index', ticker: 'SPX' },
  { vendorTicker: 'I:NDX', cls: 'index', ticker: 'NDX' },
  { vendorTicker: 'I:DJI', cls: 'index', ticker: 'DJI' },
  { vendorTicker: 'C:EURUSD', cls: 'forex' },
];

async function probe(
  fetchImpl: Fetch,
  creds: MassiveCredentials,
  vendorTicker: string,
): Promise<boolean | undefined> {
  let res: Response;
  try {
    res = await fetchImpl(
      `${MASSIVE_BASE}/v2/aggs/ticker/${encodeURIComponent(vendorTicker)}/prev`,
      {
        headers: { ...massiveHeaders(creds), Accept: 'application/json' },
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      },
    );
  } catch {
    return undefined;
  }
  if (res.status === 403) {
    return (await massivePlanRefusal(res)) ? false : undefined;
  }
  await res.body?.cancel().catch(() => {});
  return res.ok ? true : undefined;
}

export function indexClassFlag(
  tickers: Readonly<Record<string, boolean>>,
): boolean | undefined {
  const states = INDICES.map((i) => tickers[entitlementKey('index', i.ticker)]);
  if (states.some((v) => v === true)) return true;
  if (states.every((v) => v === false)) return false;
  return undefined;
}

export async function probeEntitlements(
  input: PutMarketDataCredentials,
  opts: {
    spend: () => Promise<void>;
    fetchImpl?: Fetch;
  },
): Promise<MarketDataEntitlements> {
  if (input.provider === 'alpaca') return {};
  const { spend, fetchImpl = fetch } = opts;
  const out: MarketDataEntitlements = {};
  const tickers: Record<string, boolean> = {};
  for (const p of MASSIVE_PROBES) {
    try {
      await spend();
    } catch {
      break;
    }
    const ok = await probe(fetchImpl, input.credentials, p.vendorTicker);
    if (ok === undefined) continue;
    if (p.ticker) tickers[entitlementKey(p.cls, p.ticker)] = ok;
    else out[p.cls] = ok;
  }
  if (Object.keys(tickers).length) {
    out.tickers = tickers;
    const index = indexClassFlag(tickers);
    if (index !== undefined) out.index = index;
  }
  return out;
}
