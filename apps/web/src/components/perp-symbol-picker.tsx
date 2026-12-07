import {
  displaySymbol,
  type ExchangeId,
  type PerpContract,
} from '@hoko/schemas';
import {
  Command,
  CommandInput,
  CommandItem,
  CommandList,
  cn,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@hoko/ui';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ChevronDown, Star } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useDebounced } from '@/hooks/use-debounced';
import { useMediaQuery } from '@/hooks/use-media-query';
import { t } from '@/i18n';
import { tNodes } from '@/i18n/trans';
import { api, queryInit } from '@/lib/api';
import { coinName } from '@/lib/coin-names';
import { marketEnvOf } from '@/lib/market-live';
import { fmtCompactUsd, fmtPct } from '@/lib/perp-format';
import { fmtPrice } from '@/lib/price-format';
import { usePerpWatchlist, useTogglePerpWatch } from '@/lib/user-preferences';
import { useSymbolSearchRequest } from '@/lib/vela/symbol-search-request';

export function usePerpContracts(
  exchange: string | undefined,
  simulated: boolean | undefined,
  query: string,
) {
  return useQuery({
    queryKey: ['perp-contracts', exchange, marketEnvOf(simulated), query],
    queryFn: async ({ signal }) => {
      const res = await api.perps.contracts.$get(
        {
          query: {
            exchange: exchange as 'okx',
            q: query || undefined,
            simulated: simulated ? 'true' : 'false',
          },
        },
        queryInit(signal),
      );
      if (!res.ok) throw new Error((await res.json()).error);
      return res.json();
    },
    enabled: exchange !== undefined && simulated !== undefined,
    staleTime: 10_000,
    refetchInterval: 20_000,
    retry: false,
    placeholderData: keepPreviousData,
  });
}

export function useWatchedContracts(
  exchange: string | undefined,
  simulated: boolean | undefined,
  symbols: string[],
  enabled: boolean,
  refetchInterval = 20_000,
) {
  const key = symbols.join(',');
  return useQuery({
    queryKey: ['perp-contracts-picked', exchange, marketEnvOf(simulated), key],
    queryFn: async ({ signal }) => {
      const res = await api.perps.contracts.$get(
        {
          query: {
            exchange: exchange as 'okx',
            symbols: key,
            simulated: simulated ? 'true' : 'false',
          },
        },
        queryInit(signal),
      );
      if (!res.ok) throw new Error((await res.json()).error);
      return res.json();
    },
    enabled:
      enabled &&
      key !== '' &&
      exchange !== undefined &&
      simulated !== undefined,
    staleTime: 10_000,
    refetchInterval,
    retry: false,
    placeholderData: keepPreviousData,
  });
}

function matchesQuery(row: { symbol: string; base: string }, q: string) {
  if (q === '') return true;
  return row.base.includes(q) || displaySymbol(row.symbol).includes(q);
}

function StarButton({
  symbol,
  starred,
  onToggle,
}: {
  symbol: string;
  starred: boolean;
  onToggle: () => void;
}) {
  const name = displaySymbol(symbol);
  return (
    <button
      type='button'
      aria-pressed={starred}
      aria-label={
        starred
          ? t('perp-remove-v0-from-watchlist', { v0: name })
          : t('perp-add-v0-watchlist', { v0: name })
      }
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        e.preventDefault();
        onToggle();
      }}
      className={cn(
        '-my-1.5 flex shrink-0 items-center self-stretch px-1.5 transition-colors',
        starred ? 'text-warning' : 'text-faint hover:text-muted-foreground',
      )}
    >
      <Star size={14} className={starred ? 'fill-current' : undefined} />
    </button>
  );
}

function ContractRowBody({
  row,
  starred,
  onToggle,
}: {
  row: PerpContract;
  starred: boolean;
  onToggle: () => void;
}) {
  const up = Number(row.change24hPct) >= 0;
  return (
    <>
      <span className='flex min-w-0 flex-col leading-tight'>
        <span className='truncate'>
          {tNodes('perp-v0-perp', { v0: displaySymbol(row.symbol) })}
        </span>
        <span className='truncate font-normal text-[10px] text-faint'>
          {[coinName(row.base), fmtCompactUsd(row.turnover24h)]
            .filter(Boolean)
            .join(' · ')}
        </span>
      </span>
      <span className='ml-auto flex shrink-0 flex-col items-end text-[11px] leading-tight'>
        <span className='text-muted-foreground'>
          {fmtPrice(row.last, row.tickSize)}
        </span>
        <span className={up ? 'text-up' : 'text-down'}>
          {fmtPct(row.change24hPct)}
        </span>
      </span>
      <StarButton symbol={row.symbol} starred={starred} onToggle={onToggle} />
    </>
  );
}

