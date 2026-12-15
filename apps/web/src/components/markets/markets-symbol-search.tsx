import { sessionSpecOfBase } from '@hoko/market-hours';
import {
  type ExchangeId,
  MARKET_DATA_ASSET_CLASSES,
  MARKET_DATA_COVERAGE,
  type MarketDataAssetClass,
  type MarketDataSettings,
  type MarketDataSymbolRow,
  marketDataClassBlock,
  type PerpContract,
  perpSymbol,
  tickerEntitled,
} from '@hoko/schemas';
import { useQueries } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useDebounced } from '@/hooks/use-debounced';
import { HOST, type HostSurface } from '@/host-edition';
import { t } from '@/i18n';
import { api, queryInit } from '@/lib/api';
import { coinName, isTradFiBase } from '@/lib/coin-names';
import { useMarketDataSettings } from '@/lib/market-data';
import { dataLogoUrl } from '@/lib/markets/data-logos';
import { DATA_VENUE_OF, isDataVenue } from '@/lib/markets/data-venues';
import { marketsTicker } from '@/lib/markets/ticker';
import { isTradFiUnderlying } from '@/lib/perp-qty-unit';
import { fmtPrice } from '@/lib/price-format';
import { baseLogoUrl, venueLogoUrl } from '@/lib/symbol-logo';
import { usePerpWatchlist, useTogglePerpWatch } from '@/lib/user-preferences';
import { chordFromEvent, HOKO_KEY, isMacPlatform } from '@/lib/vela/chart-keys';
import { marketStatusAt } from '@/lib/vela/market-badge';
import type { ShortcutOverrides } from '@/lib/vela/shortcut-overrides';
import { useSymbolSearchRequest } from '@/lib/vela/symbol-search-request';
import { EMPTY_WATCHLIST, type Watchlist } from '@/lib/watchlist-groups';
import { useUiStore } from '@/stores/ui';
import {
  perpContractsQuery,
  watchedContractsQuery,
} from '../perp-symbol-picker';
import { useLastWatchGroup } from '../watchlist-groups';
import { MarketsSymbolButton } from './markets-topbar-controls';
import {
  type LockedCategory,
  type SessionState,
  SYMBOL_CATEGORIES,
  type SymbolCategory,
  type SymbolKind,
  type SymbolSearchDetail,
  SymbolSearchDialog,
  type SymbolSearchRow,
} from './symbol-search-dialog';
import { type VenueSymbolSource, venueBase } from './venue-picker';

export function rowIdOf(venue: string, symbol: string): string {
  return `${venue}:${symbol}`;
}

export function targetOfRowId(
  id: string,
): { venue: string; symbol: string } | null {
  const i = id.indexOf(':');
  if (i <= 0 || i === id.length - 1) return null;
  return { venue: id.slice(0, i), symbol: id.slice(i + 1) };
}

export function baseOfRow(row: Pick<SymbolSearchRow, 'id'>): string {
  const target = targetOfRowId(row.id);
  if (!target) return '';
  const { symbol } = target;
  return /-PERP$/.test(symbol)
    ? (symbol.split('-')[0] ?? symbol)
    : venueBase(symbol);
}

export function watchSymbolOf(row: SymbolSearchRow): string | undefined {
  const target = targetOfRowId(row.id);
  if (!target) return undefined;
  if (/-PERP$/.test(target.symbol)) return target.symbol;
  if (row.kind !== 'perp') return undefined;
  if (/\.P$/.test(target.symbol) && !/USDT\.P$/.test(target.symbol))
    return undefined;
  const sym = `${baseOfRow(row).toUpperCase()}-USDT-PERP`;
  return perpSymbol.safeParse(sym).success ? sym : undefined;
}

export function contractRow(venue: string, c: PerpContract): SymbolSearchRow {
  const change = Number(c.change24hPct);
  return {
    id: rowIdOf(venue, c.symbol),
    ticker: marketsTicker(venue, c.symbol),
    name: coinName(c.base),
    venue,
    category: 'crypto',
    kind: 'perp',
    icon: baseLogoUrl(c.base),
    price: fmtPrice(c.last, c.tickSize),
    ...(Number.isFinite(change) ? { changePct: change } : {}),
  };
}

