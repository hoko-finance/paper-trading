import { cn, Tooltip, TooltipContent, TooltipTrigger } from '@hoko/ui';
import { type LucideIcon, Pin } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { NavLink } from 'react-router-dom';
import { create } from 'zustand';
import { t } from '@/i18n';
import {
  clotheslineLayout,
  DESKTOP_AUTO_HIDE_QUERIES,
  isIpad,
  PIN_GRIP,
  ropePath,
  ropeY,
  TOOL_SIZE,
  type TopBarAutoHideMode,
  topBarAutoHideMode,
} from '@/lib/clothesline';
import { useUiStore } from '@/stores/ui';

export interface ClotheslineItem {
  to: string;
  label: string;
  icon: LucideIcon;
  end: boolean;
}

export interface ClotheslineTool {
  key: string;
  label: string;
  icon: LucideIcon;
  to?: string;
  onSelect?: () => void;
  dot?: boolean;
}

const HEADER_H = 56;
const PIN_SIZE = 28;
const LINE_H = 170;
const OPEN_DELAY_MS = 90;
const CLOSE_DELAY_MS = 280;
const HIT_PAD = 60;
const HINT_MS = 2600;

const TILTS = [-2.2, 1.4, -0.8, 1.9, -1.5, 1.1, -1.8, 1.6];
const AMPS = [11, -9, 12, -10, 9, -11, 10, -8];

function readAutoHideMode(): TopBarAutoHideMode | null {
  const matches = (q: string) => window.matchMedia?.(q).matches;
  return topBarAutoHideMode({
    matches,
    ipad: isIpad(navigator.userAgent, navigator.maxTouchPoints),
  });
}

export function useTopBarAutoHideMode(): TopBarAutoHideMode | null {
  const [mode, setMode] = useState(readAutoHideMode);
  useEffect(() => {
    const lists = DESKTOP_AUTO_HIDE_QUERIES.map((q) => window.matchMedia?.(q));
    const on = () => setMode(readAutoHideMode());
    for (const l of lists) l?.addEventListener('change', on);
    on();
    return () => {
      for (const l of lists) l?.removeEventListener('change', on);
    };
  }, []);
  return mode;
}

const useTopBarForce = create<{
  forced: boolean;
  setForced: (forced: boolean) => void;
}>((set) => ({
  forced: false,
  setForced: (forced) => set({ forced }),
}));

export function useHideTopBarWhile(active: boolean): void {
  const setForced = useTopBarForce((s) => s.setForced);
  useEffect(() => {
    if (!active) return;
    setForced(true);
    return () => setForced(false);
  }, [active, setForced]);
}

export function useTopBarAutoHide(): {
  mode: TopBarAutoHideMode | null;
  enabled: boolean;
  hidden: boolean;
  forced: boolean;
  setHidden: (hidden: boolean) => void;
} {
  const mode = useTopBarAutoHideMode();
  const enabled = mode !== null;
  const stored = useUiStore((s) => s.topBarHidden);
  const setStored = useUiStore((s) => s.setTopBarHidden);
  const forced = useTopBarForce((s) => s.forced);
  const setForced = useTopBarForce((s) => s.setForced);
  const hidden = mode === 'ipad' ? forced : enabled && (stored || forced);
  const setHidden = useCallback(
    (next: boolean) => {
      if (!next) setForced(false);
      setStored(next);
    },
    [setForced, setStored],
  );
  useEffect(() => {
    const root = document.documentElement;
    if (hidden) root.setAttribute('data-topbar-hidden', '');
    else root.removeAttribute('data-topbar-hidden');
    return () => root.removeAttribute('data-topbar-hidden');
  }, [hidden]);
  return { mode, enabled, hidden, forced: enabled && forced, setHidden };
}

