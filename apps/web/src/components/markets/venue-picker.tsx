import {
  Command,
  CommandInput,
  CommandItem,
  CommandList,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@hoko/ui';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown } from 'lucide-react';
import { useMemo, useState } from 'react';
import { t } from '@/i18n';
import { useSymbolSearchRequest } from '@/lib/vela/symbol-search-request';

export interface VenueSymbolSource {
  listSymbols?(): Promise<
    readonly { ticker: string; description?: string; type?: string }[]
  >;
}

const MAX_ROWS = 200;

const LEADERS = ['BTC', 'ETH', 'SOL', 'XRP', 'DOGE', 'BNB', 'HYPE'];

export function venueBase(ticker: string): string {
  const t1 = ticker.includes(':')
    ? (ticker.split(':').pop() ?? ticker)
    : ticker;
  return t1.replace(/\.P$/, '').replace(/(USDT|USDC|USD)$/, '') || t1;
}

export function venuePerps(
  rows: readonly { ticker: string; description?: string; type?: string }[],
): { ticker: string; description?: string }[] {
  const perps = rows.filter((r) => r.type === 'futures');
  const rank = (r: { ticker: string }) => {
    const i = LEADERS.indexOf(venueBase(r.ticker));
    return i === -1 ? LEADERS.length : i;
  };
  return [...perps].sort((a, b) => rank(a) - rank(b));
}

export function VenueSymbolPicker({
  venue,
  source,
  ticker,
  onSelect,
  searchShortcut = false,
}: {
  venue: string;
  source: VenueSymbolSource | undefined;
  ticker: string;
  onSelect: (ticker: string) => void;
  searchShortcut?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  useSymbolSearchRequest(() => setOpen(true), searchShortcut);
  const listQ = useQuery({
    queryKey: ['markets-venue-symbols', venue],
    queryFn: async () => venuePerps((await source?.listSymbols?.()) ?? []),
    enabled: open && source !== undefined,
    staleTime: 10 * 60_000,
    retry: 1,
  });
  const rows = useMemo(() => {
    const q = query.trim().toUpperCase();
    const all = listQ.data ?? [];
    const hit = q
      ? all.filter(
          (r) =>
            r.ticker.toUpperCase().includes(q) ||
            (r.description ?? '').toUpperCase().includes(q),
        )
      : all;
    return hit.slice(0, MAX_ROWS);
  }, [listQ.data, query]);

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery('');
      }}
    >
      <PopoverTrigger asChild>
        <button
          type='button'
          aria-label={t('perp-pick-contract')}
          className='flex items-center gap-1 font-bold font-mono text-[13px] outline-none'
        >
          {ticker}
          <ChevronDown size={14} className='text-muted-foreground' />
        </button>
      </PopoverTrigger>
      <PopoverContent align='start' className='w-72 p-0'>
        <Command shouldFilter={false}>
          <CommandInput
            placeholder={t('perp-search-coin-e-g-btc-nvda')}
            value={query}
            onValueChange={setQuery}
          />
          <CommandList>
            {listQ.isError ? (
              <div className='px-3 py-4 text-center text-muted-foreground text-xs'>
                {t('markets-venue-list-failed')}
              </div>
            ) : listQ.isPending ? (
              <div className='px-3 py-4 text-center text-muted-foreground text-xs'>
                {t('shell-loading')}
              </div>
            ) : rows.length === 0 ? (
              <div className='px-3 py-4 text-center text-muted-foreground text-xs'>
                {t('markets-venue-no-match')}
              </div>
            ) : (
              rows.map((r) => (
                <CommandItem
                  key={r.ticker}
                  value={r.ticker}
                  onSelect={() => {
                    setOpen(false);
                    setQuery('');
                    if (r.ticker !== ticker) onSelect(r.ticker);
                  }}
                  className='flex items-center justify-between gap-2'
                >
                  <span className='font-mono text-xs'>{r.ticker}</span>
                  <span className='truncate text-[11px] text-muted-foreground'>
                    {r.description}
                  </span>
                </CommandItem>
              ))
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
