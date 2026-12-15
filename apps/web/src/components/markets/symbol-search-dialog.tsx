import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  cn,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@hoko/ui';
import { KeyRound, Star } from 'lucide-react';
import { type KeyboardEvent, type ReactNode, useMemo, useState } from 'react';
import { useMediaQuery } from '@/hooks/use-media-query';
import type { MessageKey } from '@/i18n';
import { t } from '@/i18n';

export const SYMBOL_CATEGORIES = [
  'stock',
  'etf',
  'crypto',
  'futures',
  'forex',
  'index',
] as const;
export type SymbolCategory = (typeof SYMBOL_CATEGORIES)[number];
export type SymbolSearchTab = 'all' | SymbolCategory;
const TABS: readonly SymbolSearchTab[] = ['all', ...SYMBOL_CATEGORIES];

const TAB_LABEL = {
  all: 'markets-search-tab-all',
  stock: 'markets-search-tab-stock',
  etf: 'markets-search-tab-etf',
  crypto: 'markets-search-tab-crypto',
  futures: 'markets-search-tab-futures',
  forex: 'markets-search-tab-forex',
  index: 'markets-search-tab-index',
} as const satisfies Record<SymbolSearchTab, MessageKey>;

export type SymbolKind =
  | 'perp'
  | 'spot'
  | 'stock'
  | 'etf'
  | 'future'
  | 'fx'
  | 'index';
const KIND_LABEL = {
  perp: 'markets-search-kind-perp',
  spot: 'markets-search-kind-spot',
  stock: 'markets-search-kind-stock',
  etf: 'markets-search-kind-etf',
  future: 'markets-search-kind-future',
  fx: 'markets-search-kind-fx',
  index: 'markets-search-kind-index',
} as const satisfies Record<SymbolKind, MessageKey>;

export type SessionState =
  | 'pre'
  | 'regular'
  | 'post'
  | 'overnight'
  | 'extended'
  | 'closed'
  | 'always';
const SESSION_LABEL = {
  pre: 'markets-search-session-pre',
  regular: 'markets-search-session-regular',
  post: 'markets-search-session-post',
  overnight: 'markets-search-session-overnight',
  extended: 'markets-search-session-extended',
  closed: 'markets-search-session-closed',
  always: 'markets-search-session-always',
} as const satisfies Record<SessionState, MessageKey>;
const SESSION_TONE: Record<SessionState, string> = {
  pre: 'bg-orange-500',
  regular: 'bg-up',
  post: 'bg-sky-500',
  overnight: 'bg-violet-500',
  extended: 'bg-sky-500',
  closed: 'bg-muted-foreground',
  always: 'bg-up',
};

export interface SymbolSearchRow {
  id: string;
  ticker: string;
  name?: string;
  venue: string;
  category: SymbolCategory;
  kind: SymbolKind;
  icon?: string;
  watched?: boolean;
  watchGroup?: string;
  price?: string;
  changePct?: number;
  unavailable?: string;
}

export interface SymbolSearchDetail {
  session?: SessionState;
  underlyingSession?: boolean;
  alternatives?: readonly SymbolSearchRow[];
}

export interface SymbolSearchVenue {
  id: string;
  label: string;
}

export interface LockedCategory {
  provider: string;
  reason?: 'no_key' | 'plan';
}

const ALL_VENUES = '__all__';
const MAX_ROWS = 100;

export function rowMatches(row: SymbolSearchRow, query: string): boolean {
  const q = query.trim().toUpperCase();
  if (q === '') return true;
  return (
    row.ticker.toUpperCase().includes(q) ||
    (row.name ?? '').toUpperCase().includes(q)
  );
}

function matchRank(row: SymbolSearchRow, q: string): number {
  const tk = row.ticker.toUpperCase();
  if (q === '') return 0;
  if (tk === q) return 0;
  if (tk.startsWith(q)) return 1;
  return 2;
}

