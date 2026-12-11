import type {
  ExchangePublicDataCatalog,
  MarketType,
  PublicDataCategory,
  PublicRestEndpoint,
  ResolvedPublicInstrument,
  ResolvedPublicLink,
} from '@hoko/schemas';

export class PublicInstrumentError extends Error {
  constructor(
    readonly code: 'invalid_symbol' | 'unsupported_market_type',
    message: string,
  ) {
    super(message);
    this.name = 'PublicInstrumentError';
  }
}

const OPTION_RE =
  /^[A-Z0-9]+(?:_USD[A-Z]*)?-\d{2}[A-Z]{3}\d{2}-\d+(?:\.\d+)?-[CP]$/;
const PERP_RE = /^[A-Z0-9]+-[A-Z0-9]+-PERP$/;
const SPOT_RE = /^[A-Z0-9]+-[A-Z0-9]+$/;

export const MAX_UNIFIED_SYMBOL_LENGTH = 40;

export function unifiedSymbolMarketType(symbol: string): MarketType {
  if (symbol.length <= MAX_UNIFIED_SYMBOL_LENGTH) {
    if (OPTION_RE.test(symbol)) return 'option';
    if (PERP_RE.test(symbol)) return 'perp';
    if (SPOT_RE.test(symbol)) return 'spot';
  }
  throw new PublicInstrumentError(
    'invalid_symbol',
    `not a Hoko unified symbol: ${symbol} (expected BASE-QUOTE, BASE-QUOTE-PERP or UNDERLYING-DDMMMYY-STRIKE-C|P)`,
  );
}

export function catalogEndpoints(
  catalog: ExchangePublicDataCatalog,
): { category: PublicDataCategory; endpoint: PublicRestEndpoint }[] {
  return Object.entries(catalog.categories).flatMap(([category, entry]) =>
    entry.provided
      ? entry.rest.map((endpoint) => ({
          category: category as PublicDataCategory,
          endpoint,
        }))
      : [],
  );
}

export function catalogLink(
  catalog: ExchangePublicDataCatalog,
  endpointId: string,
  query: Record<string, string>,
  adjustableParams: string[] = [],
): ResolvedPublicLink {
  const hit = catalogEndpoints(catalog).find(
    (e) => e.endpoint.id === endpointId,
  );
  if (!hit) {
    throw new Error(`${catalog.exchange}: no catalog endpoint ${endpointId}`);
  }
  const documented = new Set(hit.endpoint.params.map((p) => p.name));
  for (const key of [...Object.keys(query), ...adjustableParams]) {
    if (!documented.has(key)) {
      throw new Error(
        `${catalog.exchange}.${endpointId}: ${key} is not a documented parameter`,
      );
    }
  }
  const qs = new URLSearchParams(query).toString();
  return {
    category: hit.category,
    endpointId,
    method: 'GET',
    url: `${catalog.rest.production}${hit.endpoint.path}${qs ? `?${qs}` : ''}`,
    adjustableParams,
  };
}

export interface PublicDataProvider {
  catalog: ExchangePublicDataCatalog;
  resolve(symbol: string, now: number): ResolvedPublicInstrument;
}

export function probeResponsePath(
  root: unknown,
  path: string,
): 'present' | 'missing' | 'empty' {
  const tokens = path.match(/[A-Za-z_]\w*|\[\d*\]/g) ?? [];
  let values: unknown[] = [root];
  for (const token of tokens) {
    if (token === '[]') {
      if (!values.every(Array.isArray)) return 'missing';
      values = (values as unknown[][]).flat();
      if (values.length === 0) return 'empty';
    } else if (token.startsWith('[')) {
      const i = Number(token.slice(1, -1));
      if (!values.every((v) => Array.isArray(v) && i < v.length)) {
        return 'missing';
      }
      values = values.map((v) => (v as unknown[])[i]);
    } else {
      if (
        !values.every(
          (v) => typeof v === 'object' && v !== null && Object.hasOwn(v, token),
        )
      ) {
        return 'missing';
      }
      values = values.map((v) => (v as Record<string, unknown>)[token]);
    }
  }
  return 'present';
}

export function assertMarketTypeSupported(
  catalog: ExchangePublicDataCatalog,
  marketType: MarketType,
): void {
  if (!catalog.marketTypes.includes(marketType)) {
    throw new PublicInstrumentError(
      'unsupported_market_type',
      `${catalog.exchange}: Hoko maps ${catalog.marketTypes.join(' / ')} symbols only, not ${marketType}`,
    );
  }
}