function useWindowWidth(): number {
  const [w, setW] = useState(() => window.innerWidth);
  useEffect(() => {
    const on = () => setW(window.innerWidth);
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  return w;
}

export function TopBarPin({ onHide }: { onHide: () => void }) {
  const label = t('shell-hide-top-bar');
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type='button'
          aria-label={label}
          onClick={onHide}
          className='fixed right-3 z-50 grid size-7 place-items-center rounded-full border border-border bg-card text-muted-foreground opacity-90 shadow-md transition-[opacity,color] hover:text-foreground hover:opacity-100'
          style={{ top: HEADER_H - PIN_SIZE / 2 }}
        >
          <Pin size={14} className='rotate-45 fill-current' />
        </button>
      </TooltipTrigger>
      <TooltipContent side='left'>{label}</TooltipContent>
    </Tooltip>
  );
}

export function ClotheslineNav({
  items,
  tools,
  showHint,
  touch = false,
}: {
  items: readonly ClotheslineItem[];
  tools: readonly ClotheslineTool[];
  showHint: boolean;
  touch?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const [hint, setHint] = useState(showHint);
  const openTimer = useRef<number | undefined>(undefined);
  const closeTimer = useRef<number | undefined>(undefined);
  const width = useWindowWidth();
  const ids = useSvgIds();

  const clearTimers = useCallback(() => {
    window.clearTimeout(openTimer.current);
    window.clearTimeout(closeTimer.current);
  }, []);
  useEffect(() => clearTimers, [clearTimers]);

  useEffect(() => {
    if (!showHint) return;
    setHint(true);
    const id = window.setTimeout(() => setHint(false), HINT_MS);
    return () => window.clearTimeout(id);
  }, [showHint]);

  const requestOpen = useCallback(() => {
    window.clearTimeout(closeTimer.current);
    window.clearTimeout(openTimer.current);
    openTimer.current = window.setTimeout(() => {
      setHint(false);
      setOpen(true);
    }, OPEN_DELAY_MS);
  }, []);
  const requestClose = useCallback(() => {
    window.clearTimeout(openTimer.current);
    window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(
      () => setOpen(false),
      CLOSE_DELAY_MS,
    );
  }, []);
  const closeNow = useCallback(() => {
    clearTimers();
    setOpen(false);
  }, [clearTimers]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeNow();
    };
    const onDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node | null)) closeNow();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onDown, true);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onDown, true);
    };
  }, [open, closeNow]);

  const layout = clotheslineLayout(width, items.length, tools.length);

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: hover-reveal; the handle is the keyboard entry point
    <div
      ref={rootRef}
      className='pointer-events-none fixed inset-x-0 top-0 z-50'
      onPointerEnter={(e) => {
        if (e.pointerType === 'mouse') requestOpen();
      }}
      onPointerLeave={(e) => {
        if (e.pointerType === 'mouse') requestClose();
      }}
      onFocus={requestOpen}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null))
          requestClose();
      }}
    >
      <div
        aria-hidden='true'
        className={cn(
          'absolute inset-x-0 top-0 bg-gradient-to-b from-background/90 via-background/55 to-transparent transition-opacity duration-300',
          open ? 'opacity-100' : 'opacity-0',
        )}
        style={{ height: LINE_H + 30 }}
      />

      <svg
        aria-hidden='true'
        className={cn(
          'clothesline-rope absolute inset-x-0 top-0',
          'transition-[transform,opacity] ease-[cubic-bezier(.34,1.56,.64,1)]',
          open
            ? 'translate-y-0 opacity-100 duration-500'
            : '-translate-y-12 opacity-0 duration-200',
        )}
        width={width}
        height={LINE_H}
      >
        <Rope d={ropePath(width)} width={width} ids={ids} />
      </svg>

      {open && (
        <div
          className='pointer-events-auto absolute top-0'
          style={{
            left: layout.left - HIT_PAD,
            width: layout.right - layout.left + 2 * HIT_PAD,
            height: LINE_H,
          }}
        />
      )}

      <button
        type='button'
        aria-label={t('shell-show-navigation')}
        aria-expanded={open}
        onClick={() => (open ? closeNow() : setOpen(true))}
        className={cn(
          'group pointer-events-auto absolute top-0 left-1/2 flex -translate-x-1/2 items-start justify-center rounded-b-md outline-none',
          touch ? 'h-6 w-48' : 'h-2.5 w-40',
          'focus-visible:ring-2 focus-visible:ring-ring',
          open && 'pointer-events-none',
        )}
      >
        <span
          className={cn(
            'mt-0.5 rounded-full bg-muted-foreground/40 transition-all duration-300',
            touch ? 'h-1.5' : 'h-1',
            open ? 'w-0 opacity-0' : touch ? 'w-14' : 'w-11 group-hover:w-14',
          )}
        />
      </button>

      {hint && !open && (
        <div
          className={cn(
            'fade-in absolute left-1/2 -translate-x-1/2 animate-in whitespace-nowrap rounded-md border border-border bg-card px-2.5 py-1 text-muted-foreground text-xs shadow-md',
            touch ? 'top-7' : 'top-4',
          )}
        >
          {t(
            touch
              ? 'shell-top-bar-hidden-tap-here'
              : 'shell-top-bar-hidden-hover-here',
          )}
        </div>
      )}

      {items.map((item, i) => {
        const cx = layout.navX[i] ?? 0;
        const Icon = item.icon;
        return (
          <Hanging
            key={item.to}
            index={i}
            open={open}
            left={cx - layout.cardW / 2}
            top={ropeY(cx, width) - PIN_GRIP}
            width={layout.cardW}
            pinFill={`url(#${ids.pinMetal})`}
          >
            <NavLink
              to={item.to}
              end={item.end}
              tabIndex={open ? 0 : -1}
              onClick={closeNow}
              className={({ isActive }) =>
                cn(
                  'clothesline-card group relative -mt-2 flex h-17 w-full flex-col items-center justify-center gap-1.5 rounded-lg border bg-card text-sm outline-none',
                  'focus-visible:ring-2 focus-visible:ring-ring',
                  isActive
                    ? 'border-primary/60 font-semibold text-foreground'
                    : 'border-border text-muted-foreground hover:text-foreground',
                )
              }
            >
              {({ isActive }) => (
                <>
                  <Icon
                    size={18}
                    className={cn(
                      'transition-colors',
                      isActive ? 'text-primary' : 'group-hover:text-foreground',
                    )}
                  />
                  <span className='max-w-full truncate px-1'>{item.label}</span>
                  {isActive && (
                    <span className='absolute bottom-1.5 h-0.5 w-5 rounded-full bg-primary' />
                  )}
                </>
              )}
            </NavLink>
          </Hanging>
        );
      })}

      {tools.map((tool, j) => {
        const cx = layout.toolX[j] ?? 0;
        const i = items.length + j;
        return (
          <Hanging
            key={tool.key}
            index={i}
            open={open}
            left={cx - TOOL_SIZE / 2}
            top={ropeY(cx, width) - PIN_GRIP}
            width={TOOL_SIZE}
            pinFill={`url(#${ids.pinMetal})`}
          >
            <ToolCard tool={tool} open={open} onPicked={closeNow} />
          </Hanging>
        );
      })}
    </div>
  );
}