export function cycleTab(
  tab: SymbolSearchTab,
  back: boolean,
  tabs: readonly SymbolSearchTab[] = TABS,
): SymbolSearchTab {
  const i = tabs.indexOf(tab);
  const n = tabs.length;
  return tabs[(i + (back ? n - 1 : 1)) % n] ?? 'all';
}

export interface SymbolSearchProps {
  rows: readonly SymbolSearchRow[];
  venues: readonly SymbolSearchVenue[];
  current?: string;
  onSelect: (row: SymbolSearchRow) => void;
  detailOf?: (row: SymbolSearchRow) => SymbolSearchDetail | undefined;
  lockedCategories?: Partial<Record<SymbolCategory, LockedCategory>>;
  categories?: readonly SymbolCategory[];
  onOpenKeySettings?: () => void;
  onToggleWatch?: (row: SymbolSearchRow) => void;
  canWatch?: (row: SymbolSearchRow) => boolean;
  venueLabelOf?: (venue: string) => string;
  onQueryChange?: (query: string) => void;
  loading?: boolean;
  notice?: string;
}

export function SymbolSearchDialog({
  open,
  onOpenChange,
  onClosed,
  ...panel
}: SymbolSearchProps & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onClosed?: () => void;
}) {
  const coarse = useMediaQuery('(pointer: coarse)');
  const close = () => {
    onOpenChange(false);
    panel.onQueryChange?.('');
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) onOpenChange(true);
        else close();
      }}
    >
      <DialogContent
        showCloseButton={false}
        className={cn(
          'flex flex-col gap-0 overflow-hidden p-0',
          'h-[100svh] max-h-none w-screen max-w-none rounded-none border-0',
          'md:h-[min(640px,85svh)] md:w-[min(880px,calc(100vw-2rem))] md:max-w-none md:rounded-lg md:border',
        )}
        onOpenAutoFocus={(e) => {
          if (coarse) e.preventDefault();
        }}
        onCloseAutoFocus={(e) => {
          if (!onClosed) return;
          e.preventDefault();
          onClosed();
        }}
      >
        <DialogTitle className='sr-only'>
          {t('markets-search-title')}
        </DialogTitle>
        <DialogDescription className='sr-only'>
          {t('markets-search-keys-hint')}
        </DialogDescription>
        <SymbolSearchPanel {...panel} onClose={close} />
      </DialogContent>
    </Dialog>
  );
}