export function venueRow(
  venue: string,
  r: { ticker: string; description?: string; type?: string },
): SymbolSearchRow | null {
  const perp = r.type === 'futures';
  if (!perp && !(r.type === 'crypto' && /\/\s*USDT$/.test(r.description ?? '')))
    return null;
  const base = venueBase(r.ticker);
  return {
    id: rowIdOf(venue, r.ticker),
    ticker: marketsTicker(venue, r.ticker),
    name: coinName(base) ?? r.description,
    venue,
    category: 'crypto',
    kind: perp ? 'perp' : 'spot',
    icon: venueLogoUrl(r.ticker),
  };
}

const DATA_KIND: Record<MarketDataAssetClass, SymbolKind> = {
  stock: 'stock',
  etf: 'etf',
  forex: 'fx',
  futures: 'future',
  index: 'index',
};

const DATA_LISTING_FALLBACK: Record<MarketDataAssetClass, string> = {
  stock: 'US',
  etf: 'US',
  forex: 'FOREX',
  futures: 'CME',
  index: 'INDEX',
};

export function dataRow(
  cls: MarketDataAssetClass,
  r: MarketDataSymbolRow,
  refused = false,
): SymbolSearchRow {
  return {
    id: rowIdOf(DATA_VENUE_OF[cls], r.ticker),
    ticker: r.ticker,
    name: r.description,
    venue: r.prefix ?? DATA_LISTING_FALLBACK[cls],
    category: cls,
    kind: DATA_KIND[cls],
    icon: dataLogoUrl(cls, r.ticker),
    ...(refused ? { unavailable: t('markets-search-plan-lacks-row') } : {}),
  };
}

export function listingLabel(venue: string): string | undefined {
  if (venue === 'FOREX') return t('market-data-class-forex');
  if (venue === 'INDEX') return t('market-data-class-index');
  return undefined;
}

const LEADERS = ['BTC', 'ETH', 'SOL', 'XRP', 'DOGE', 'BNB', 'HYPE'];

export function rankVenueRows(rows: SymbolSearchRow[]): SymbolSearchRow[] {
  const rank = (r: SymbolSearchRow) => {
    const i = LEADERS.indexOf(baseOfRow(r).toUpperCase());
    return (i === -1 ? LEADERS.length : i) * 2 + (r.kind === 'perp' ? 0 : 1);
  };
  return rows
    .map((r, i) => ({ r, i, k: rank(r) }))
    .sort((a, b) => a.k - b.k || a.i - b.i)
    .map((x) => x.r);
}

export function interleave<T>(lists: readonly (readonly T[])[]): T[] {
  const out: T[] = [];
  const n = Math.max(0, ...lists.map((l) => l.length));
  for (let i = 0; i < n; i++)
    for (const l of lists) {
      const x = l[i];
      if (x !== undefined) out.push(x);
    }
  return out;
}

export function withWatchlist(
  rows: readonly SymbolSearchRow[],
  watchlist: Watchlist,
  activeVenue: string,
  order: readonly string[],
): SymbolSearchRow[] {
  const groupName = new Map(watchlist.groups.map((g) => [g.id, g.name]));
  const starred = new Set(watchlist.symbols);
  const byKey = new Map<string, SymbolSearchRow[]>();
  const marked = rows.map((r) => {
    const key = watchSymbolOf(r);
    if (key === undefined || !starred.has(key)) return r;
    const m = { ...r, watched: true };
    const list = byKey.get(key) ?? [];
    list.push(m);
    byKey.set(key, list);
    return m;
  });
  const venueRank = (v: string) =>
    v === activeVenue ? -1 : order.indexOf(v) === -1 ? 99 : order.indexOf(v);
  const picked = new Map<string, SymbolSearchRow>();
  const front: SymbolSearchRow[] = [];
  for (const item of watchlist.items) {
    const cands = byKey.get(item.symbol);
    if (!cands || cands.length === 0) continue;
    const best = [...cands].sort(
      (a, b) =>
        venueRank(a.venue) - venueRank(b.venue) ||
        (a.kind === 'perp' ? 0 : 1) - (b.kind === 'perp' ? 0 : 1),
    )[0];
    if (!best || picked.has(best.id)) continue;
    const listed = {
      ...best,
      watchGroup:
        item.groupId === null ? '' : (groupName.get(item.groupId) ?? ''),
    };
    picked.set(best.id, listed);
    front.push(listed);
  }
  return [...front, ...marked.filter((r) => !picked.has(r.id))];
}

