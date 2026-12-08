import { displaySymbol } from '@hoko/schemas';
import {
  buttonVariants,
  cn,
  Popover,
  PopoverContent,
  PopoverTrigger,
  ToggleGroup,
  ToggleGroupItem,
} from '@hoko/ui';
import {
  ArrowDownRight,
  ArrowUpRight,
  ChevronRight,
  CircleAlert,
  Crosshair,
  LineChart,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ExchangeConnectionAlert } from '@/components/exchange-connection-alert';
import { breadcrumbState } from '@/components/page-breadcrumb';
import { HOST, type HostSurface } from '@/host-edition';
import { t } from '@/i18n';
import { tNodes } from '@/i18n/trans';
import {
  useActivityOpenOrders,
  useActivityTriggerOrders,
} from '@/lib/activity';
import {
  hasStopLoss,
  mostAtRisk,
  stopLossCoverage,
  summaryKeyOf,
} from '@/lib/dashboard-risk';
import {
  EQUITY_ERROR_LABEL,
  useAccountLimits,
  usePortfolio,
  usePositions,
} from '@/lib/exchange-accounts';
import { bindEntryLabel, EXCHANGES as EXCHANGE_META } from '@/lib/exchanges';
import {
  LoadErrorLine,
  PageLoadAlert,
  useReportLoadError,
} from '@/lib/load-errors';
import { useOpportunities, useTickers } from '@/lib/markets';
import { useOnboardingTasks } from '@/lib/onboarding';
import {
  fmtMarkPx,
  fmtPx,
  fmtSignedPnl,
  parseOptionSymbol,
} from '@/lib/option-format';
import { pnlRatio } from '@/lib/perp-format';
import { usePerpExchangeChoice } from '@/lib/perp-orders';
import { positionRowKey } from '@/lib/position-row-key';
import { excludedNote, usePositionsSummary } from '@/lib/positions';
import { usePriceAlertsStore } from '@/lib/price-alerts/store';
import { fmtPrice } from '@/lib/price-format';
import { todayPnlDisplay } from '@/lib/today-pnl';
import { useGoToTradePage } from '@/lib/trade-page-carry';
import { truncFixed, truncTo } from '@/lib/truncate';
import type { NoviceCarryState } from '@/pages/options-novice';
import type { PerpCarryState } from '@/pages/perps';

const EXCHANGE_NAMES: Record<string, string> = Object.fromEntries(
  EXCHANGE_META.map((e) => [e.id, e.name]),
);

function fmtUsd(v: string | undefined, fractionDigits = 2): string {
  if (v === undefined) return '—';
  return `$${truncTo(Number(v), fractionDigits).toLocaleString('en-US', {
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  })}`;
}

type PortfolioData = ReturnType<typeof usePortfolio>['data'];

function equityView(data: PortfolioData) {
  const accounts = data?.accounts ?? [];
  const missingCount = accounts.filter((a) => a.equityUsd === undefined).length;
  return {
    missingCount,
    allMissing: accounts.length > 0 && missingCount === accounts.length,
    boundExchanges: accounts.map((a) => a.exchange),
  };
}

const MARKETS = [
  { symbol: 'BTC-USDT' },
  { symbol: 'ETH-USDT' },
  { symbol: 'QQQ-USDT-PERP', tag: t('order-perp') },
  { symbol: 'XAU-USDT-PERP', tag: t('order-perp') },
] as const;

const MARKET_SYMBOLS = MARKETS.map((m) => m.symbol);

export function dashboardEntries(host: HostSurface = HOST) {
  return [
    {
      label: t('misc-options-buy-call'),
      to: '/options',
      state: { direction: 'call' } satisfies NoviceCarryState,
      cls: 'bg-up-muted text-up hover:bg-up-muted',
      icon: <ArrowUpRight size={15} />,
    },
    {
      label: t('misc-options-buy-put'),
      to: '/options',
      state: { direction: 'put' } satisfies NoviceCarryState,
      cls: 'bg-down-muted text-down hover:bg-down-muted',
      icon: <ArrowDownRight size={15} />,
    },
    {
      label: t('misc-perps-long-short'),
      to: '/perps',
      cls: '',
      icon: <LineChart size={15} />,
    },
  ].filter((e) => !host.hiddenPaths.has(e.to));
}

const ENTRIES = dashboardEntries();

function ExcludedFromTotalHint({ missingCount }: { missingCount: number }) {
  return (
    <Popover>
      <PopoverTrigger
        type='button'
        aria-label={t('misc-accounts-excluded-from-total')}
        className='shrink-0 text-warning transition-colors hover:text-foreground'
      >
        <CircleAlert size={15} />
      </PopoverTrigger>
      <PopoverContent
        align='start'
        collisionPadding={12}
        className='w-auto max-w-64 p-2.5 text-[12px] text-warning'
      >
        {tNodes('misc-missingcount-account-failed-connect-excluded-from', {
          missingCount,
        })}
      </PopoverContent>
    </Popover>
  );
}

function TodayPnlLine({ data }: { data: PortfolioData }) {
  const d = todayPnlDisplay(data?.todayPnl);
  if (d.pnlUsd === undefined) return null;
  const n = Number(d.pnlUsd);
  return (
    <div className='mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[12px]'>
      <span className='text-muted-foreground'>{t('positions-todays-pnl')}</span>
      <span
        className={`font-mono font-semibold ${n >= 0 ? 'text-up' : 'text-down'}`}
      >
        {fmtSignedUsd(d.pnlUsd)}
      </span>
      {d.note && <span className='text-[11px] text-faint'>{d.note}</span>}
      {d.tip && <span className='text-[11px] text-warning'>{d.tip}</span>}
    </div>
  );
}