export function SymbolSearchPanel({
  rows,
  venues,
  current,
  onSelect,
  detailOf,
  lockedCategories = {},
  categories = SYMBOL_CATEGORIES,
  onOpenKeySettings,
  onToggleWatch,
  canWatch,
  venueLabelOf,
  onQueryChange,
  loading = false,
  notice,
  onClose,
}: SymbolSearchProps & { onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<SymbolSearchTab>('all');
  const tabs: readonly SymbolSearchTab[] = ['all', ...categories];
  const [venue, setVenue] = useState(ALL_VENUES);
  const [highlighted, setHighlighted] = useState('');
  const coarse = useMediaQuery('(pointer: coarse)');
  const wide = useMediaQuery('(min-width: 768px)');

  const labelOf = (v: string) =>
    venueLabelOf?.(v) ?? venues.find((x) => x.id === v)?.label ?? v;

  const filtered = useMemo(() => {
    const q = query.trim().toUpperCase();
    return rows
      .filter(
        (r) =>
          (tab === 'all' || r.category === tab) &&
          (venue === ALL_VENUES || r.venue === venue) &&
          rowMatches(r, q),
      )
      .map((r, i) => ({ r, i }))
      .sort((a, b) => matchRank(a.r, q) - matchRank(b.r, q) || a.i - b.i)
      .map(({ r }) => r);
  }, [rows, tab, venue, query]);

  const sections = useMemo(() => {
    if (query.trim() !== '')
      return [
        {
          key: 'hits',
          heading: undefined as string | undefined,
          rows: filtered,
        },
      ];
    const groups = new Map<string, SymbolSearchRow[]>();
    const rest: SymbolSearchRow[] = [];
    for (const r of filtered) {
      if (r.watchGroup === undefined) {
        rest.push(r);
        continue;
      }
      const g = r.watchGroup;
      const list = groups.get(g) ?? [];
      list.push(r);
      groups.set(g, list);
    }
    return [
      ...[...groups].map(([g, list]) => ({
        key: `watch:${g}`,
        heading: g
          ? t('markets-search-watch-group', { group: g })
          : t('markets-search-watchlist'),
        rows: list,
      })),
      {
        key: 'rest',
        heading: groups.size > 0 ? t('markets-search-popular') : undefined,
        rows: rest,
      },
    ];
  }, [filtered, query]);

  const visible = sections.flatMap((s) => s.rows.slice(0, MAX_ROWS));
  const active =
    visible.find((r) => r.id === highlighted) ??
    visible.find((r) => r.id === current) ??
    visible[0];
  const locked = tab === 'all' ? undefined : lockedCategories[tab];
  const lockedInAll =
    tab === 'all'
      ? SYMBOL_CATEGORIES.filter((c) => {
          const l = lockedCategories[c];
          return l !== undefined && l.reason !== 'plan';
        })
      : [];

  const close = onClose;
  const pick = (row: SymbolSearchRow) => {
    close();
    if (row.id !== current) onSelect(row);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Tab' || e.altKey || e.metaKey || e.ctrlKey) return;
    e.preventDefault();
    setTab((tb) => cycleTab(tb, e.shiftKey, tabs));
    setHighlighted('');
  };

  return (
    <>
      <Command
        shouldFilter={false}
        loop
        value={active?.id ?? ''}
        onValueChange={setHighlighted}
        onKeyDown={onKeyDown}
        disablePointerSelection={coarse}
        className='min-h-0 flex-1 rounded-none'
      >
        <div className='flex items-center gap-2 pr-2 [&>[data-slot=command-input-wrapper]]:flex-1 [&>[data-slot=command-input-wrapper]]:border-b-0'>
          <CommandInput
            placeholder={t('markets-search-placeholder')}
            value={query}
            onValueChange={(v) => {
              setQuery(v);
              onQueryChange?.(v);
              setHighlighted('');
            }}
            className='h-11 text-sm'
          />
          <button
            type='button'
            onClick={close}
            className='shrink-0 rounded-md px-2 py-1 text-muted-foreground text-xs hover:bg-secondary hover:text-foreground md:hidden'
          >
            {t('markets-search-cancel')}
          </button>
        </div>
        <div className='flex items-center gap-2 border-border border-y px-2 py-1.5'>
          <div className='scrollbar-none flex min-w-0 flex-1 items-center gap-1 overflow-x-auto text-[11px]'>
            {tabs.map((item) => (
              <button
                key={item}
                type='button'
                tabIndex={-1}
                onClick={() => {
                  setTab(item);
                  setHighlighted('');
                }}
                className={cn(
                  'tap-h shrink-0 rounded-md px-2.5 py-1 transition-colors',
                  tab === item
                    ? 'bg-secondary font-semibold text-foreground'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {t(TAB_LABEL[item])}
              </button>
            ))}
          </div>
          <Select value={venue} onValueChange={setVenue}>
            <SelectTrigger
              aria-label={t('markets-search-venue')}
              tabIndex={-1}
              className='h-7 pointer-coarse:min-h-7 w-auto shrink-0 gap-1 px-2 py-0 text-xs md:min-w-32'
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent align='end'>
              <SelectItem value={ALL_VENUES} className='text-xs'>
                {t('markets-search-all-venues')}
              </SelectItem>
              {venues.map((v) => (
                <SelectItem key={v.id} value={v.id} className='text-xs'>
                  {v.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className='flex min-h-0 flex-1'>
          <CommandList
            className={cn(
              'max-h-none min-h-0 flex-1',
              wide && !locked && 'border-border border-r',
            )}
          >
            {locked ? (
              <KeyPlaceholder
                category={tab as SymbolCategory}
                provider={locked.provider}
                reason={locked.reason ?? 'no_key'}
                onOpenKeySettings={
                  onOpenKeySettings
                    ? () => {
                        close();
                        onOpenKeySettings();
                      }
                    : undefined
                }
              />
            ) : visible.length === 0 ? (
              <div className='px-3 py-8 text-center text-muted-foreground text-xs'>
                {loading ? t('shell-loading') : t('markets-search-no-match')}
              </div>
            ) : (
              sections.map((s) =>
                s.rows.length === 0 ? null : (
                  <CommandGroup key={s.key} heading={s.heading}>
                    {s.rows.slice(0, MAX_ROWS).map((r) => (
                      <CommandItem
                        key={r.id}
                        value={r.id}
                        disabled={r.unavailable !== undefined}
                        onSelect={() => pick(r)}
                        className={cn(
                          'gap-2.5 py-2',
                          r.id === current && 'text-primary',
                        )}
                      >
                        <SymbolRowBody
                          row={r}
                          venueLabel={labelOf(r.venue)}
                          showQuote={!wide}
                          onToggleWatch={
                            onToggleWatch && (canWatch?.(r) ?? true)
                              ? () => onToggleWatch(r)
                              : undefined
                          }
                        />
                      </CommandItem>
                    ))}
                  </CommandGroup>
                ),
              )
            )}
            {notice && !locked ? (
              <div className='px-3 py-2 text-center text-[11px] text-muted-foreground'>
                {notice}
              </div>
            ) : null}
            {lockedInAll.length > 0 && !locked ? (
              <LockedHint
                categories={lockedInAll}
                onTab={(c) => {
                  setTab(c);
                  setHighlighted('');
                }}
              />
            ) : null}
          </CommandList>
          {wide && !locked ? (
            <aside className='scrollbar-styled w-72 shrink-0 overflow-y-auto'>
              {active ? (
                <DetailPane
                  row={active}
                  venueLabel={labelOf(active.venue)}
                  detail={detailOf?.(active)}
                  labelOf={labelOf}
                  current={current}
                  onPick={pick}
                />
              ) : null}
            </aside>
          ) : null}
        </div>
      </Command>
      {coarse ? null : (
        <div className='flex shrink-0 items-center gap-4 border-border border-t px-3 py-2 text-[11px] text-muted-foreground'>
          <KeyHint keys={['↑', '↓']} label={t('markets-search-key-move')} />
          <KeyHint keys={['↵']} label={t('markets-search-key-open')} />
          <KeyHint keys={['Tab']} label={t('markets-search-key-tab')} />
          <KeyHint keys={['Esc']} label={t('markets-search-key-close')} />
        </div>
      )}
    </>
  );
}

function KeyHint({ keys, label }: { keys: string[]; label: string }) {
  return (
    <span className='flex items-center gap-1'>
      {keys.map((k) => (
        <kbd
          key={k}
          className='rounded border border-border bg-secondary px-1 font-mono text-[10px] text-foreground'
        >
          {k}
        </kbd>
      ))}
      <span>{label}</span>
    </span>
  );
}

export function initialsOf(ticker: string): string {
  const bare = ticker.includes(':') ? (ticker.split(':').pop() ?? '') : ticker;
  return (
    bare
      .replace(/[^A-Za-z0-9]/g, '')
      .slice(0, 2)
      .toUpperCase() || '?'
  );
}

const BADGE_TONES = [
  'bg-sky-500/20 text-sky-300',
  'bg-violet-500/20 text-violet-300',
  'bg-amber-500/20 text-amber-300',
  'bg-emerald-500/20 text-emerald-300',
  'bg-rose-500/20 text-rose-300',
  'bg-cyan-500/20 text-cyan-300',
];

function badgeTone(ticker: string): string {
  let h = 0;
  for (const ch of ticker) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return BADGE_TONES[h % BADGE_TONES.length] ?? BADGE_TONES[0] ?? '';
}

export function SymbolIcon({
  row,
  size = 24,
}: {
  row: Pick<SymbolSearchRow, 'ticker' | 'icon'>;
  size?: number;
}) {
  const [failedSrc, setFailedSrc] = useState<string>();
  const box = { width: size, height: size };
  if (row.icon && row.icon !== failedSrc) {
    return (
      <img
        src={row.icon}
        alt=''
        style={box}
        className='hoko-logo-plate shrink-0 rounded-full'
        onError={() => setFailedSrc(row.icon)}
      />
    );
  }
  return (
    <span
      aria-hidden
      style={{ ...box, fontSize: Math.round(size * 0.38) }}
      className={cn(
        'flex shrink-0 items-center justify-center rounded-full font-semibold',
        badgeTone(row.ticker),
      )}
    >
      {initialsOf(row.ticker)}
    </span>
  );
}

function SymbolRowBody({
  row,
  venueLabel,
  showQuote,
  onToggleWatch,
}: {
  row: SymbolSearchRow;
  venueLabel: string;
  showQuote: boolean;
  onToggleWatch?: () => void;
}) {
  return (
    <>
      <SymbolIcon row={row} />
      <span className='flex min-w-0 flex-1 flex-col leading-tight md:w-32 md:flex-none'>
        <span className='truncate font-mono font-semibold text-[13px]'>
          {row.ticker}
        </span>
        {showQuote ? (
          <span className='truncate text-[10px] text-faint'>
            {[venueLabel, t(KIND_LABEL[row.kind]), row.name]
              .filter(Boolean)
              .join(' · ')}
          </span>
        ) : null}
      </span>
      {showQuote ? null : (
        <span className='min-w-0 flex-1 truncate text-muted-foreground text-xs'>
          {row.name}
        </span>
      )}
      {row.unavailable ? (
        <span className='shrink-0 rounded border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground'>
          {row.unavailable}
        </span>
      ) : null}
      <span className='ml-auto flex shrink-0 flex-col items-end text-[11px] leading-tight'>
        {showQuote && row.price ? (
          <>
            <span className='text-muted-foreground'>{row.price}</span>
            <ChangeText pct={row.changePct} />
          </>
        ) : (
          <>
            <span className='text-muted-foreground'>{venueLabel}</span>
            <span className='text-[10px] text-faint'>
              {t(KIND_LABEL[row.kind])}
            </span>
          </>
        )}
      </span>
      {onToggleWatch ? (
        <WatchStar
          ticker={row.ticker}
          starred={row.watched === true}
          onToggle={onToggleWatch}
        />
      ) : row.watched ? (
        <Star
          size={14}
          aria-label={t('markets-search-watched')}
          className='shrink-0 fill-current text-warning'
        />
      ) : null}
    </>
  );
}

function WatchStar({
  ticker,
  starred,
  onToggle,
}: {
  ticker: string;
  starred: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type='button'
      tabIndex={-1}
      aria-pressed={starred}
      aria-label={
        starred
          ? t('perp-remove-v0-from-watchlist', { v0: ticker })
          : t('perp-add-v0-watchlist', { v0: ticker })
      }
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        e.preventDefault();
        onToggle();
      }}
      className={cn(
        '-my-2 flex shrink-0 items-center self-stretch px-1.5 transition-colors',
        starred ? 'text-warning' : 'text-faint hover:text-muted-foreground',
      )}
    >
      <Star size={14} className={starred ? 'fill-current' : undefined} />
    </button>
  );
}

function ChangeText({ pct }: { pct: number | undefined }) {
  if (pct === undefined || !Number.isFinite(pct)) return null;
  return (
    <span className={pct >= 0 ? 'text-up' : 'text-down'}>
      {pct >= 0 ? '+' : ''}
      {pct.toFixed(2)}%
    </span>
  );
}

function DetailPane({
  row,
  venueLabel,
  detail,
  labelOf,
  current,
  onPick,
}: {
  row: SymbolSearchRow;
  venueLabel: string;
  detail: SymbolSearchDetail | undefined;
  labelOf: (venue: string) => string;
  current?: string;
  onPick: (row: SymbolSearchRow) => void;
}) {
  const alts = detail?.alternatives ?? [];
  return (
    <div className='flex flex-col gap-4 p-4'>
      <div className='flex items-center gap-3'>
        <SymbolIcon row={row} size={36} />
        <div className='min-w-0'>
          <div className='truncate font-mono font-semibold text-sm'>
            {row.ticker}
          </div>
          <div className='truncate text-muted-foreground text-xs'>
            {row.name}
          </div>
        </div>
      </div>
      <div className='flex flex-col gap-1'>
        <div className='flex items-baseline gap-2'>
          <span className='font-mono font-semibold text-xl'>
            {row.price ?? '—'}
          </span>
          <ChangeText pct={row.changePct} />
        </div>
        <div className='text-[11px] text-muted-foreground'>
          {venueLabel} · {t(KIND_LABEL[row.kind])}
        </div>
        {detail?.session ? (
          <div className='flex items-center gap-1.5 text-[11px] text-muted-foreground'>
            <span
              className={cn(
                'size-1.5 rounded-full',
                SESSION_TONE[detail.session],
              )}
            />
            {detail.underlyingSession
              ? t('markets-search-session-underlying', {
                  state: t(SESSION_LABEL[detail.session]),
                })
              : t(SESSION_LABEL[detail.session])}
          </div>
        ) : null}
      </div>
      {alts.length > 0 ? (
        <div className='flex flex-col gap-1'>
          <div className='text-[11px] text-muted-foreground'>
            {t('markets-search-other-ways')}
          </div>
          {alts.map((a) => (
            <button
              key={a.id}
              type='button'
              tabIndex={-1}
              onClick={() => onPick(a)}
              className={cn(
                '-mx-2 flex items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-secondary',
                a.id === current && 'text-primary',
              )}
            >
              <SymbolIcon row={a} size={18} />
              <span className='min-w-0 flex-1 truncate font-mono text-xs'>
                {a.ticker}
              </span>
              <span className='shrink-0 text-[11px] text-muted-foreground'>
                {labelOf(a.venue)} · {t(KIND_LABEL[a.kind])}
              </span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function KeyPlaceholder({
  category,
  provider,
  reason,
  onOpenKeySettings,
}: {
  category: SymbolCategory;
  provider: string;
  reason: 'no_key' | 'plan';
  onOpenKeySettings?: () => void;
}) {
  const vars = { category: t(TAB_LABEL[category]), provider };
  return (
    <div className='flex flex-col items-center gap-3 px-6 py-10 text-center'>
      <KeyRound className='size-6 text-muted-foreground' />
      <div className='text-sm'>
        {reason === 'plan'
          ? t('markets-search-plan-lacks', vars)
          : t('markets-search-needs-key', vars)}
      </div>
      <div className='max-w-sm text-muted-foreground text-xs'>
        {reason === 'plan'
          ? t('markets-search-plan-lacks-why', vars)
          : t('markets-search-needs-key-why')}
      </div>
      {onOpenKeySettings ? (
        <button
          type='button'
          onClick={onOpenKeySettings}
          className='rounded-md border border-border px-3 py-1.5 text-xs hover:bg-secondary'
        >
          {reason === 'plan'
            ? t('markets-search-open-settings')
            : t('markets-search-go-settings')}
        </button>
      ) : null}
    </div>
  );
}

function LockedHint({
  categories,
  onTab,
}: {
  categories: readonly SymbolCategory[];
  onTab: (c: SymbolCategory) => void;
}): ReactNode {
  return (
    <div className='flex flex-wrap items-center justify-center gap-x-1.5 gap-y-1 px-3 py-3 text-[11px] text-muted-foreground'>
      <KeyRound className='size-3' />
      <span>{t('markets-search-more-with-key')}</span>
      {categories.map((c) => (
        <button
          key={c}
          type='button'
          tabIndex={-1}
          onClick={() => onTab(c)}
          className='underline underline-offset-2 hover:text-foreground'
        >
          {t(TAB_LABEL[c])}
        </button>
      ))}
    </div>
  );
}