const VENUE_FIATS: ReadonlySet<string> = new Set([
  'EUR',
  'GBP',
  'JPY',
  'AUD',
  'CAD',
  'CHF',
]);

export function underlyingFamily(
  row: SymbolSearchRow,
): 'tradfi' | 'fx' | 'crypto' {
  const base = baseOfRow(row).toUpperCase();
  if (row.category !== 'crypto') {
    if (row.category === 'forex' && !isTradFiBase(base)) return 'fx';
    return 'tradfi';
  }
  if (VENUE_FIATS.has(base)) return 'fx';
  const symbol = targetOfRowId(row.id)?.symbol ?? '';
  if (symbol.includes(':') || isTradFiBase(base)) return 'tradfi';
  return 'crypto';
}

export function alternativesOf(
  row: SymbolSearchRow,
  rows: readonly SymbolSearchRow[],
): SymbolSearchRow[] {
  const base = baseOfRow(row).toUpperCase();
  if (base === '') return [];
  const family = underlyingFamily(row);
  const seen = new Set<string>([row.id]);
  const out: SymbolSearchRow[] = [];
  for (const r of rows) {
    if (seen.has(r.id) || baseOfRow(r).toUpperCase() !== base) continue;
    if (underlyingFamily(r) !== family) continue;
    seen.add(r.id);
    out.push(r);
  }
  return out;
}

const STATUS_STATE: Record<ReturnType<typeof marketStatusAt>, SessionState> = {
  open: 'regular',
  pre: 'pre',
  post: 'post',
  overnight: 'overnight',
  extended: 'extended',
  closed: 'closed',
  holiday: 'closed',
};

export function sessionOfRow(
  row: SymbolSearchRow,
  now: number,
): Pick<SymbolSearchDetail, 'session' | 'underlyingSession'> {
  const target = targetOfRowId(row.id);
  if (target && isDataVenue(target.venue)) {
    if (row.kind !== 'stock' && row.kind !== 'etf') return {};
    const spec = sessionSpecOfBase(target.symbol);
    return spec ? { session: STATUS_STATE[marketStatusAt(spec, now)] } : {};
  }
  const base = baseOfRow(row);
  if (!isTradFiUnderlying({ assetClass: undefined, base }))
    return { session: 'always' };
  const spec = sessionSpecOfBase(base);
  if (!spec) return {};
  return {
    session: STATUS_STATE[marketStatusAt(spec, now)],
    underlyingSession: true,
  };
}

export function symbolSearchChords(
  overrides: ShortcutOverrides,
): readonly string[] {
  return overrides[HOKO_KEY.symbolSearch] ?? ['mod+k'];
}

function inEditable(target: EventTarget | null): boolean {
  const el = target as Partial<Pick<Element, 'closest'>> | null;
  return (
    typeof el?.closest === 'function' &&
    el.closest('input, textarea, select, [contenteditable="true"]') !== null
  );
}

export function isPageSymbolSearchKey(
  ev: Pick<
    KeyboardEvent,
    | 'key'
    | 'code'
    | 'altKey'
    | 'ctrlKey'
    | 'metaKey'
    | 'shiftKey'
    | 'repeat'
    | 'defaultPrevented'
    | 'target'
  >,
  chords: readonly string[],
  mac: boolean,
): boolean {
  if (ev.repeat || ev.defaultPrevented || inEditable(ev.target)) return false;
  const chord = chordFromEvent(ev, mac);
  return chord !== null && chords.includes(chord);
}

