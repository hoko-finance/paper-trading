import type { ExchangeId, Ticker } from '@hoko/schemas';
import { cn } from '@hoko/ui';
import { ChevronLeft, Star, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useCloseOnBack } from '@/hooks/use-close-on-back';
import { t } from '@/i18n';
import {
  enterLandscape,
  exitLandscape,
  fakeLandscape,
  isRealPhone,
  type LandscapeResult,
  shouldExitOnPortrait,
  shouldRevertOnFullscreenChange,
} from '@/lib/landscape';
import {
  fmtCompactSize,
  fmtCompactUsd,
  fmtPct,
  parsePerpSymbol,
} from '@/lib/perp-format';
import {
  PERIODS,
  type PeriodKey,
  periodChanges,
  usePerpDailyCandles,
} from '@/lib/perp-period-changes';
import { fmtPrice } from '@/lib/price-format';
import { usePerpWatchlist, useTogglePerpWatch } from '@/lib/user-preferences';
import { ModalSheet, ModalSheetHost } from './modal-sheet';
import { PerpChartPanel } from './perp-chart-panel';
import { PerpSymbolPicker } from './perp-symbol-picker';

export function PerpChartSheet({
  exchange,
  simulated,
  symbol,
  onSymbolChange,
  tick,
  ticker,
  turnover24h,
  onClose,
}: {
  exchange: ExchangeId | undefined;
  simulated: boolean | undefined;
  symbol: string;
  onSymbolChange: (symbol: string) => void;
  tick: string | undefined;
  ticker: Ticker | undefined;
  turnover24h: number;
  onClose: () => void;
}) {
  useCloseOnBack(onClose);
  const [landscape, setLandscape] = useState(false);
  const [tall, setTall] = useState(false);
  const [manualRotate, setManualRotate] = useState(false);
  const enteringRef = useRef(false);
  const portrait = usePortrait();
  const viewport = useViewportSize();
  const fake = fakeLandscape({
    landscape,
    result: manualRotate ? 'manual' : landscape ? 'locked' : undefined,
    portrait,
  });
  const [sheetHost, setSheetHost] = useState<HTMLDivElement | null>(null);

  const sawRealLandscapeRef = useRef(false);
  useEffect(() => {
    if (!landscape) {
      sawRealLandscapeRef.current = false;
      return;
    }
    if (!portrait) {
      sawRealLandscapeRef.current = true;
      return;
    }
    if (
      shouldExitOnPortrait({
        landscape,
        portrait,
        sawRealLandscape: sawRealLandscapeRef.current,
      })
    ) {
      setLandscape(false);
      setManualRotate(false);
      void exitLandscape();
    }
  }, [landscape, portrait]);
  useEffect(() => {
    if (!landscape) return;
    const onChange = () => {
      if (
        shouldRevertOnFullscreenChange({
          fullscreenElement: document.fullscreenElement,
          manualRotate,
          entering: enteringRef.current,
        })
      ) {
        setLandscape(false);
      }
    };
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, [landscape, manualRotate]);

  useEffect(
    () => () => {
      void exitLandscape();
    },
    [],
  );

  const toggleLandscape = () => {
    if (landscape) {
      setLandscape(false);
      setManualRotate(false);
      void exitLandscape();
      return;
    }
    setLandscape(true);
    if (!isRealPhone()) return;
    enteringRef.current = true;
    void enterLandscape()
      .then((r: LandscapeResult) => setManualRotate(r === 'manual'))
      .finally(() => {
        enteringRef.current = false;
      });
  };

  const last = Number(ticker?.last);
  const up = Number(ticker?.change24hPct ?? 0) >= 0;
  const { base, quote } = parsePerpSymbol(symbol);
  const priceText = Number.isFinite(last) ? fmtPrice(last, tick) : '—';

  const chart = (
    <PerpChartPanel
      exchange={exchange}
      simulated={simulated}
      symbol={symbol}
      base={base}
      tick={tick}
      expanded={landscape}
      onToggleExpanded={toggleLandscape}
      variant='sheet'
      rotated={fake}
      limitOrders
      tall={{ on: tall, onToggle: () => setTall((v) => !v) }}
    />
  );

  return (
    <ModalSheet
      bare
      onClose={onClose}
      className={cn(
        'hoko-no-touch-select max-h-none rounded-none border-0 md:max-h-none md:rounded-none',
        fake
          ? 'fixed top-0 left-0 origin-top-left pr-[env(safe-area-inset-top,0px)] pl-[env(safe-area-inset-bottom,0px)] [transform:rotate(-90deg)_translateX(-100%)]'
          : 'absolute inset-0 h-auto w-auto pr-[env(safe-area-inset-right,0px)] pl-[env(safe-area-inset-left,0px)]',
      )}
      style={fake ? { width: viewport.h, height: viewport.w } : undefined}
    >
      {landscape ? null : (
        <div className='flex shrink-0 items-center gap-1 px-2 pt-[max(0.5rem,env(safe-area-inset-top))] pb-1'>
          <button
            type='button'
            onClick={onClose}
            aria-label={t('perp-back')}
            className='tap-area p-1.5 text-foreground'
          >
            <ChevronLeft size={20} />
          </button>
          <PerpSymbolPicker
            exchange={exchange}
            simulated={simulated}
            symbol={symbol}
            onSelect={onSymbolChange}
          />
          <WatchStar symbol={symbol} className='ml-auto' />
        </div>
      )}

      {landscape ? (
        <div
          className={cn(
            'flex shrink-0 items-center gap-4 overflow-x-auto px-3 pb-1 text-[11px]',
            fake ? 'pt-1' : 'pt-[max(0.25rem,env(safe-area-inset-top))]',
          )}
        >
          {fake ? (
            <span className='shrink-0 font-semibold text-foreground text-sm'>
              {t('perp-v0-perp', { v0: `${base}${quote}` })}
            </span>
          ) : (
            <PerpSymbolPicker
              exchange={exchange}
              simulated={simulated}
              symbol={symbol}
              onSelect={onSymbolChange}
            />
          )}
          <span className='flex shrink-0 flex-col leading-tight'>
            <span
              className={cn(
                'font-mono font-semibold text-base',
                up ? 'text-up' : 'text-down',
              )}
            >
              {priceText}
            </span>
            <span className={cn('font-mono', up ? 'text-up' : 'text-down')}>
              {fmtPct(ticker?.change24hPct)}
            </span>
          </span>
          <LandscapeStat
            label={t('perp-24h-high')}
            value={ticker?.high24h ? fmtPrice(ticker.high24h, tick) : '—'}
          />
          <LandscapeStat
            label={t('perp-24h-low')}
            value={ticker?.low24h ? fmtPrice(ticker.low24h, tick) : '—'}
          />
          <LandscapeStat
            label={t('perp-24h-volume-v0', { v0: base })}
            value={fmtCompactSize(ticker?.volume24h)}
          />
          <LandscapeStat
            label={t('perp-24h-turnover-v0', { v0: quote })}
            value={fmtCompactUsd(turnover24h, { symbol: false })}
          />
          <button
            type='button'
            onClick={toggleLandscape}
            aria-label={t('perp-exit-landscape')}
            className='tap-area ml-auto shrink-0 p-1.5 text-muted-foreground hover:text-foreground'
          >
            <X size={18} />
          </button>
        </div>
      ) : tall ? null : (
        <div className='flex shrink-0 items-start justify-between gap-3 px-4 pt-1 pb-3'>
          <div className='min-w-0'>
            <div className='text-[11px] text-muted-foreground'>
              {t('perp-last-price')}
            </div>
            <div
              className={cn(
                'font-mono font-semibold text-[28px] leading-tight',
                up ? 'text-up' : 'text-down',
              )}
            >
              {priceText}
            </div>
            <div className='mt-0.5 flex items-baseline gap-1.5 font-mono text-xs'>
              <span className='text-foreground'>
                {Number.isFinite(last) ? `$${fmtPrice(last, tick)}` : '—'}
              </span>
              <span className={up ? 'text-up' : 'text-down'}>
                {fmtPct(ticker?.change24hPct)}
              </span>
            </div>
            <div className='mt-0.5 text-[11px] text-muted-foreground'>
              {t('order-mark-price')}{' '}
              <span className='font-mono text-foreground'>
                {ticker?.markPrice ? fmtPrice(ticker.markPrice, tick) : '—'}
              </span>
            </div>
          </div>
          <dl className='grid shrink-0 grid-cols-[auto_auto] gap-x-3 gap-y-1 text-[11px]'>
            <InfoRow
              label={t('perp-24h-high')}
              value={ticker?.high24h ? fmtPrice(ticker.high24h, tick) : '—'}
            />
            <InfoRow
              label={t('perp-24h-low')}
              value={ticker?.low24h ? fmtPrice(ticker.low24h, tick) : '—'}
            />
            <InfoRow
              label={t('perp-24h-volume-v0', { v0: base })}
              value={fmtCompactSize(ticker?.volume24h)}
            />
            <InfoRow
              label={t('perp-24h-turnover-v0', { v0: quote })}
              value={fmtCompactUsd(turnover24h, { symbol: false })}
            />
          </dl>
        </div>
      )}

      <div
        className={cn(
          'relative flex min-h-0 flex-1 flex-col border-border border-t',
          tall && !landscape && 'pb-[env(safe-area-inset-bottom,0px)]',
        )}
      >
        <ModalSheetHost.Provider value={fake ? sheetHost : null}>
          {chart}
        </ModalSheetHost.Provider>
      </div>

      {landscape || tall ? null : (
        <PeriodRow
          exchange={exchange}
          simulated={simulated}
          symbol={symbol}
          last={last}
        />
      )}

      {landscape || tall ? null : (
        <div className='shrink-0 border-input border-t px-4 pt-2 pb-[max(0.5rem,calc(env(safe-area-inset-bottom)-0.75rem))]'>
          <button
            type='button'
            onClick={onClose}
            className='h-11 w-full rounded-full bg-primary font-semibold text-primary-foreground text-sm hover:brightness-108'
          >
            {t('exchange-trade')}
          </button>
        </div>
      )}

      <div ref={setSheetHost} className='contents' />
    </ModalSheet>
  );
}

function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <>
      <dt className='text-muted-foreground'>{label}</dt>
      <dd className='text-right font-mono text-foreground'>{value}</dd>
    </>
  );
}

