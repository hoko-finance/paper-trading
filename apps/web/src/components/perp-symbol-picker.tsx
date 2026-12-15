import { displaySymbol, type ExchangeId } from '@hoko/schemas';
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
import {
  keepPreviousData,
  queryOptions,
  useQuery,
} from '@tanstack/react-query';
import { ChevronDown, Plus } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { useDebounced } from '@/hooks/use-debounced';
import { useMediaQuery } from '@/hooks/use-media-query';
import { t } from '@/i18n';
import { api, queryInit } from '@/lib/api';
import { marketEnvOf } from '@/lib/market-live';
import {
  useCreateWatchGroup,
  useDeleteWatchGroup,
  useMovePerpWatch,
  usePerpWatchlist,
  useRenameWatchGroup,
  useReorderWatchGroups,
  useTogglePerpWatch,
} from '@/lib/user-preferences';
import { useSymbolSearchRequest } from '@/lib/vela/symbol-search-request';
import { EMPTY_WATCHLIST } from '@/lib/watchlist-groups';
import { ContractRowBody } from './perp-contract-row';
import {
  AddToGroupStar,
  useLastWatchGroup,
  type WatchEditing,
  WatchlistGroups,
} from './watchlist-groups';

export function usePerpContracts(
  exchange: string | undefined,
  simulated: boolean | undefined,
  query: string,
) {
  return useQuery(perpContractsQuery(exchange, simulated, query));
}

export function perpContractsQuery(
  exchange: string | undefined,
  simulated: boolean | undefined,
  query: string,
) {
  return queryOptions({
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
  return useQuery(
    watchedContractsQuery(
      exchange,
      simulated,
      symbols,
      enabled,
      refetchInterval,
    ),
  );
}

export function watchedContractsQuery(
  exchange: string | undefined,
  simulated: boolean | undefined,
  symbols: readonly string[],
  enabled: boolean,
  refetchInterval = 20_000,
) {
  const key = symbols.join(',');
  return queryOptions({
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
  const watchlist = watchlistQ.data ?? EMPTY_WATCHLIST;
  const watched = watchlist.symbols;
  const watchedSet = useMemo(() => new Set(watched), [watched]);
  const toggleWatch = useTogglePerpWatch();
  const moveWatch = useMovePerpWatch();
  const createGroup = useCreateWatchGroup();
  const renameGroup = useRenameWatchGroup();
  const deleteGroup = useDeleteWatchGroup();
  const reorderGroups = useReorderWatchGroups();
  const [lastGroup, setLastGroup] = useLastWatchGroup();
  const [editing, setEditing] = useState<WatchEditing>(null);
  const [dragging, setDragging] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const focusName = useRef<(() => void) | null>(null);
  const handFocus = (e: Event) => {
    e.preventDefault();
    setTimeout(() => focusName.current?.(), 0);
  };

  const contractsQ = usePerpContracts(exchange, simulated, debouncedQuery);
  const watchedQ = useWatchedContracts(exchange, simulated, watched, open);

  const close = () => {
    setOpen(false);
    setQuery('');
    setEditing(null);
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
    { key: 'all', label: t('perp-all-contracts') },
    { key: 'watch', label: t('perp-watchlist') },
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
        onEscapeKeyDown={(event) => {
          if (editing === null) return;
          event.preventDefault();
          setEditing(null);
        }}
        onFocusOutside={(event) => event.preventDefault()}
      >
        <Command
          shouldFilter={false}
          disablePointerSelection={coarse || dragging}
          tabIndex={coarse ? undefined : -1}
        >
          <CommandInput
            placeholder={t('perp-search-coin-e-g-btc-nvda')}
            value={query}
            onValueChange={setQuery}
          />
          <div className='flex items-center gap-1 border-border border-b px-2 py-1.5 text-[11px]'>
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
            {tab === 'watch' ? (
              <button
                type='button'
                onClick={() => setEditing({ kind: 'new' })}
                className='tap-h ml-auto flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground'
              >
                <Plus size={12} /> {t('perp-new-group')}
              </button>
            ) : null}
          </div>
          <CommandList
            ref={listRef}
            className={cn(
              dragging &&
                '[&_[cmdk-item][data-selected=true]:not([data-watch-lifted])]:bg-transparent',
            )}
          >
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
                      starSlot={
                        !watchedSet.has(c.symbol) &&
                        watchlist.groups.length > 0 ? (
                          <AddToGroupStar
                            name={displaySymbol(c.symbol)}
                            groups={watchlist.groups}
                            lastGroup={lastGroup}
                            onMenuClosed={handFocus}
                            onPick={(groupId) => {
                              setLastGroup(groupId);
                              toggleWatch.mutate({
                                symbol: c.symbol,
                                starred: true,
                                groupId,
                              });
                            }}
                            onNewGroup={() => {
                              setTab('watch');
                              setEditing({ kind: 'new', symbol: c.symbol });
                            }}
                          />
                        ) : undefined
                      }
                    />
                  </CommandItem>
                ))}
              </>
            ) : (
              <>
                {watched.length === 0 &&
                watchlist.groups.length === 0 &&
                editing === null ? (
                  <div className='px-3 py-5 text-center text-muted-foreground text-xs'>
                    {t('perp-star-contract-keep-here')}
                  </div>
                ) : null}
                {watched.length > 0 ||
                watchlist.groups.length > 0 ||
                editing !== null ? (
                  <WatchlistGroups
                    watchlist={watchlist}
                    rows={watchedQ.data ?? []}
                    query={upperQuery}
                    current={symbol}
                    touch={coarse}
                    listRef={listRef}
                    editing={editing}
                    setEditing={setEditing}
                    focusName={focusName}
                    onMenuClosed={handFocus}
                    onSelect={(sym) => {
                      onSelect(sym);
                      close();
                    }}
                    onToggle={toggle}
                    onDraggingChange={setDragging}
                    onCreate={(name, sym) =>
                      createGroup.mutate({ name, symbol: sym })
                    }
                    onRename={(id, name) => renameGroup.mutate({ id, name })}
                    onDelete={(id) => deleteGroup.mutate(id)}
                    onReorderGroups={(ids) => reorderGroups.mutate(ids)}
                    onMove={(m) => moveWatch.mutate(m)}
                  />
                ) : null}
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