export function marketDataSearchSurface(
  keys: boolean,
  settings: MarketDataSettings | undefined,
): {
  dataClasses: MarketDataAssetClass[];
  lockedCategories: Partial<Record<MarketDataAssetClass, LockedCategory>>;
  categories: readonly SymbolCategory[];
} {
  if (!keys) {
    return { dataClasses: [], lockedCategories: {}, categories: ['crypto'] };
  }
  const block = (c: MarketDataAssetClass) =>
    settings ? marketDataClassBlock(c, settings) : 'no_key';
  const dataClasses = MARKET_DATA_ASSET_CLASSES.filter(
    (c) => settings !== undefined && block(c) === null,
  );
  const configured = new Set(
    (settings?.providers ?? [])
      .filter((p) => p.configured)
      .map((p) => p.provider),
  );
  const nameOf = (p: string) => (p === 'alpaca' ? 'Alpaca' : 'Massive');
  const lockedCategories: Partial<
    Record<MarketDataAssetClass, LockedCategory>
  > = settings
    ? Object.fromEntries(
        MARKET_DATA_ASSET_CLASSES.filter((c) => !dataClasses.includes(c)).map(
          (c) => {
            const reason = block(c) === 'plan' ? 'plan' : 'no_key';
            const providers = MARKET_DATA_COVERAGE[c].filter(
              (p) => reason === 'no_key' || configured.has(p),
            );
            return [c, { provider: providers.map(nameOf).join(' / '), reason }];
          },
        ),
      )
    : {};
  return { dataClasses, lockedCategories, categories: SYMBOL_CATEGORIES };
}