function LandscapeStat({ label, value }: { label: string; value: string }) {
  return (
    <span className='flex shrink-0 flex-col leading-tight'>
      <span className='text-muted-foreground'>{label}</span>
      <span className='font-mono text-foreground'>{value}</span>
    </span>
  );
}

const PERIOD_LABELS: Record<PeriodKey, () => string> = {
  today: () => t('perp-today'),
  '7d': () => '7D',
  '30d': () => '30D',
  '90d': () => '90D',
  '180d': () => '180D',
};

function PeriodRow({
  exchange,
  simulated,
  symbol,
  last,
}: {
  exchange: ExchangeId | undefined;
  simulated: boolean | undefined;
  symbol: string;
  last: number;
}) {
  const dailyQ = usePerpDailyCandles(exchange, simulated, symbol);
  const changes = dailyQ.data ? periodChanges(dailyQ.data, last) : undefined;
  return (
    <div className='grid shrink-0 grid-cols-5 border-border border-t px-2 py-2.5 text-center'>
      {PERIODS.map((p) => {
        const v = changes?.[p.key];
        return (
          <div key={p.key} className='flex flex-col gap-0.5'>
            <span className='text-[11px] text-muted-foreground'>
              {PERIOD_LABELS[p.key]()}
            </span>
            <span
              className={cn(
                'font-mono text-xs',
                v === undefined
                  ? 'text-muted-foreground'
                  : v >= 0
                    ? 'text-up'
                    : 'text-down',
              )}
            >
              {v === undefined ? '—' : fmtPct(v * 100)}
            </span>
          </div>
        );
      })}
    </div>
  );
}

