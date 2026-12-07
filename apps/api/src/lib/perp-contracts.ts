import type { InstrumentMeta, PerpContract, Ticker } from '@hoko/schemas';
import { displaySymbol, perpSymbol } from '@hoko/schemas';

export const PERP_CONTRACT_TOP_N = 20;

export const PERP_CONTRACT_MAX_MATCHES = 30;

function turnoverOf(t: Ticker): number {
  const v = Number(t.volume24h) * Number(t.last);
  return Number.isFinite(v) && v > 0 ? v : 0;
}

export function rankPerpContracts(
  tickers: Ticker[],
  instruments: InstrumentMeta[],
): PerpContract[] {
  const metaBySymbol = new Map(
    instruments
      .filter((i) => i.ref.marketType === 'perp')
      .map((i) => [i.ref.symbol, i]),
  );

  return tickers
    .flatMap((t) => {
      const meta = metaBySymbol.get(t.ref.symbol);
      if (meta?.status !== 'live' || meta.perp?.inverse !== false) return [];
      if (!(Number(t.last) > 0)) return [];
      if (!perpSymbol.safeParse(t.ref.symbol).success) return [];
      return [
        {
          symbol: t.ref.symbol,
          base: meta.base,
          quote: meta.quote,
          tickSize: meta.tickSize,
          last: t.last,
          change24hPct: t.change24hPct,
          turnover24h: String(Math.round(turnoverOf(t))),
        },
      ];
    })
    .sort(
      (a, b) =>
        Number(b.turnover24h) - Number(a.turnover24h) ||
        a.symbol.localeCompare(b.symbol),
    );
}

function matchRank(c: PerpContract, q: string): number {
  const flat = displaySymbol(c.symbol);
  if (c.base === q) return 0;
  if (c.base.startsWith(q)) return 1;
  if (flat.startsWith(q)) return 2;
  if (flat.includes(q)) return 3;
  return -1;
}

export function searchPerpContracts(
  contracts: PerpContract[],
  query: string,
  limit: number,
): PerpContract[] {
  const q = query.trim().toUpperCase();
  if (q === '') return contracts.slice(0, limit);
  return contracts
    .flatMap((c) => {
      const rank = matchRank(c, q);
      return rank < 0 ? [] : [{ c, rank }];
    })
    .sort((a, b) => a.rank - b.rank)
    .slice(0, limit)
    .map((m) => m.c);
}

export function pickPerpContracts(
  contracts: PerpContract[],
  symbols: string[],
): PerpContract[] {
  const bySymbol = new Map(contracts.map((c) => [c.symbol, c]));
  return symbols.flatMap((s) => {
    const hit = bySymbol.get(s);
    return hit ? [hit] : [];
  });
}