function ToolCard({
  tool,
  open,
  onPicked,
}: {
  tool: ClotheslineTool;
  open: boolean;
  onPicked: () => void;
}) {
  const Icon = tool.icon;
  const className =
    'clothesline-card relative -mt-2 grid size-11 place-items-center rounded-lg border border-border bg-card text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring';
  const body = (
    <>
      <Icon size={16} />
      {tool.dot && (
        <span className='absolute top-2 right-2 size-1.5 rounded-full bg-destructive' />
      )}
    </>
  );
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {tool.to ? (
          <NavLink
            to={tool.to}
            aria-label={tool.label}
            tabIndex={open ? 0 : -1}
            onClick={onPicked}
            className={className}
          >
            {body}
          </NavLink>
        ) : (
          <button
            type='button'
            aria-label={tool.label}
            tabIndex={open ? 0 : -1}
            onClick={tool.onSelect}
            className={className}
          >
            {body}
          </button>
        )}
      </TooltipTrigger>
      <TooltipContent side='bottom'>{tool.label}</TooltipContent>
    </Tooltip>
  );
}

function Hanging({
  index,
  open,
  left,
  top,
  width,
  pinFill,
  children,
}: {
  index: number;
  open: boolean;
  left: number;
  top: number;
  width: number;
  pinFill: string;
  children: React.ReactNode;
}) {
  const style = {
    left,
    top,
    width,
    transformOrigin: `50% ${PIN_GRIP}px`,
    '--tilt': `${TILTS[index % TILTS.length] ?? 0}deg`,
    '--amp': `${AMPS[index % AMPS.length] ?? 8}deg`,
    animationDelay: open ? `${120 + index * 55}ms` : undefined,
  } as React.CSSProperties;
  return (
    <div
      className={cn(
        'absolute',
        open
          ? 'clothesline-swing-in pointer-events-auto'
          : 'pointer-events-none -translate-y-10 opacity-0 transition-[transform,opacity] duration-200',
      )}
      style={style}
      aria-hidden={!open}
    >
      <Clothespin fill={pinFill} />
      {children}
    </div>
  );
}