function WatchStar({
  symbol,
  className,
}: {
  symbol: string;
  className?: string;
}) {
  const watchlistQ = usePerpWatchlist();
  const toggle = useTogglePerpWatch();
  const starred = (watchlistQ.data?.symbols ?? []).includes(symbol);
  return (
    <button
      type='button'
      aria-pressed={starred}
      aria-label={
        starred ? t('perp-remove-from-watchlist') : t('perp-add-watchlist')
      }
      onClick={() => toggle.mutate({ symbol, starred: !starred })}
      className={cn(
        'tap-area p-1.5',
        starred ? 'text-warning' : 'text-muted-foreground',
        className,
      )}
    >
      <Star size={20} className={starred ? 'fill-current' : undefined} />
    </button>
  );
}

function readViewportSize(): { w: number; h: number } {
  const vv = typeof visualViewport === 'undefined' ? null : visualViewport;
  return {
    w: Math.round(vv?.width ?? window.innerWidth),
    h: Math.round(vv?.height ?? window.innerHeight),
  };
}

function useViewportSize(): { w: number; h: number } {
  const [size, setSize] = useState(readViewportSize);
  useEffect(() => {
    const on = () => setSize(readViewportSize());
    window.addEventListener('resize', on);
    window.addEventListener('orientationchange', on);
    visualViewport?.addEventListener('resize', on);
    return () => {
      window.removeEventListener('resize', on);
      window.removeEventListener('orientationchange', on);
      visualViewport?.removeEventListener('resize', on);
    };
  }, []);
  return size;
}

function usePortrait(): boolean {
  const q = '(orientation: portrait)';
  const [portrait, setPortrait] = useState(
    () => typeof matchMedia === 'function' && matchMedia(q).matches,
  );
  useEffect(() => {
    const m = matchMedia(q);
    const on = () => setPortrait(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return portrait;
}
