import type { MarketDataAssetClass } from '@hoko/schemas';
import { flagUrl, pairUrl } from '../symbol-glyphs/flag-icons';
import { type GlyphId, glyphUrl } from '../symbol-glyphs/glyphs';
import {
  BRANDFETCH_CLIENT_ID,
  type LogoSource,
  symbolLogos,
} from '../symbol-logo';

const SP_DJI: LogoSource = { domain: 'spglobal.com', orFlag: 'USD' };
const NASDAQ: LogoSource = { domain: 'nasdaq.com', orFlag: 'USD' };
const FTSE_RUSSELL: LogoSource = { domain: 'ftserussell.com', orFlag: 'USD' };
const CBOE: LogoSource = { domain: 'cboe.com', orFlag: 'USD' };

export const FUTURES_LOGO: Readonly<Record<string, LogoSource>> = {
  ES: SP_DJI,
  MES: SP_DJI,
  YM: SP_DJI,
  NQ: NASDAQ,
  MNQ: NASDAQ,
  RTY: FTSE_RUSSELL,
  CL: { glyph: 'wti' },
  NG: { glyph: 'natgas' },
  GC: { glyph: 'gold' },
  SI: { glyph: 'silver' },
  HG: { glyph: 'copper' },
  ZB: { flag: 'USD' },
  ZN: { flag: 'USD' },
  ZF: { flag: 'USD' },
  ZC: { glyph: 'corn' },
  ZS: { glyph: 'soybeans' },
  ZW: { glyph: 'wheat' },
  '6E': { flag: 'EUR' },
  '6J': { flag: 'JPY' },
  '6B': { flag: 'GBP' },
  BTC: { coin: 'BTC' },
  ETH: { coin: 'ETH' },
};

export const INDEX_LOGO: Readonly<Record<string, LogoSource>> = {
  SPX: SP_DJI,
  DJI: SP_DJI,
  NDX: NASDAQ,
  COMP: NASDAQ,
  RUT: FTSE_RUSSELL,
  VIX: CBOE,
};

const FX_METAL: Readonly<Record<string, GlyphId>> = {
  XAU: 'gold',
  XAG: 'silver',
  XPT: 'platinum',
  XPD: 'palladium',
};

export function dataLogos(clientId: string) {
  const { equityLogoUrl, sourceUrl } = symbolLogos(clientId, flagUrl);

  function dataLogo(
    cls: MarketDataAssetClass,
    ticker: string,
  ): string | undefined {
    const t = ticker.trim().toUpperCase();
    switch (cls) {
      case 'stock':
      case 'etf':
        return equityLogoUrl(t);
      case 'forex': {
        const metal = FX_METAL[t.slice(0, 3)];
        if (metal) return glyphUrl(metal);
        return /^[A-Z]{6}$/.test(t)
          ? pairUrl(t.slice(0, 3), t.slice(3))
          : undefined;
      }
      case 'futures': {
        const root = /^([A-Z0-9]{1,4})1!$/.exec(t)?.[1];
        const src = root ? FUTURES_LOGO[root] : undefined;
        return src ? sourceUrl(src) : undefined;
      }
      case 'index': {
        const src = INDEX_LOGO[t];
        return src ? sourceUrl(src) : undefined;
      }
    }
  }

  return { dataLogoUrl: dataLogo };
}

export const { dataLogoUrl } = dataLogos(BRANDFETCH_CLIENT_ID);
