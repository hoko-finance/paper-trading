import {
  type ExchangeId,
  type OptionCandlePriceType,
  supportsOptionCandlePriceType,
} from '@hoko/schemas';
import type { VelaWorkspace } from '@luxalgo/vela/workspace';
import { lazy, type ReactNode, Suspense, useMemo, useState } from 'react';
import {
  OptionTimeframePicker,
  optionChartIntervals,
  resolveOptionInterval,
} from '@/components/option-timeframe-picker';
import { CandlePriceSelect } from '@/components/perp-candle-price-select';
import { useMediaQuery } from '@/hooks/use-media-query';
import { useOptionInstrument } from '@/hooks/use-option-market';
import { t } from '@/i18n';
import { useChartColors } from '@/lib/chart-theme';
import { exchangeName } from '@/lib/exchanges';
import { LoadErrorLine } from '@/lib/load-errors';
import type { OptionChartStatus } from '@/lib/vela/option-vela-chart';
import { useUiStore } from '@/stores/ui';

const OptionIndicatorBar = lazy(() =>
  import('@/lib/vela/option-indicator-bar').then((m) => ({
    default: m.OptionIndicatorBar,
  })),
);

const OptionVelaChart = lazy(() =>
  Promise.all([
    import('@/lib/vela/option-vela-chart'),
    import('@/lib/vela/locale').then((m) => m.loadVelaLocale()),
  ]).then(([m]) => ({ default: m.OptionVelaChart })),
);

export function effectiveOptionPriceType(
  exchange: ExchangeId,
  want: OptionCandlePriceType,
): OptionCandlePriceType {
  return supportsOptionCandlePriceType(exchange, want) ? want : 'last';
}

const OPTION_PRICE_TYPES = [
  'mark',
  'last',
] as const satisfies readonly OptionCandlePriceType[];

export function OptionCandlePriceSelect({
  exchange,
  className,
}: {
  exchange: ExchangeId;
  className?: string;
}) {
  const want = useUiStore((s) => s.optionCandlePriceType);
  const setPriceType = useUiStore((s) => s.setOptionCandlePriceType);
  if (!supportsOptionCandlePriceType(exchange, 'mark')) return null;
  return (
    <CandlePriceSelect
      value={effectiveOptionPriceType(exchange, want)}
      options={OPTION_PRICE_TYPES}
      onChange={(v) => {
        if (v === 'mark' || v === 'last') setPriceType(v);
      }}
      hint={t('option-chart-mark-price-tip')}
      className={className}
    />
  );
}

const CHART_H = 'h-[300px] md:h-[380px]';

export function OptionChartTab({
  active,
  children,
}: {
  active: boolean;
  children: ReactNode;
}) {
  const [opened, setOpened] = useState(active);
  if (active && !opened) setOpened(true);
  if (!opened) return null;
  return <div hidden={!active}>{children}</div>;
}

export function useHeldValue<T>(value: T | undefined): T | undefined {
  const [held, setHeld] = useState(value);
  if (value !== undefined && value !== held) setHeld(value);
  return value ?? held;
}

export function OptionChartPanel(props: {
  exchange: ExchangeId;
  simulated: boolean | undefined;
  symbol: string | undefined;
  fallbackTick: number;
  heightClass?: string;
  priceSelectOutside?: boolean;
  className?: string;
}) {
  const { heightClass = CHART_H } = props;
  const symbol = useHeldValue(props.symbol);
  const simulated = useHeldValue(props.simulated);
  if (!symbol || simulated === undefined) {
    return (
      <div
        className={`flex items-center justify-center px-6 text-center text-muted-foreground text-xs ${heightClass}`}
      >
        {t('option-chart-pick-contract')}
      </div>
    );
  }
  return (
    <OptionChartBody
      {...props}
      symbol={symbol}
      simulated={simulated}
      heightClass={heightClass}
    />
  );
}

function OptionChartBody({
  exchange,
  simulated,
  symbol,
  fallbackTick,
  heightClass,
  priceSelectOutside = false,
  className,
}: {
  exchange: ExchangeId;
  simulated: boolean;
  symbol: string;
  fallbackTick: number;
  heightClass: string;
  priceSelectOutside?: boolean;
  className?: string | undefined;
}) {
  const colors = useChartColors();
  const storedTf = useUiStore((s) => s.optionChartTimeframe);
  const setTf = useUiStore((s) => s.setOptionChartTimeframe);
  const want = useUiStore((s) => s.optionCandlePriceType);
  const setPriceType = useUiStore((s) => s.setOptionCandlePriceType);
  const priceType = effectiveOptionPriceType(exchange, want);
  const intervals = useMemo(
    () => optionChartIntervals(exchange, priceType),
    [exchange, priceType],
  );
  const tf = resolveOptionInterval(storedTf, intervals);
  const markable = supportsOptionCandlePriceType(exchange, 'mark');
  const [status, setStatus] = useState<OptionChartStatus>('loading');
  const narrow = useMediaQuery('(max-width: 767px)');
  const [ws, setWs] = useState<VelaWorkspace | null>(null);
  const [attempt, setAttempt] = useState(0);
  const instrument = useOptionInstrument(exchange, symbol);
  const tick = instrument.data?.tickSize ?? String(fallbackTick);

  const priceControl = markable ? (
    <CandlePriceSelect
      value={priceType}
      options={OPTION_PRICE_TYPES}
      onChange={(v) => {
        if (v === 'mark' || v === 'last') setPriceType(v);
      }}
      hint={t('option-chart-mark-price-tip')}
      className='px-2.5 py-1 text-xs [&_svg]:size-3.5'
    />
  ) : (
    <span className='text-[11px] text-faint'>
      {t('option-chart-last-only-exchange', {
        exchange: exchangeName(exchange),
      })}
    </span>
  );

  return (
    <div className={className}>
      <div className={`relative ${heightClass}`}>
        <Suspense fallback={null}>
          <OptionVelaChart
            key={attempt}
            exchange={exchange}
            simulated={simulated}
            priceType={priceType}
            symbol={symbol}
            tick={tick}
            timeframe={tf}
            intervals={intervals}
            colors={colors}
            onTimeframeChange={setTf}
            onStatus={setStatus}
            topbarEnd={
              priceSelectOutside && markable ? undefined : priceControl
            }
            onWorkspace={setWs}
            compactTopbar={narrow}
            topbarStart={
              <OptionTimeframePicker
                value={tf}
                onChange={setTf}
                intervals={intervals}
              />
            }
          />
        </Suspense>
        {status !== 'ready' && (
          <div className='pointer-events-none absolute inset-0 flex items-center justify-center'>
            {status === 'loading' || status === 'empty' ? (
              <span className='px-6 text-center text-muted-foreground text-xs'>
                {status === 'loading'
                  ? t('option-chart-loading')
                  : priceType === 'last'
                    ? t('option-chart-no-trades')
                    : t('option-chart-no-candles')}
              </span>
            ) : (
              <LoadErrorLine
                className='pointer-events-auto text-xs'
                onRetry={() => setAttempt((n) => n + 1)}
              />
            )}
          </div>
        )}
      </div>
      {narrow && ws && (
        <Suspense fallback={null}>
          <OptionIndicatorBar ws={ws} />
        </Suspense>
      )}
    </div>
  );
}
