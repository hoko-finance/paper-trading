import { coinIconUrl } from './coin-icon';
import { isTradFiBase } from './coin-names';
import { resolveBrandfetchClientId } from './runtime-config';
import { coreFlagUrl, type GlyphId, glyphUrl } from './symbol-glyphs/glyphs';

const CDN = 'https://cdn.brandfetch.io';

const SIZE_PX = 64;

const CLIENT_ID = resolveBrandfetchClientId();

export type LogoSource =
  | { ticker: string }
  | { domain: string; orFlag?: string }
  | { glyph: GlyphId }
  | { flag: string }
  | { coin: string };

const JPX: LogoSource = { domain: 'jpx.co.jp', orFlag: 'JPY' };

export const TRADFI_LOGO: Readonly<Record<string, LogoSource | null>> = {
  AAPL: { ticker: 'AAPL' },
  AMD: { ticker: 'AMD' },
  AMZN: { ticker: 'AMZN' },
  ANT: { domain: 'anthropic.com' },
  COIN: { ticker: 'COIN' },
  CRCL: { ticker: 'CRCL' },
  GOOGL: { ticker: 'GOOGL' },
  META: { ticker: 'META' },
  MSFT: { ticker: 'MSFT' },
  MSTR: { ticker: 'MSTR' },
  MU: { ticker: 'MU' },
  NVDA: { ticker: 'NVDA' },
  SKHY: { ticker: 'SKHY' },
  SKHYNIX: { ticker: 'SKHY' },
  SNDK: { ticker: 'SNDK' },
  TSLA: { ticker: 'TSLA' },
  QQQ: { ticker: 'QQQ' },
  SOXL: { ticker: 'SOXL' },
  SOXS: { ticker: 'SOXS' },
  SQQQ: { ticker: 'SQQQ' },
  TQQQ: { ticker: 'TQQQ' },
  BZ: { glyph: 'brent' },
  CL: { glyph: 'wti' },
  JP225: JPX,
  NG: { glyph: 'natgas' },
  XAG: { glyph: 'silver' },
  XAU: { glyph: 'gold' },
  XCU: { glyph: 'copper' },
  XPD: { glyph: 'palladium' },
  XPT: { glyph: 'platinum' },
};

export const COIN_LOGO_DOMAIN: Readonly<Record<string, string>> = {
  ETH: 'ethereum.org',
};

const ID_RE = /^[A-Z0-9]{1,15}$/;
const DOMAIN_RE = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;

function unmultiplied(base: string): string {
  return base.replace(/^(?:1000+|1M)(?=[A-Z])/, '');
}

export function symbolLogos(
  clientId: string,
  flagOf: (currency: string) => string | undefined = coreFlagUrl,
) {
  const brandfetchUrl = (
    route: 'crypto' | 'ticker' | 'domain',
    id: string,
  ): string | undefined => {
    if (!clientId) return undefined;
    const ok =
      route === 'domain'
        ? DOMAIN_RE.test(id)
        : ID_RE.test(id.replace(/-/g, ''));
    if (!ok) return undefined;
    return `${CDN}/${route}/${id}/w/${SIZE_PX}/h/${SIZE_PX}/fallback/404/icon?c=${encodeURIComponent(clientId)}`;
  };

  const equityLogoUrl = (ticker: string): string | undefined =>
    brandfetchUrl('ticker', ticker.trim().toUpperCase().replace(/\./g, '-'));

  const baseLogoUrl = (
    base: string,
    opts: { prefixed?: boolean } = {},
  ): string | undefined => {
    const b = base.trim().toUpperCase();
    if (isTradFiBase(b)) {
      const src = TRADFI_LOGO[b];
      return src ? sourceUrl(src) : undefined;
    }
    if (opts.prefixed) return undefined;
    if (!clientId) return coinIconUrl(b);
    const coin = unmultiplied(b);
    const domain = COIN_LOGO_DOMAIN[coin];
    return domain
      ? brandfetchUrl('domain', domain)
      : brandfetchUrl('crypto', coin);
  };

  function sourceUrl(src: LogoSource): string | undefined {
    if ('ticker' in src) return equityLogoUrl(src.ticker);
    if ('domain' in src) {
      return clientId
        ? brandfetchUrl('domain', src.domain)
        : src.orFlag
          ? flagOf(src.orFlag)
          : undefined;
    }
    if ('glyph' in src) return glyphUrl(src.glyph);
    if ('flag' in src) return flagOf(src.flag);
    return baseLogoUrl(src.coin);
  }

  return { equityLogoUrl, baseLogoUrl, sourceUrl };
}

export const { equityLogoUrl, baseLogoUrl } = symbolLogos(CLIENT_ID);

export const BRANDFETCH_CLIENT_ID = CLIENT_ID;

export const BRANDFETCH_LOGOS = CLIENT_ID !== '';

export function venueLogoUrl(ticker: string): string | undefined {
  const prefixed = ticker.includes(':');
  const bare = prefixed ? (ticker.split(':').pop() ?? ticker) : ticker;
  const base = bare.replace(/\.P$/, '').replace(/(USDT|USDC|USD)$/, '') || bare;
  return baseLogoUrl(base, { prefixed });
}