function Card({
  title,
  action,
  className,
  children,
}: {
  title?: ReactNode;
  action?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section
      className={cn(
        'min-w-0 rounded-lg border border-input bg-card p-4 md:p-4.5',
        className,
      )}
    >
      {(title || action) && (
        <div className='mb-3 flex min-w-0 flex-wrap items-center justify-between gap-2'>
          <h2 className='min-w-0 truncate font-semibold text-[14px] md:text-[15px]'>
            {title}
          </h2>
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

function EquityBlock() {
  const { data, isPending, isError, refetch } = usePortfolio();
  const { missingCount, allMissing } = equityView(data);
  useReportLoadError('dash-equity', t('misc-total-equity'), {
    isError,
    refetch,
  });
  return (
    <div className='flex min-w-0 flex-col justify-center'>
      <div className='text-[12px] text-muted-foreground'>
        {t('misc-total-equity')}
      </div>
      <div className='mt-1 flex items-center gap-2'>
        <span
          className={`font-mono font-semibold text-[28px] leading-tight md:text-[30px] ${isPending ? 'animate-pulse text-faint' : ''}`}
        >
          {isPending
            ? '$--'
            : isError || allMissing
              ? '—'
              : fmtUsd(data.totalUsd)}
        </span>
        {!isError && !allMissing && missingCount > 0 && (
          <ExcludedFromTotalHint missingCount={missingCount} />
        )}
      </div>
      {!isError && <TodayPnlLine data={data} />}
      {isError ? (
        <LoadErrorLine
          className='mt-1.5 text-[12px]'
          label={t('misc-total-equity-unavailable-right-now')}
          onRetry={() => void refetch()}
        />
      ) : allMissing ? (
        <div className='mt-1.5 text-[12px] text-warning'>
          {t('misc-account-balances-not-available-yet')}{' '}
          <button
            type='button'
            onClick={() => refetch()}
            className='font-semibold underline underline-offset-2'
          >
            {t('shell-retry')}
          </button>
        </div>
      ) : null}
    </div>
  );
}

function Kpi({
  label,
  value,
  sub,
  tone,
  icon,
}: {
  label: string;
  value: string;
  sub?: string;
  tone?: 'up' | 'down';
  icon?: ReactNode;
}) {
  return (
    <div className='min-w-0 rounded-md bg-background/60 px-3 py-2.5'>
      <div className='flex min-w-0 items-center gap-1 text-[11px] text-muted-foreground'>
        {icon}
        <span className='truncate'>{label}</span>
      </div>
      <div
        className={cn(
          'mt-0.5 truncate font-mono font-semibold text-[15px]',
          tone === 'up' && 'text-up',
          tone === 'down' && 'text-down',
        )}
      >
        {value}
      </div>
      {sub && (
        <div className='truncate text-[11px] text-faint' title={sub}>
          {sub}
        </div>
      )}
    </div>
  );
}

function signTone(v: string | undefined): 'up' | 'down' | undefined {
  if (v === undefined) return undefined;
  return Number(v) >= 0 ? 'up' : 'down';
}

function RiskKpis({ positions }: { positions: PositionsState }) {
  const summary = usePositionsSummary();
  const rows = summary.data?.positions ?? [];
  const known = summary.data !== undefined;
  const totals = summary.data?.totals;
  const coverage = stopLossCoverage(rows);
  const risky = mostAtRisk(rows);
  const listed = positions.isPending || positions.isError;
  const perps = positions.rows.filter((r) => r.marketType === 'perp').length;
  const options = positions.rows.filter(
    (r) => r.marketType === 'option',
  ).length;

  const slSub = !known
    ? undefined
    : coverage.missing[0]
      ? displaySymbol(coverage.missing[0].position.ref.symbol, {
          keepPerp: true,
        })
      : coverage.unknown > 0
        ? t('misc-v0-not-read', { v0: coverage.unknown })
        : coverage.perps > 0
          ? t('misc-every-perp-has-stop-loss')
          : t('misc-no-perp-positions');
  const liqPct = risky?.risk.liquidationDistancePct;

  return (
    <div className='grid min-w-0 flex-1 @xl:grid-cols-4 grid-cols-2 gap-2'>
      <Kpi
        label={t('positions-unrealized-pnl')}
        value={
          totals?.unrealizedPnlUsd === undefined
            ? '—'
            : fmtSignedUsd(totals.unrealizedPnlUsd)
        }
        tone={signTone(totals?.unrealizedPnlUsd)}
        sub={excludedNote(totals)}
      />
      <Kpi
        label={t('positions-positions')}
        value={listed ? '—' : String(positions.rows.length)}
        sub={
          listed || HOST.perpsOnly
            ? undefined
            : t('misc-perps-v0-options-v1', { v0: perps, v1: options })
        }
      />
      <Kpi
        label={t('misc-without-stop-loss')}
        value={
          !known
            ? '—'
            : coverage.missing.length === 0 && coverage.unknown > 0
              ? '—'
              : String(coverage.missing.length)
        }
        sub={slSub}
        tone={coverage.missing.length > 0 ? 'down' : undefined}
        icon={
          <ShieldAlert
            size={11}
            className={coverage.missing.length > 0 ? 'text-down' : ''}
          />
        }
      />
      <Kpi
        label={t('misc-nearest-liquidation')}
        value={liqPct === undefined ? '—' : `${truncFixed(liqPct, 1)}%`}
        sub={
          risky
            ? displaySymbol(risky.position.ref.symbol, { keepPerp: true })
            : known
              ? t('misc-no-liquidation-price')
              : undefined
        }
        tone={
          risky?.risk.liquidationBucketPct !== undefined ? 'down' : undefined
        }
        icon={
          <Crosshair
            size={11}
            className={
              risky?.risk.liquidationBucketPct !== undefined ? 'text-down' : ''
            }
          />
        }
      />
    </div>
  );
}

function AccountHero({
  equity,
  positions,
}: {
  equity: ReactNode;
  positions: PositionsState;
}) {
  return (
    <section className='@container min-w-0 rounded-lg border border-input bg-card p-4 md:p-5'>
      <div className='flex @4xl:flex-row flex-col @4xl:items-stretch @4xl:gap-5 gap-4'>
        {equity && (
          <div className='@4xl:w-60 min-w-0 @4xl:shrink-0'>{equity}</div>
        )}
        <RiskKpis positions={positions} />
        <div
          className={cn(
            'grid @4xl:w-40 min-w-0 @4xl:shrink-0 @4xl:grid-cols-1 gap-2',
            ENTRIES.length === 3 ? 'grid-cols-3' : 'grid-cols-2',
          )}
        >
          {ENTRIES.map((e) => (
            <Link
              key={e.label}
              to={e.to}
              state={e.state}
              className={cn(
                buttonVariants({ variant: 'secondary' }),
                'h-auto min-h-10 min-w-0 @4xl:flex-1 gap-1 whitespace-normal px-2 py-2 text-center font-semibold text-[13px] leading-tight hover:brightness-108',
                e.cls,
              )}
            >
              <span className='shrink-0'>{e.icon}</span>
              <span className='min-w-0'>{e.label}</span>
            </Link>
          ))}
        </div>
      </div>
    </section>
  );
}

const TASKS = [
  {
    key: 'bindExchange',
    label: t('misc-sign-up-connect-live-api-key'),
    to: '/exchange-api',
  },
  {
    key: 'tpslTemplate',
    label: t('misc-set-up-tp-sl-strategy'),
    to: '/sl-tp-templates',
  },
  { key: 'firstTrade', label: t('misc-make-first-live-trade'), to: '/options' },
] as const;

function OnboardingStrip() {
  const { data, isPending } = useOnboardingTasks();
  const done = {
    bindExchange: data?.bindExchange ?? false,
    tpslTemplate: data?.tpslTemplate ?? false,
    firstTrade: data?.firstTrade ?? false,
  };
  const next = TASKS.find((task) => !done[task.key]);
  if (isPending || !next) return null;
  const doneCount = TASKS.filter((task) => done[task.key]).length;
  return (
    <section className='flex min-w-0 flex-col gap-2.5 rounded-lg border border-accent-border bg-accent px-4 py-3 md:flex-row md:items-center md:gap-4'>
      <div className='flex min-w-0 items-center gap-3'>
        <Sparkles size={16} className='shrink-0 text-accent-foreground' />
        <span className='shrink-0 font-semibold text-[13px] text-accent-foreground'>
          {tNodes('misc-getting-started-v0-v1', {
            v0: doneCount,
            v1: TASKS.length,
          })}
        </span>
        <span className='h-1 w-16 shrink-0 overflow-hidden rounded-full bg-background/60'>
          <span
            className='block h-full rounded-full bg-primary'
            style={{ width: `${(doneCount / TASKS.length) * 100}%` }}
          />
        </span>
      </div>
      <ol className='hidden min-w-0 flex-1 items-center gap-4 text-[12px] lg:flex'>
        {TASKS.map((task) => (
          <li
            key={task.key}
            className={cn(
              'truncate',
              done[task.key]
                ? 'text-muted-foreground line-through'
                : 'text-foreground',
            )}
          >
            {done[task.key] ? '✓ ' : '○ '}
            {task.label}
          </li>
        ))}
      </ol>
      <Link
        to={next.to}
        state={breadcrumbState({ label: t('shell-dashboard'), to: '/' })}
        className={cn(
          buttonVariants({ size: 'sm' }),
          'h-auto min-h-8 max-w-full shrink-0 self-start whitespace-normal py-1.5 text-[12px] md:ml-auto md:self-auto',
        )}
      >
        {next.label}
        <ChevronRight size={14} className='shrink-0' />
      </Link>
    </section>
  );
}

const POSITION_ROWS = 5;

const MARKET_TYPE_LABELS: Record<string, string> = {
  perp: t('order-perp'),
  option: t('shell-options'),
  spot: t('order-spot'),
};

function fmtQty(v: string): string {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  return truncTo(n, 6).toLocaleString('en-US', { maximumFractionDigits: 6 });
}

function fmtUsdMark(v: string): string {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  return `$${truncTo(n, 4).toLocaleString('en-US', {
    minimumFractionDigits: 4,
    maximumFractionDigits: 4,
  })}`;
}

function fmtSignedUsd(v: string): string {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  const abs = truncTo(Math.abs(n), 2).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${n < 0 ? '-' : '+'}$${abs}`;
}

function fmtRatio(v: number): string | null {
  if (!Number.isFinite(v)) return null;
  return `${v >= 0 ? '+' : '-'}${truncFixed(Math.abs(v * 100), 2)}%`;
}

function usePositionRows() {
  const { data, isPending, isError, refetch } = usePositions();
  useReportLoadError('dash-positions', t('positions-positions'), {
    isError,
    refetch,
  });
  const accounts = data?.accounts ?? [];
  const rows = accounts
    .flatMap((a) =>
      a.positions.map((p) => {
        const opt =
          p.ref.marketType === 'option'
            ? parseOptionSymbol(p.ref.symbol)
            : null;
        const base = opt?.asset ?? p.ref.symbol.split('-')[0] ?? '';
        const pnl = Number(p.unrealizedPnl);
        const premium = Number(p.entryPrice) * Number(p.quantity);
        const ratio = Number(p.unrealizedPnlRatio);
        const perpRatio = pnlRatio(p);
        return {
          key: positionRowKey(a.accountId, p),
          summaryKey: summaryKeyOf(a.accountId, p),
          marketType: p.ref.marketType,
          ref:
            p.ref.marketType === 'perp' || p.ref.marketType === 'option'
              ? p.ref
              : null,
          symbol: displaySymbol(p.ref.symbol, { keepPerp: true }),
          tag: p.leverage ? `${p.leverage}x` : null,
          long: p.side === 'long',
          up: pnl >= 0,
          absPnl: Math.abs(Number(p.unrealizedPnlUsd ?? p.unrealizedPnl)),
          sub: [
            MARKET_TYPE_LABELS[p.ref.marketType] ?? p.ref.marketType,
            EXCHANGE_NAMES[a.exchange] ?? a.exchange,
          ].join(' · '),
          liquidationPrice: p.liquidationPrice
            ? fmtUsd(p.liquidationPrice)
            : null,
          qty: `${fmtQty(p.quantity)} ${base}`.trim(),
          entry: opt
            ? `${fmtPx(p.entryPrice)} ${opt.unit}`
            : fmtUsd(p.entryPrice),
          pnl: opt
            ? fmtSignedPnl(p.unrealizedPnl, opt.unit)
            : fmtSignedUsd(p.unrealizedPnl),
          mark: opt
            ? `${fmtMarkPx(p.markPrice)} ${opt.unit}`
            : fmtUsdMark(p.markPrice),
          pnlPct: opt
            ? (fmtRatio(ratio) ?? fmtRatio(pnl / premium))
            : perpRatio !== undefined
              ? fmtRatio(perpRatio)
              : null,
        };
      }),
    )
    .sort((x, y) => y.absPnl - x.absPnl);

  return {
    rows,
    failedCount: accounts.filter((a) => a.error).length,
    isPending,
    isError,
    refetch,
  };
}

type PositionsState = ReturnType<typeof usePositionRows>;

function PositionsStatus({
  rows,
  failedCount,
  isPending,
  isError,
  refetch,
}: PositionsState) {
  if (isPending) {
    return (
      <div className='animate-pulse py-6 text-center text-[12px] text-faint'>
        {t('misc-loading-positions')}
      </div>
    );
  }
  if (isError) {
    return (
      <div className='py-6 text-center'>
        <LoadErrorLine
          label={t('positions-positions-unavailable-right-now')}
          onRetry={() => void refetch()}
        />
      </div>
    );
  }
  if (rows.length === 0) {
    return (
      <div className='py-6 text-center text-[12px] text-muted-foreground'>
        {failedCount > 0
          ? tNodes('misc-positions-failedcount-account-could-not-fetched', {
              failedCount,
              v1: (
                <button
                  type='button'
                  onClick={() => refetch()}
                  className='font-semibold text-warning underline underline-offset-2'
                >
                  {t('shell-retry')}
                </button>
              ),
            })
          : tNodes('misc-no-open-positions-v0', {
              v0: (
                <Link to={OPEN_TRADE_PATH} className='text-primary'>
                  {t('misc-open-trade')}
                </Link>
              ),
            })}
      </div>
    );
  }
  return failedCount > 0 ? (
    <div className='mb-2 text-[12px] text-warning'>
      {tNodes('misc-positions-failedcount-account-could-not-fetched-so', {
        failedCount,
      })}
    </div>
  ) : null;
}

const OPEN_TRADE_PATH = HOST.perpsOnly ? '/perps' : '/options';

type PositionRowData = PositionsState['rows'][number];

function PositionRow({
  row,
  onOpen,
  className,
  children,
}: {
  row: PositionRowData;
  onOpen: ReturnType<typeof useGoToTradePage>;
  className: string;
  children: ReactNode;
}) {
  const { ref } = row;
  if (!ref) return <div className={className}>{children}</div>;
  return (
    <button
      type='button'
      onClick={() => onOpen(ref, { panel: 'positions' })}
      className={`${className} rounded-md transition-colors hover:bg-muted/50`}
    >
      {children}
    </button>
  );
}

function NoSlBadge() {
  return (
    <span className='inline-flex shrink-0 items-center gap-0.5 rounded-[4px] bg-down-muted px-1 py-px font-sans text-[10px] text-down'>
      <ShieldAlert size={10} />
      {t('misc-no-sl')}
    </span>
  );
}

function useRowRisk() {
  const { data } = usePositionsSummary();
  const byKey = new Map((data?.positions ?? []).map((r) => [r.key, r]));
  return (row: PositionRowData) => {
    const s = byKey.get(row.summaryKey);
    return {
      liqPct: s?.risk.liquidationDistancePct,
      danger: s?.risk.liquidationBucketPct !== undefined,
      noSl: s ? hasStopLoss(s) === false : false,
    };
  };
}

type PositionFilter = 'all' | 'perp' | 'option';

const POS_COLS =
  '@xl:grid-cols-[minmax(0,2fr)_minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1.3fr)] @3xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,1.3fr)]';

function PositionsCard({
  state,
  className,
}: {
  state: PositionsState;
  className?: string;
}) {
  const [filter, setFilter] = useState<PositionFilter>('all');
  const { rows, isPending, isError } = state;
  const filtered = rows.filter(
    (r) => filter === 'all' || r.marketType === filter,
  );
  const shown = filtered.slice(0, POSITION_ROWS);
  const goToTradePage = useGoToTradePage();
  const riskOf = useRowRisk();
  const head = 'text-[11px] text-faint';
  return (
    <section
      className={cn(
        '@container min-w-0 rounded-lg border border-input bg-card p-4 md:p-4.5',
        className,
      )}
    >
      <div className='mb-3 flex min-w-0 flex-wrap items-center justify-between gap-2'>
        <h2 className='font-semibold text-[14px] md:text-[15px]'>
          {tNodes('misc-open-positions-v0', {
            v0: isPending || isError ? '' : ` (${rows.length})`,
          })}
        </h2>
        {!HOST.perpsOnly && rows.length > 0 && (
          <ToggleGroup
            type='single'
            size='sm'
            variant='outline'
            value={filter}
            onValueChange={(v) => v && setFilter(v as PositionFilter)}
          >
            <ToggleGroupItem value='all' className='h-7 px-2.5 text-[12px]'>
              {t('misc-all')}
            </ToggleGroupItem>
            <ToggleGroupItem value='perp' className='h-7 px-2.5 text-[12px]'>
              {t('order-perp')}
            </ToggleGroupItem>
            <ToggleGroupItem value='option' className='h-7 px-2.5 text-[12px]'>
              {t('shell-options')}
            </ToggleGroupItem>
          </ToggleGroup>
        )}
      </div>
      <PositionsStatus {...state} />
      {shown.length > 0 && (
        <div
          className={cn(
            '@xl:grid hidden gap-2 border-input border-b px-2 pb-2',
            POS_COLS,
          )}
        >
          <span className={head}>{t('misc-instrument')}</span>
          <span className={cn(head, '@3xl:block hidden text-right')}>
            {t('positions-position-size')}
          </span>
          <span className={cn(head, 'text-right')}>
            {t('perp-avg-entry-price')} / {t('positions-mark-price')}
          </span>
          <span className={cn(head, 'text-right')}>
            {t('misc-to-liquidation')}
          </span>
          <span className={cn(head, 'text-right')}>
            {t('misc-unrealized-pnl')}
          </span>
        </div>
      )}
      {shown.map((p, i) => {
        const risk = riskOf(p);
        const liq =
          risk.liqPct !== undefined ? `${truncFixed(risk.liqPct, 1)}%` : null;
        const liqTone = risk.danger ? 'text-down' : 'text-muted-foreground';
        const symbol = (
          <span className='flex min-w-0 items-center gap-1.5'>
            <span className='truncate font-semibold'>{p.symbol}</span>
            {p.tag && (
              <span
                className={cn(
                  'shrink-0 text-[10px]',
                  p.long ? 'text-up' : 'text-down',
                )}
              >
                {p.tag}
              </span>
            )}
            {risk.noSl && <NoSlBadge />}
          </span>
        );
        return (
          <PositionRow
            key={p.key}
            row={p}
            onOpen={goToTradePage}
            className={cn(
              'block w-full min-w-0 px-2 py-2.5 text-left',
              i < shown.length - 1 && 'border-border border-b',
            )}
          >
            <span className='flex @xl:hidden min-w-0 flex-col gap-1'>
              <span className='flex min-w-0 items-center justify-between gap-2 font-mono text-[12px]'>
                {symbol}
                <span
                  className={cn(
                    'shrink-0 font-semibold',
                    p.up ? 'text-up' : 'text-down',
                  )}
                >
                  {p.pnl}
                </span>
              </span>
              <span className='flex min-w-0 items-center justify-between gap-2 text-[11px] text-muted-foreground'>
                <span className='truncate'>
                  {p.sub} · {p.qty}
                  {liq && (
                    <span className={risk.danger ? 'text-down' : ''}>
                      {' '}
                      · {t('misc-to-liquidation')} {liq}
                    </span>
                  )}
                </span>
                {p.pnlPct && (
                  <span
                    className={cn(
                      'shrink-0 font-mono',
                      p.up ? 'text-up' : 'text-down',
                    )}
                  >
                    {p.pnlPct}
                  </span>
                )}
              </span>
            </span>
            <span
              className={cn(
                '@xl:grid hidden min-w-0 items-center gap-2 font-mono text-[12px]',
                POS_COLS,
              )}
            >
              <span className='min-w-0'>
                {symbol}
                <span className='block truncate font-sans text-[10px] text-faint'>
                  {p.sub}
                  <span className='@3xl:hidden'> · {p.qty}</span>
                </span>
              </span>
              <span className='@3xl:block hidden truncate text-right'>
                {p.qty}
              </span>
              <span className='min-w-0 text-right'>
                <span className='block truncate text-muted-foreground'>
                  {p.entry}
                </span>
                <span className='block truncate'>{p.mark}</span>
              </span>
              <span className='min-w-0 text-right'>
                <span className={cn('block truncate', liqTone)}>
                  {liq ?? (p.liquidationPrice ? '' : '—')}
                </span>
                {p.liquidationPrice && (
                  <span className='block truncate text-[10px] text-faint'>
                    {p.liquidationPrice}
                  </span>
                )}
              </span>
              <span
                className={cn(
                  'min-w-0 text-right',
                  p.up ? 'text-up' : 'text-down',
                )}
              >
                <span className='block truncate'>{p.pnl}</span>
                {p.pnlPct && (
                  <span className='block text-[10px]'>{p.pnlPct}</span>
                )}
              </span>
            </span>
          </PositionRow>
        );
      })}
      {filtered.length > POSITION_ROWS && (
        <div className='pt-3 text-center text-[11px] text-faint'>
          {tNodes('misc-showing-first-position-rows-v1', {
            POSITION_ROWS,
            v1: filtered.length,
          })}
        </div>
      )}
    </section>
  );
}

const ORDER_ROWS = 3;

function OrdersAlertsCard({ className }: { className?: string }) {
  const orders = useActivityOpenOrders();
  const triggers = useActivityTriggerOrders();
  const alerts = usePriceAlertsStore((s) =>
    s.loaded ? s.alerts.filter((a) => a.status === 'active').length : null,
  );
  const goToTradePage = useGoToTradePage();
  useReportLoadError('dash-orders', t('misc-orders-alerts'), {
    isError: orders.isError,
    refetch: orders.refetch,
  });
  const page = orders.data?.pages[0];
  const list = page?.orders ?? [];
  const latest = [...list]
    .sort((a, b) => b.createdTs - a.createdTs)
    .slice(0, ORDER_ROWS);
  const counts = [
    {
      label: t('misc-open-orders'),
      n: page ? `${list.length}${page.nextCursor ? '+' : ''}` : '—',
    },
    {
      label: t('misc-conditional-orders'),
      n: triggers.data
        ? String(
            triggers.data.exchangeSide.length +
              triggers.data.platformSide.length,
          )
        : '—',
    },
    {
      label: t('misc-price-alerts'),
      n: alerts === null ? '—' : String(alerts),
    },
  ];
  return (
    <Card title={t('misc-orders-alerts')} className={className}>
      <div className='grid grid-cols-3 gap-2'>
        {counts.map((c) => (
          <div
            key={c.label}
            className='min-w-0 rounded-md bg-background/60 px-2 py-2 text-center'
          >
            <div className='font-mono font-semibold text-[16px]'>{c.n}</div>
            <div className='truncate text-[11px] text-muted-foreground'>
              {c.label}
            </div>
          </div>
        ))}
      </div>
      <div className='mt-3 mb-1 text-[11px] text-faint'>
        {t('misc-latest-open-orders')}
      </div>
      {orders.isError ? (
        <LoadErrorLine
          className='py-2 text-[12px]'
          onRetry={() => void orders.refetch()}
        />
      ) : orders.isPending ? (
        <div className='animate-pulse py-2 text-[12px] text-faint'>…</div>
      ) : latest.length === 0 ? (
        <div className='py-2 text-[12px] text-muted-foreground'>
          {t('misc-no-open-orders')}
        </div>
      ) : (
        latest.map((o, i) => {
          const tradable =
            o.ref.marketType === 'perp' || o.ref.marketType === 'option';
          const body = (
            <>
              <span className='min-w-0 flex-1'>
                <span className='block truncate font-mono font-semibold text-[12px]'>
                  {displaySymbol(o.ref.symbol, { keepPerp: true })}
                </span>
                <span className='block truncate text-[10px] text-faint'>
                  {EXCHANGE_NAMES[o.ref.exchange] ?? o.ref.exchange} ·{' '}
                  {fmtQty(o.quantity)}
                </span>
              </span>
              <span className='shrink-0 text-right font-mono text-[12px]'>
                <span
                  className={cn(
                    'block',
                    o.side === 'buy' ? 'text-up' : 'text-down',
                  )}
                >
                  {o.side === 'buy' ? t('order-buy') : t('order-sell')}
                </span>
                <span className='block text-[10px] text-muted-foreground'>
                  {o.type === 'limit' && o.price
                    ? fmtPrice(o.price)
                    : t('order-market')}
                </span>
              </span>
            </>
          );
          const cls = cn(
            'flex w-full min-w-0 items-center gap-2 py-2 text-left',
            i < latest.length - 1 && 'border-border border-b',
          );
          return tradable ? (
            <button
              key={o.localOrderId}
              type='button'
              onClick={() => goToTradePage(o.ref)}
              className={cn(cls, 'rounded-md hover:bg-muted/50')}
            >
              {body}
            </button>
          ) : (
            <div key={o.localOrderId} className={cls}>
              {body}
            </div>
          );
        })
      )}
    </Card>
  );
}

function AccountsCard({ className }: { className?: string }) {
  const accountLimits = useAccountLimits();
  const { data } = usePortfolio();
  const { boundExchanges } = equityView(data);
  return (
    <Card title={t('misc-exchange-accounts')} className={className}>
      <div className='flex flex-col gap-2.5 text-[13px]'>
        {data?.accounts.map((a) => (
          <div
            key={a.accountId}
            className='flex min-w-0 items-center justify-between gap-2'
          >
            <span className='flex min-w-0 items-center gap-1.5'>
              <span
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                  a.equityError
                    ? 'bg-destructive'
                    : a.readOnly
                      ? 'bg-warning'
                      : 'bg-success'
                }`}
              />
              <span className='shrink-0 text-muted-foreground'>
                {EXCHANGE_NAMES[a.exchange] ?? a.exchange}
              </span>
              {a.apiKeyMasked && (
                <span className='truncate font-mono text-[11px] text-faint'>
                  {a.apiKeyMasked}
                </span>
              )}
              {a.readOnly && (
                <span className='shrink-0 text-[11px] text-warning'>
                  {t('exchange-read-only')}
                </span>
              )}
              {a.simulated && (
                <span className='shrink-0 text-[11px] text-warning'>
                  {t('shell-demo')}
                </span>
              )}
            </span>
            {a.equityError ? (
              <span className='shrink-0 text-[12px] text-destructive'>
                {EQUITY_ERROR_LABEL[a.equityError]}
              </span>
            ) : (
              <span className='shrink-0 font-mono'>{fmtUsd(a.equityUsd)}</span>
            )}
          </div>
        ))}
      </div>
      <Link
        to='/exchange-api'
        state={breadcrumbState({ label: t('shell-dashboard'), to: '/' })}
        className={cn(
          buttonVariants({ variant: 'outline', size: 'sm' }),
          'mt-3.5 h-auto min-h-8 w-full whitespace-normal border-dashed py-1.5 text-[12px] text-primary',
        )}
      >
        {bindEntryLabel(boundExchanges, accountLimits)}
      </Link>
    </Card>
  );
}