export function MarketsSymbolSearch({
  active,
  ownVenues,
  extraVenues,
  venueName,
  sourceOf,
  onPick,
  onClosed,
  host = HOST,
}: {
  active: { exchange: string; symbol: string };
  ownVenues: readonly ExchangeId[];
  extraVenues: readonly ExchangeId[];
  venueName: (venue: string) => string;
  sourceOf: (venue: ExchangeId) => VenueSymbolSource | undefined;
  onPick: (venue: string, symbol: string) => void;
  onClosed?: () => void;
  host?: Pick<HostSurface, 'marketDataKeys'>;
}) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const debounced = useDebounced(query.trim(), 250);
  useSymbolSearchRequest(() => setOpen(true));
  const overrides = useUiStore((st) => st.perpShortcutOverrides);
  useEffect(() => {
    const chords = symbolSearchChords(overrides);
    if (chords.length === 0) return;
    const mac = isMacPlatform();
    const onKey = (ev: KeyboardEvent) => {
      if (!isPageSymbolSearchKey(ev, chords, mac)) return;
      ev.preventDefault();
      setOpen(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [overrides]);

  const watchlistQ = usePerpWatchlist();
  const watchlist = watchlistQ.data ?? EMPTY_WATCHLIST;
  const toggleWatch = useTogglePerpWatch();
  const [lastGroup] = useLastWatchGroup();

  const contractQs = useQueries({
    queries: ownVenues.map((ex) => ({
      ...perpContractsQuery(ex, false, debounced),
      enabled: open,
    })),
  });
  const watchedQs = useQueries({
    queries: ownVenues.map((ex) =>
      watchedContractsQuery(ex, false, watchlist.symbols, open),
    ),
  });
  const venueQs = useQueries({
    queries: extraVenues.map((ex) => ({
      queryKey: ['markets-search-venue-symbols', ex],
      queryFn: async () => {
        const src = sourceOf(ex);
        if (!src?.listSymbols) throw new Error('no source');
        return src.listSymbols();
      },
      enabled: open && sourceOf(ex) !== undefined,
      staleTime: 10 * 60_000,
      retry: 1,
    })),
  });

  const settingsQ = useMarketDataSettings(open && host.marketDataKeys);
  const settings =
    settingsQ.data ??
    (settingsQ.isError ? { providers: [], routing: {} } : undefined);
  const { dataClasses, lockedCategories, categories } = marketDataSearchSurface(
    host.marketDataKeys,
    settings,
  );
  const dataQs = useQueries({
    queries: dataClasses.map((cls) => ({
      queryKey: ['markets-search-data-symbols', cls, debounced],
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const res = await api['market-data'].symbols.$get(
          { query: { class: cls, ...(debounced ? { q: debounced } : {}) } },
          queryInit(signal),
        );
        if (!res.ok) throw new Error(`market-data symbols ${res.status}`);
        return res.json();
      },
      enabled: open,
      staleTime: 5 * 60_000,
      retry: false,
    })),
  });
  const dataRows = dataClasses.flatMap((cls, i) => {
    const answer = dataQs[i]?.data;
    const plan = settings?.providers.find(
      (p) => p.provider === answer?.source,
    )?.entitlements;
    return (answer?.symbols ?? []).map((r) =>
      dataRow(cls, r, tickerEntitled(plan, cls, r.ticker) === false),
    );
  });
  const listingVenues = [...new Set(dataRows.map((r) => r.venue))];

  const order = useMemo(
    () => [...ownVenues, ...extraVenues] as string[],
    [ownVenues, extraVenues],
  );
  const ownLists = ownVenues.map((ex, i) => {
    const rows = [
      ...(watchedQs[i]?.data ?? []),
      ...(contractQs[i]?.data ?? []),
    ].map((c) => contractRow(ex, c));
    return rows;
  });
  const extraLists = extraVenues.map((ex, i) =>
    rankVenueRows(
      (venueQs[i]?.data ?? [])
        .map((r) => venueRow(ex, r))
        .filter((r): r is SymbolSearchRow => r !== null),
    ),
  );
  const merged = [...interleave([...ownLists, ...extraLists]), ...dataRows];
  const seen = new Set<string>();
  const unique = merged.filter((r) => {
    if (seen.has(r.id)) return false;
    seen.add(r.id);
    return true;
  });
  const rows = withWatchlist(unique, watchlist, active.exchange, order);

  const loading =
    contractQs.some((q) => q.isPending && q.fetchStatus !== 'idle') ||
    venueQs.some((q) => q.isPending && q.fetchStatus !== 'idle') ||
    dataQs.some((q) => q.isPending && q.fetchStatus !== 'idle');
  const failed = [
    ...ownVenues.filter((_, i) => contractQs[i]?.isError).map(venueName),
    ...extraVenues.filter((_, i) => venueQs[i]?.isError).map(venueName),
    ...dataClasses
      .filter((_, i) => dataQs[i]?.isError)
      .map((c) => venueName(DATA_VENUE_OF[c])),
  ];

  return (
    <>
      <MarketsSymbolButton
        ticker={marketsTicker(active.exchange, active.symbol)}
        venueLabel={venueName(active.exchange)}
        onClick={() => setOpen(true)}
      />
      <SymbolSearchDialog
        open={open}
        onOpenChange={setOpen}
        {...(onClosed ? { onClosed } : {})}
        rows={rows}
        venues={[
          ...order.map((v) => ({ id: v, label: venueName(v) })),
          ...listingVenues.map((v) => ({ id: v, label: listingLabel(v) ?? v })),
        ]}
        current={rowIdOf(active.exchange, active.symbol)}
        onSelect={(row) => {
          const target = targetOfRowId(row.id);
          if (target) onPick(target.venue, target.symbol);
        }}
        detailOf={(row) => ({
          ...sessionOfRow(row, Date.now()),
          alternatives: alternativesOf(row, rows),
        })}
        lockedCategories={lockedCategories}
        categories={categories}
        onOpenKeySettings={() => void navigate('/settings')}
        onToggleWatch={(row) => {
          const symbol = watchSymbolOf(row);
          if (symbol === undefined) return;
          const starred = !watchlist.symbols.includes(symbol);
          const groupId =
            starred &&
            lastGroup &&
            watchlist.groups.some((g) => g.id === lastGroup)
              ? lastGroup
              : undefined;
          toggleWatch.mutate({
            symbol,
            starred,
            ...(groupId ? { groupId } : {}),
          });
        }}
        canWatch={(row) => watchSymbolOf(row) !== undefined}
        onQueryChange={setQuery}
        loading={loading}
        notice={
          failed.length > 0
            ? t('markets-search-venue-failed', {
                venues: failed.join(', '),
              })
            : undefined
        }
      />
    </>
  );
}
