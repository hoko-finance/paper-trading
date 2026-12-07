import { displaySymbol, type PerpContract } from '@hoko/schemas';
import {
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@hoko/ui';
import {
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useNavigate } from 'react-router-dom';
import { useWatchedContracts } from '@/components/perp-symbol-picker';
import { useMediaQuery } from '@/hooks/use-media-query';
import { t } from '@/i18n';
import { fmtPct } from '@/lib/perp-format';
import { usePerpExchange, usePerpSimulated } from '@/lib/perp-orders';
import { usePerpSymbolBridge } from '@/lib/perp-symbol-bridge';
import { fmtPrice } from '@/lib/price-format';
import {
  CHIP_GAP_PX,
  chipAction,
  dropIndex,
  fitChipCount,
  mergeSubsetOrder,
  moveToFront,
  STRIP_QUOTE_POLL_MS,
  sameOrder,
} from '@/lib/statusbar-watchlist';
import {
  usePerpWatchlist,
  useReorderPerpWatchlist,
  useTogglePerpWatch,
} from '@/lib/user-preferences';
import type { PerpCarryState } from '@/pages/perps';

export function StatusBarWatchlist() {
  const desktop = useMediaQuery('(min-width: 768px)');
  const watchQ = usePerpWatchlist();
  const watched = useMemo(() => watchQ.data?.symbols ?? [], [watchQ.data]);
  const exchange = usePerpExchange();
  const simulated = usePerpSimulated(exchange);
  const quotesQ = useWatchedContracts(
    exchange,
    simulated,
    watched,
    desktop,
    STRIP_QUOTE_POLL_MS,
  );
  const rows = useMemo(() => {
    const bySymbol = new Map((quotesQ.data ?? []).map((r) => [r.symbol, r]));
    return watched.flatMap((s) => {
      const r = bySymbol.get(s);
      return r ? [r] : [];
    });
  }, [quotesQ.data, watched]);

  const pageSymbol = usePerpSymbolBridge((s) => s.symbol);
  const navigate = useNavigate();
  const toggle = useTogglePerpWatch();
  const reorder = useReorderPerpWatchlist();

  const openContract = (symbol: string) => {
    const action = chipAction(pageSymbol, symbol);
    if (action === 'switch') usePerpSymbolBridge.getState().select?.(symbol);
    else if (action === 'navigate') {
      void navigate('/perps', {
        state: { symbol } satisfies PerpCarryState,
      });
    }
  };

  const saveListedOrder = (listedOrder: string[]) => {
    const next = mergeSubsetOrder(watched, listedOrder);
    if (!sameOrder(next, watched)) reorder.mutate(next);
  };

  if (!desktop || watchQ.isPending || watchQ.isError) return null;
  if (watched.length === 0) {
    return <Hint text={t('shell-watchlist-strip-empty')} />;
  }
  if (rows.length === 0) {
    return quotesQ.isSuccess && !quotesQ.isPlaceholderData ? (
      <Hint text={t('perp-none-watchlist-contracts-listed-exchange')} />
    ) : null;
  }
  return (
    <Strip
      rows={rows}
      current={pageSymbol}
      onOpen={openContract}
      onReorder={saveListedOrder}
      onMoveToFront={(s) => {
        const next = moveToFront(watched, s);
        if (!sameOrder(next, watched)) reorder.mutate(next);
      }}
      onRemove={(s) => toggle.mutate({ symbol: s, starred: false })}
    />
  );
}

function Hint({ text }: { text: string }) {
  return <span className='truncate px-1.5 text-faint'>{text}</span>;
}

interface StripProps {
  rows: PerpContract[];
  current: string | null;
  onOpen: (symbol: string) => void;
  onReorder: (listedOrder: string[]) => void;
  onMoveToFront: (symbol: string) => void;
  onRemove: (symbol: string) => void;
}

function Strip({
  rows,
  current,
  onOpen,
  onReorder,
  onMoveToFront,
  onRemove,
}: StripProps) {
  const bySymbol = useMemo(
    () => new Map(rows.map((r) => [r.symbol, r])),
    [rows],
  );
  const symbols = useMemo(() => rows.map((r) => r.symbol), [rows]);

  const slotRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState(symbols.length);
  const [, setResized] = useState(0);
  useEffect(() => {
    const el = slotRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setResized((n) => n + 1));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useLayoutEffect(() => {
    const box = measureRef.current;
    const slot = slotRef.current;
    if (!box || !slot) return;
    const kids = [...box.children] as HTMLElement[];
    const more = kids.pop();
    const widths = kids.map((k) => k.getBoundingClientRect().width);
    const moreW = more?.getBoundingClientRect().width ?? 0;
    setFit(fitChipCount(widths, slot.getBoundingClientRect().width, moreW));
  });

  const stripDrag = useDragReorder('x', onReorder);
  const listDrag = useDragReorder('y', onReorder);
  const shown = stripDrag.drag ? stripDrag.drag.order : symbols.slice(0, fit);
  const hiddenCount = symbols.length - shown.length;

  const [menu, setMenu] = useState<{
    symbol: string;
    x: number;
    y: number;
  } | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const openMenu = (e: ReactMouseEvent, symbol: string) => {
    e.preventDefault();
    setMenu({ symbol, x: e.clientX, y: e.clientY });
    setMenuOpen(true);
  };

  const listOrder = listDrag.drag?.order ?? symbols;
  const [moreOpen, setMoreOpen] = useState(false);

  return (
    <div
      ref={slotRef}
      role='toolbar'
      aria-label={t('perp-watchlist')}
      className='relative flex h-full min-w-0 flex-1 items-center overflow-clip'
    >
      <div
        aria-hidden
        className='pointer-events-none invisible absolute inset-0 overflow-hidden'
      >
        <div ref={measureRef} className='flex w-max items-center'>
          {rows.map((r) => (
            <ChipBody key={r.symbol} row={r} active={r.symbol === current} />
          ))}
          <MoreBody n={symbols.length} />
        </div>
      </div>

      <div className='flex min-w-0 items-center' style={{ gap: CHIP_GAP_PX }}>
        {shown.map((s) => {
          const row = bySymbol.get(s);
          if (!row) return null;
          return (
            <Tooltip key={s} tapToOpen={false}>
              <TooltipTrigger asChild>
                <button
                  ref={stripDrag.register(s)}
                  type='button'
                  aria-label={`${displaySymbol(s)} ${fmtPct(row.change24hPct)}`}
                  aria-current={s === current ? 'true' : undefined}
                  onPointerDown={(e) => stripDrag.onPointerDown(e, s, shown)}
                  onClick={() => {
                    if (!stripDrag.consumeClick()) onOpen(s);
                  }}
                  onContextMenu={(e) => openMenu(e, s)}
                  className={cn(
                    'shrink-0 select-none rounded transition-colors hover:bg-accent',
                    stripDrag.drag?.symbol === s && 'bg-accent opacity-60',
                  )}
                >
                  <ChipBody row={row} active={s === current} />
                </button>
              </TooltipTrigger>
              <TooltipContent side='top' className='font-mono text-xs'>
                {displaySymbol(s)} · {t('perp-last-price')}{' '}
                {fmtPrice(row.last, row.tickSize)}
              </TooltipContent>
            </Tooltip>
          );
        })}
        {hiddenCount > 0 && (
          <Popover open={moreOpen} onOpenChange={setMoreOpen}>
            <PopoverTrigger asChild>
              <button
                type='button'
                aria-label={t('shell-watchlist-strip-more', {
                  n: hiddenCount,
                })}
                className='shrink-0 rounded transition-colors hover:bg-accent hover:text-foreground'
              >
                <MoreBody n={hiddenCount} />
              </button>
            </PopoverTrigger>
            <PopoverContent
              side='top'
              align='end'
              collisionPadding={12}
              className='w-64 p-1 text-xs'
            >
              <div className='pointer-fine:block hidden px-2 pt-1 pb-1.5 text-[11px] text-faint'>
                {t('shell-watchlist-strip-hint')}
              </div>
              <div className='flex max-h-80 flex-col overflow-y-auto'>
                {listOrder.map((s) => {
                  const row = bySymbol.get(s);
                  if (!row) return null;
                  return (
                    <button
                      key={s}
                      ref={listDrag.register(s)}
                      type='button'
                      onPointerDown={(e) =>
                        listDrag.onPointerDown(e, s, listOrder)
                      }
                      onClick={() => {
                        if (listDrag.consumeClick()) return;
                        onOpen(s);
                        setMoreOpen(false);
                      }}
                      onContextMenu={(e) => openMenu(e, s)}
                      className={cn(
                        'flex select-none items-center gap-2 rounded px-2 py-1.5 text-left font-mono transition-colors hover:bg-accent',
                        s === current && 'font-semibold text-primary',
                        listDrag.drag?.symbol === s && 'bg-accent opacity-60',
                      )}
                    >
                      <span className='min-w-0 flex-1 truncate'>
                        {displaySymbol(s)}
                      </span>
                      <span className='text-muted-foreground'>
                        {fmtPrice(row.last, row.tickSize)}
                      </span>
                      <span
                        className={cn(
                          'w-16 text-right',
                          Number(row.change24hPct) >= 0
                            ? 'text-up'
                            : 'text-down',
                        )}
                      >
                        {fmtPct(row.change24hPct)}
                      </span>
                    </button>
                  );
                })}
              </div>
            </PopoverContent>
          </Popover>
        )}
      </div>

      <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen} modal={false}>
        <DropdownMenuTrigger asChild>
          <span
            aria-hidden
            tabIndex={-1}
            className='pointer-events-none fixed size-0'
            style={{ left: menu?.x ?? 0, top: menu?.y ?? 0 }}
          />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          side='top'
          align='start'
          className='min-w-36 text-xs'
        >
          {menu && (
            <>
              <DropdownMenuItem
                disabled={symbols[0] === menu.symbol}
                onSelect={() => onMoveToFront(menu.symbol)}
              >
                {t('shell-watchlist-move-to-front')}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => onRemove(menu.symbol)}>
                {t('shell-watchlist-remove')}
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

function ChipBody({ row, active }: { row: PerpContract; active: boolean }) {
  const up = Number(row.change24hPct) >= 0;
  const name = row.quote === 'USDT' ? row.base : displaySymbol(row.symbol);
  return (
    <span
      className={cn(
        'flex h-5 items-center gap-1 whitespace-nowrap px-1.5 font-mono',
        active ? 'font-semibold text-foreground' : 'text-muted-foreground',
      )}
    >
      {active && <span className='size-1 shrink-0 rounded-full bg-primary' />}
      <span>{name}</span>
      <span className={up ? 'text-up' : 'text-down'}>
        {fmtPct(row.change24hPct)}
      </span>
    </span>
  );
}

function MoreBody({ n }: { n: number }) {
  return (
    <span className='flex h-5 items-center whitespace-nowrap px-1.5 font-mono'>
      +{n}
    </span>
  );
}

function useDragReorder(axis: 'x' | 'y', onDrop: (order: string[]) => void) {
  const [drag, setDrag] = useState<{
    symbol: string;
    order: string[];
  } | null>(null);
  const els = useRef(new Map<string, HTMLElement>());
  const swallowClick = useRef(false);
  const onDropRef = useRef(onDrop);
  onDropRef.current = onDrop;
  const cleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => cleanupRef.current?.(), []);

  const register = useCallback(
    (symbol: string) => (el: HTMLElement | null) => {
      if (el) els.current.set(symbol, el);
      else els.current.delete(symbol);
    },
    [],
  );

  const onPointerDown = (
    e: ReactPointerEvent,
    symbol: string,
    items: string[],
  ) => {
    if (e.button !== 0 || e.pointerType !== 'mouse') return;
    cleanupRef.current?.();
    const { pointerId, clientX: x0, clientY: y0 } = e;
    const others = items.filter((s) => s !== symbol);
    const mids = others.map((s) => {
      const r = els.current.get(s)?.getBoundingClientRect();
      if (!r) return Number.POSITIVE_INFINITY;
      return axis === 'x' ? r.left + r.width / 2 : r.top + r.height / 2;
    });
    let active = false;
    let order = items;

    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      let started = false;
      if (!active) {
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 4) return;
        active = true;
        started = true;
      }
      const next = [...others];
      next.splice(
        dropIndex(mids, axis === 'x' ? ev.clientX : ev.clientY),
        0,
        symbol,
      );
      if (started || !sameOrder(next, order)) {
        order = next;
        setDrag({ symbol, order: next });
      }
    };
    const finish = (commit: boolean) => {
      cleanup();
      if (!active) return;
      swallowClick.current = true;
      setTimeout(() => {
        swallowClick.current = false;
      }, 0);
      setDrag(null);
      if (commit && !sameOrder(order, items)) onDropRef.current(order);
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId === pointerId) finish(true);
    };
    const cancel = () => finish(false);
    const key = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') finish(false);
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('keydown', key);
      cleanupRef.current = null;
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('keydown', key);
    cleanupRef.current = cleanup;
  };

  return {
    drag,
    register,
    onPointerDown,
    consumeClick: () => swallowClick.current,
  };
}