function fmtMarketPrice(v: string | undefined): string {
  if (v === undefined) return '—';
  const s = fmtPrice(v);
  return s === '—' ? s : `$${s}`;
}

function fmtChangePct(v: string | undefined): {
  text: string;
  tone: 'up' | 'down' | 'muted';
} {
  const n = Number(v);
  if (v === undefined || !Number.isFinite(n))
    return { text: '—', tone: 'muted' };
  return {
    text: `${n >= 0 ? '+' : '-'}${truncFixed(Math.abs(n), 2)}%`,
    tone: n > 0 ? 'up' : n < 0 ? 'down' : 'muted',
  };
}

function MarketsCard({ className }: { className?: string }) {
  const { data, isError, refetch } = useTickers('okx', MARKET_SYMBOLS);
  useReportLoadError('dash-markets', t('misc-markets-glance'), {
    isError,
    refetch,
  });
  const bySymbol = new Map((data ?? []).map((item) => [item.symbol, item]));
  return (
    <section
      className={cn(
        '@container min-w-0 rounded-lg border border-input bg-card p-4 md:p-4.5',
        className,
      )}
    >
      <div className='mb-3 flex min-w-0 items-center justify-between gap-2'>
        <h2 className='truncate font-semibold text-[14px] md:text-[15px]'>
          {t('misc-markets-glance')}
        </h2>
        {isError ? (
          <LoadErrorLine
            className='text-[11px]'
            onRetry={() => void refetch()}
          />
        ) : (
          <span className='shrink-0 text-[11px] text-faint'>
            {t('misc-24h-change')}
          </span>
        )}
      </div>
      <div className='grid @lg:grid-cols-4 grid-cols-2 gap-2 font-mono'>
        {MARKETS.map((m) => {
          const tk = bySymbol.get(m.symbol)?.ticker;
          const change = fmtChangePct(tk?.change24hPct);
          return (
            <div
              key={m.symbol}
              className='min-w-0 rounded-md border border-input bg-background p-3'
            >
              <div className='flex min-w-0 items-baseline gap-1 font-sans text-[11px] text-muted-foreground'>
                <span className='truncate'>{displaySymbol(m.symbol)}</span>
                {'tag' in m && (
                  <span className='shrink-0 text-faint'>{m.tag}</span>
                )}
              </div>
              <div className='mt-1 truncate font-semibold text-[15px]'>
                {fmtMarketPrice(tk?.last)}
              </div>
              <div
                className={`mt-0.5 text-[11px] ${
                  change.tone === 'up'
                    ? 'text-up'
                    : change.tone === 'down'
                      ? 'text-down'
                      : 'text-muted-foreground'
                }`}
              >
                {change.text}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function fmtSignedPct(v: number): string {
  return `${v >= 0 ? '+' : '-'}${truncFixed(Math.abs(v), 2)}%`;
}

export function hostOpportunities<T extends { kind: string }>(
  items: readonly T[],
  host: HostSurface = HOST,
): T[] {
  return items.filter(
    (o) => !host.perpsOnly || o.kind === 'funding_turned_negative',
  );
}

function OpportunitiesCard({ className }: { className?: string }) {
  const { data, isPending, isError, refetch } = useOpportunities();
  useReportLoadError('dash-opportunities', t('misc-todays-trade-ideas'), {
    isError,
    refetch,
  });
  const items = hostOpportunities(data ?? []);
  return (
    <Card title={t('misc-todays-trade-ideas')} className={className}>
      {isPending && (
        <div className='animate-pulse py-6 text-center text-[12px] text-faint'>
          {t('misc-scanning')}
        </div>
      )}
      {isError && (
        <div className='py-6 text-center'>
          <LoadErrorLine
            label={t('misc-opportunity-scan-unavailable-right-now')}
            onRetry={() => void refetch()}
          />
        </div>
      )}
      {!isPending && !isError && items.length === 0 && (
        <div className='py-6 text-center text-[12px] text-muted-foreground'>
          {t('misc-nothing-matches-today-check-back-later')}
        </div>
      )}
      {items.map((o, i) => {
        const gap = i < items.length - 1 ? 'mb-2' : '';
        if (o.kind === 'funding_turned_negative') {
          return (
            <FundingTurnedNegativeItem
              key={`${o.kind}:${o.underlying}`}
              item={o}
              className={gap}
            />
          );
        }
        const up = o.direction === 'up';
        return (
          <Link
            key={`${o.kind}:${o.underlying}`}
            to='/options'
            state={
              {
                direction: up ? 'call' : 'put',
                asset: o.underlying,
              } satisfies NoviceCarryState
            }
            className={`block rounded-md border border-input p-3 transition-colors hover:border-primary ${gap}`}
          >
            <div
              className={`font-semibold text-[12px] ${up ? 'text-up' : 'text-down'}`}
            >
              {tNodes('misc-v0-v1-steady-tier', {
                v0: o.underlying,
                v1: up ? t('order-call') : t('order-put'),
              })}
            </div>
            <div className='mt-1 text-[11px] text-muted-foreground'>
              {tNodes('misc-v0-option-needs-v2-move-break', {
                v0: o.days === 0 ? t('misc-expires-today') : `${o.days}D`,
                v1: up ? t('misc-up') : t('misc-down'),
                v2: fmtSignedPct(o.breakevenMovePct),
                v3:
                  o.impliedExpectedMovePct !== undefined &&
                  t('misc-implying-v0-move', {
                    v0: truncFixed(o.impliedExpectedMovePct, 2),
                  }),
              })}
            </div>
            <div className='mt-1 text-[10px] text-faint'>
              {tNodes('misc-based-last-24h-v0-data-from', {
                v0: fmtSignedPct(o.change24hPct),
              })}
            </div>
          </Link>
        );
      })}
    </Card>
  );
}

type FundingOpportunity = Extract<
  NonNullable<ReturnType<typeof useOpportunities>['data']>[number],
  { kind: 'funding_turned_negative' }
>;

function fmtFundingPct(rate: string): string {
  const pct = Number(rate) * 100;
  if (!Number.isFinite(pct)) return '—';
  return `${pct >= 0 ? '+' : '-'}${truncFixed(Math.abs(pct), 4)}%`;
}

function useMinuteNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function FundingTurnedNegativeItem({
  item,
  className,
}: {
  item: FundingOpportunity;
  className: string;
}) {
  const setPerpExchange = usePerpExchangeChoice();
  const now = useMinuteNow();
  const leftMin = Math.max(0, Math.floor((item.nextFundingTs - now) / 60_000));
  const settleIn =
    leftMin >= 60
      ? t('misc-settles-about-v0-h-v1-m', {
          v0: Math.floor(leftMin / 60),
          v1: leftMin % 60,
        })
      : t('misc-settles-about-v0-m', { v0: leftMin });
  return (
    <Link
      to='/perps'
      state={{ symbol: item.symbol } satisfies PerpCarryState}
      onClick={() => setPerpExchange('okx')}
      className={`block rounded-md border border-input p-3 transition-colors hover:border-primary ${className}`}
    >
      <div className='font-semibold text-[12px] text-down'>
        {t('misc-v0-funding-rate-turned-negative', { v0: item.underlying })}
      </div>
      <div className='mt-1 text-[11px] text-muted-foreground'>
        {t('misc-long-positions-receive-funding-mind-leverage')}
      </div>
      <div className='mt-1 text-[10px] text-faint'>
        {t('misc-basis-okx-v0-predicted-next-v1', {
          v0: displaySymbol(item.symbol, { keepPerp: true }),
          v1: fmtFundingPct(item.rate),
          v2: fmtFundingPct(item.lastSettledRate),
          v3: settleIn,
        })}
      </div>
    </Link>
  );
}

const DashboardEquity = HOST.DashboardEquity;
const DashboardWallet = HOST.DashboardWallet;
const DashboardTop = HOST.DashboardTop;

export function DashboardPage() {
  const positions = usePositionRows();
  const column = 'contents lg:flex lg:min-w-0 lg:flex-col lg:gap-4';
  return (
    <div className='mx-auto flex max-w-360 flex-col gap-3 px-4 py-4 md:gap-4 md:px-6 md:py-6'>
      <ExchangeConnectionAlert />
      <PageLoadAlert />
      {DashboardTop && <DashboardTop />}
      {HOST.onboardingTasks && <OnboardingStrip />}
      <AccountHero
        equity={DashboardEquity ? <DashboardEquity /> : <EquityBlock />}
        positions={positions}
      />
      <div className='grid min-w-0 grid-cols-1 gap-3 md:grid-cols-2 md:gap-4 lg:grid-cols-[minmax(0,1fr)_300px] xl:grid-cols-[minmax(0,1fr)_340px]'>
        <div className={column}>
          <PositionsCard state={positions} className='order-1 md:col-span-2' />
          <MarketsCard className='order-4 md:col-span-2' />
        </div>
        <div className={column}>
          <OrdersAlertsCard className='order-2' />
          {DashboardWallet ? (
            <DashboardWallet className='order-3' />
          ) : (
            <AccountsCard className='order-3' />
          )}
          <OpportunitiesCard className='order-5 md:col-span-2' />
        </div>
      </div>
    </div>
  );
}