function Clothespin({ fill }: { fill: string }) {
  return (
    <svg
      aria-hidden='true'
      width='14'
      height='30'
      viewBox='0 0 14 30'
      className='relative z-10 mx-auto block drop-shadow-[0_2px_2px_rgba(0,0,0,.45)]'
    >
      <rect
        x='2'
        y='0.5'
        width='10'
        height='29'
        rx='2.5'
        fill={fill}
        stroke='rgba(0,0,0,.35)'
        strokeWidth='.6'
      />
      <line
        x1='7'
        y1='2'
        x2='7'
        y2='28'
        stroke='rgba(0,0,0,.3)'
        strokeWidth='.8'
      />
      <circle
        cx='7'
        cy={PIN_GRIP + 2}
        r='3.1'
        fill='#6b7280'
        stroke='#374151'
        strokeWidth='.6'
      />
      <circle cx='7' cy={PIN_GRIP + 2} r='1.1' fill='#e5e7eb' />
    </svg>
  );
}

interface SvgIds {
  pinMetal: string;
  shadow: string;
  fadeGrad: string;
  fade: string;
}

function useSvgIds(): SvgIds {
  const base = `cl${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  return {
    pinMetal: `${base}-pin`,
    shadow: `${base}-shadow`,
    fadeGrad: `${base}-fade-grad`,
    fade: `${base}-fade`,
  };
}

function Rope({ d, width, ids }: { d: string; width: number; ids: SvgIds }) {
  const v = (name: string) => `var(--rope-${name})`;
  return (
    <>
      <defs>
        <linearGradient id={ids.pinMetal} x1='0' x2='1'>
          <stop offset='0' stopColor='#8e96a3' />
          <stop offset='.45' stopColor='#f4f4f5' />
          <stop offset='1' stopColor='#9ca3af' />
        </linearGradient>
        <filter id={ids.shadow} x='-5%' y='-50%' width='110%' height='200%'>
          <feGaussianBlur stdDeviation='2.2' />
        </filter>
        <linearGradient
          id={ids.fadeGrad}
          gradientUnits='userSpaceOnUse'
          x1='0'
          x2={width}
          y1='0'
          y2='0'
        >
          <stop offset='0' stopColor='white' stopOpacity='0' />
          <stop offset='.07' stopColor='white' stopOpacity='1' />
          <stop offset='.93' stopColor='white' stopOpacity='1' />
          <stop offset='1' stopColor='white' stopOpacity='0' />
        </linearGradient>
        <mask
          id={ids.fade}
          maskUnits='userSpaceOnUse'
          x='0'
          y='0'
          width={width}
          height={LINE_H}
        >
          <rect width={width} height={LINE_H} fill={`url(#${ids.fadeGrad})`} />
        </mask>
      </defs>
      <g mask={`url(#${ids.fade})`} fill='none' strokeLinecap='round'>
        <path
          d={d}
          transform='translate(0 6)'
          filter={`url(#${ids.shadow})`}
          style={{ stroke: v('shadow'), strokeWidth: 3 }}
        />
        <path
          d={d}
          transform='translate(0 .9)'
          style={{ stroke: v('under'), strokeWidth: 2.4 }}
        />
        <path d={d} style={{ stroke: v('base'), strokeWidth: 1.8 }} />
        <path
          d={d}
          transform='translate(0 -.55)'
          style={{ stroke: v('hi'), strokeWidth: 0.7 }}
        />
      </g>
    </>
  );
}