export function PerpSymbolPicker({
  exchange,
  simulated,
  symbol,
  onSelect,
  searchShortcut = false,
}: {
  exchange: ExchangeId | undefined;
  simulated: boolean | undefined;
  symbol: string;
  onSelect: (symbol: string) => void;
  searchShortcut?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<'watch' | 'all'>('all');
  const coarse = useMediaQuery('(pointer: coarse)');
  const debouncedQuery = useDebounced(query.trim(), 250);
  const upperQuery = debouncedQuery.toUpperCase();

  const watchlistQ = usePerpWatchlist();
  const watched = watchlistQ.data?.symbols ?? [];
  const watchedSet = useMemo(() => new Set(watched), [watched]);
  const toggleWatch = useTogglePerpWatch();

  const contractsQ = usePerpContracts(exchange, simulated, debouncedQuery);
  const watchedQ = useWatchedContracts(exchange, simulated, watched, open);

  const close = () => {
    setOpen(false);
    setQuery('');
  };

  const openPicker = () => {
    setTab('all');
    setOpen(true);
  };

  useSymbolSearchRequest(openPicker, searchShortcut);

  const toggle = (sym: string) =>
    toggleWatch.mutate({ symbol: sym, starred: !watchedSet.has(sym) });

  const allRows = contractsQ.data ?? [];
  const watchedRows = (watchedQ.data ?? []).filter((r) =>
    matchesQuery(r, upperQuery),
  );
  const watchedPending = watched.length > 0 && watchedQ.isPending;
  const allUnlistedHere =
    watched.length > 0 &&
    !watchedPending &&
    !watchedQ.error &&
    (watchedQ.data ?? []).length === 0;

  const tabs: { key: 'watch' | 'all'; label: string }[] = [
    { key: 'watch', label: t('perp-watchlist') },
    { key: 'all', label: t('perp-all-contracts') },
  ];

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) openPicker();
        else close();
      }}
    >
      <PopoverTrigger asChild>
        <button
          type='button'
          aria-label={t('perp-pick-contract')}
          className='tap-h flex items-center gap-1 font-bold font-mono text-[13px] outline-none md:gap-1.5 md:text-[15px]'
        >
          {displaySymbol(symbol)}
          <span className='hidden sm:inline'>{t('order-perp')}</span>
          <ChevronDown size={14} className='text-muted-foreground' />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align='start'
        className='w-72 p-0'
        onOpenAutoFocus={(event) => {
          if (!coarse) return;
          event.preventDefault();
          (event.currentTarget as HTMLElement | null)?.focus({
            preventScroll: true,
          });
        }}
      >
        <Command
          shouldFilter={false}
          disablePointerSelection={coarse}
          tabIndex={coarse ? undefined : -1}
        >
          <CommandInput
            placeholder={t('perp-search-coin-e-g-btc-nvda')}
            value={query}
            onValueChange={setQuery}
          />
          <div className='flex gap-1 border-border border-b px-2 py-1.5 text-[11px]'>
            {tabs.map((item) => (
              <button
                key={item.key}
                type='button'
                onClick={() => setTab(item.key)}
                className={cn(
                  'tap-h shrink-0 rounded-md px-2.5 py-1 transition-colors',
                  tab === item.key
                    ? 'bg-secondary font-semibold text-foreground'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {item.label}
              </button>
            ))}
          </div>
          <CommandList>
            {tab === 'all' ? (
              <>
                {allRows.length === 0 ? (
                  <div className='py-5 text-center text-muted-foreground text-xs'>
                    {contractsQ.isPending
                      ? t('perp-loading-contracts')
                      : contractsQ.error
                        ? t('shell-unavailable-right-now')
                        : t('perp-no-matching-contract')}
                  </div>
                ) : null}
                {allRows.map((c) => (
                  <CommandItem
                    key={c.symbol}
                    value={c.symbol}
                    onSelect={() => {
                      onSelect(c.symbol);
                      close();
                    }}
                    className={cn(
                      'gap-3 font-mono',
                      c.symbol === symbol && 'font-semibold text-primary',
                    )}
                  >
                    <ContractRowBody
                      row={c}
                      starred={watchedSet.has(c.symbol)}
                      onToggle={() => toggle(c.symbol)}
                    />
                  </CommandItem>
                ))}
              </>
            ) : (
              <>
                {watched.length === 0 ? (
                  <div className='px-3 py-5 text-center text-muted-foreground text-xs'>
                    {t('perp-star-contract-keep-here')}
                  </div>
                ) : null}
                {watchedRows.map((c) => (
                  <CommandItem
                    key={c.symbol}
                    value={c.symbol}
                    onSelect={() => {
                      onSelect(c.symbol);
                      close();
                    }}
                    className={cn(
                      'gap-3 font-mono',
                      c.symbol === symbol && 'font-semibold text-primary',
                    )}
                  >
                    <ContractRowBody
                      row={c}
                      starred
                      onToggle={() => toggle(c.symbol)}
                    />
                  </CommandItem>
                ))}
                {watched.length > 0 &&
                watchedRows.length === 0 &&
                !watchedPending ? (
                  <div className='px-3 py-5 text-center text-muted-foreground text-xs'>
                    {watchedQ.error ? (
                      t('shell-unavailable-right-now')
                    ) : allUnlistedHere ? (
                      t('perp-none-watchlist-contracts-listed-exchange')
                    ) : (
                      <>
                        {t('perp-no-match-watchlist')}{' '}
                        <button
                          type='button'
                          className='underline underline-offset-2'
                          onClick={() => setTab('all')}
                        >
                          {t('perp-search-all-contracts')}
                        </button>
                      </>
                    )}
                  </div>
                ) : null}
              </>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
