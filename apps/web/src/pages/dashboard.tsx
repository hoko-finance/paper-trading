import { displaySymbol } from '@hoko/schemas';
import {
  Carousel,
  CarouselContent,
  CarouselItem,
  CarouselNext,
  CarouselPrevious,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@hoko/ui';
import { CircleAlert } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ExchangeConnectionAlert } from '@/components/exchange-connection-alert';
import { breadcrumbState } from '@/components/page-breadcrumb';
import { HOST, type HostSurface } from '@/host-edition';
import { t } from '@/i18n';
import { tNodes } from '@/i18n/trans';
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
      cls: 'bg-up-muted text-up font-semibold',
    },
    {
      label: t('misc-options-buy-put'),
      to: '/options',
      state: { direction: 'put' } satisfies NoviceCarryState,
      cls: 'bg-down-muted text-down font-semibold',
    },
    { label: t('misc-perps-long-short'), to: '/perps', cls: '' },
    {
      label: t('misc-copy-trading'),
      to: '/copy-trading',
      cls: '',
      disabled: true,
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

function EquityCardDesktop() {
  const accountLimits = useAccountLimits();
  const { data, isPending, isError, refetch } = usePortfolio();
  const { missingCount, allMissing, boundExchanges } = equityView(data);
  useReportLoadError('dash-equity', t('misc-total-equity'), {
    isError,
    refetch,
  });
  return (
    <div className='rounded-lg border border-input bg-card p-4.5'>
      <div className='mb-2 text-[12px] text-muted-foreground'>
        {t('misc-total-equity')}
      </div>
      <div className='flex items-center gap-2'>
        <span
          className={`font-mono font-semibold text-[30px] ${isPending ? 'animate-pulse text-faint' : ''}`}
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
      <div className='my-4 h-px bg-input' />
      <div className='flex flex-col gap-2.5 text-[13px]'>
        {data?.accounts.map((a) => (
          <div
            key={a.accountId}
            className='flex items-center justify-between gap-2'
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
              <span className='font-mono'>{fmtUsd(a.equityUsd)}</span>
            )}
          </div>
        ))}
      </div>
      <Link
        to='/exchange-api'
        state={breadcrumbState({ label: t('shell-dashboard'), to: '/' })}
        className='mt-4 block rounded-md border border-input border-dashed p-2.25 text-center text-[12px] text-primary transition-colors hover:border-primary'
      >
        {bindEntryLabel(boundExchanges, accountLimits)}
      </Link>
    </div>
  );
}

function EquityCardMobile() {
  const accountLimits = useAccountLimits();
  const { data, isPending, isError, refetch } = usePortfolio();
  const { missingCount, allMissing, boundExchanges } = equityView(data);
  useReportLoadError('dash-equity', t('misc-total-equity'), {
    isError,
    refetch,
  });
  return (
    <div className='rounded-[10px] border border-input bg-card p-4'>
      <div className='text-[12px] text-muted-foreground'>
        {t('misc-total-equity')}
      </div>
      <div className='mt-1 flex items-center gap-2'>
        <span
          className={`font-mono font-semibold text-[28px] ${isPending ? 'animate-pulse text-faint' : ''}`}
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
          className='mt-1 text-[12px]'
          label={t('misc-total-equity-unavailable-right-now')}
          onRetry={() => void refetch()}
        />
      ) : allMissing ? (
        <div className='mt-1 text-[12px] text-warning'>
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
      {!!data?.accounts.length && (
        <div className='mt-3 flex flex-wrap gap-1.5 text-[11px] text-muted-foreground'>
          {data.accounts.map((a) => {
            const tags = [
              a.simulated && t('misc-demo'),
              a.readOnly && t('exchange-read-only'),
            ]
              .filter(Boolean)
              .join('·');
            const err = a.equityError;
            return (
              <span
                key={a.accountId}
                className={`rounded-[5px] border bg-background px-2 py-1 font-mono ${
                  err ? 'border-destructive/50' : 'border-input'
                }`}
              >
                {EXCHANGE_NAMES[a.exchange] ?? a.exchange}
                {tags && <span className='text-warning'>({tags})</span>}{' '}
                {err ? (
                  <span className='font-sans text-destructive'>
                    {EQUITY_ERROR_LABEL[err]}
                  </span>
                ) : (
                  <span>{fmtUsd(a.equityUsd, 0)}</span>
                )}
              </span>
            );
          })}
        </div>
      )}
      <Link
        to='/exchange-api'
        state={breadcrumbState({ label: t('shell-dashboard'), to: '/' })}
        className='mt-3 block rounded-md border border-input border-dashed py-2.5 text-center text-[12px] text-primary transition-colors hover:border-primary'
      >
        {bindEntryLabel(boundExchanges, accountLimits)}
      </Link>
    </div>
  );
}

function EntryGrid({ mobile }: { mobile?: boolean }) {
  return (
    <div
      className={
        mobile
          ? 'grid grid-cols-2 gap-2.5 text-center font-semibold text-[14px]'
          : 'grid grid-cols-2 gap-2 text-center text-[13px]'
      }
    >
      {ENTRIES.map((e) => {
        const shape = mobile ? 'rounded-[10px] py-[14px]' : 'rounded-md py-3';
        const skin =
          e.cls || (mobile ? 'bg-card border border-input' : 'bg-secondary');
        if (e.disabled) {
          return (
            <Tooltip key={e.label}>
              <TooltipTrigger
                type='button'
                aria-disabled
                className={`${shape} ${skin} aria-disabled:disabled-skin`}
              >
                {e.label}
              </TooltipTrigger>
              <TooltipContent side='bottom'>Coming soon</TooltipContent>
            </Tooltip>
          );
        }
        return (
          <Link
            key={e.label}
            to={e.to}
            state={e.state}
            className={`${shape} ${skin} ${mobile && !e.cls ? 'transition-colors hover:border-primary' : ''} hover:brightness-108`}
          >
            {e.label}
          </Link>
        );
      })}
    </div>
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

type TaskDone = Record<(typeof TASKS)[number]['key'], boolean>;

function useTaskProgress() {
  const { data, isPending } = useOnboardingTasks();
  const done: TaskDone = {
    bindExchange: data?.bindExchange ?? false,
    tpslTemplate: data?.tpslTemplate ?? false,
    firstTrade: data?.firstTrade ?? false,
  };
  return {
    isPending,
    done,
    doneCount: TASKS.filter((task) => done[task.key]).length,
    allDone: TASKS.every((task) => done[task.key]),
    next: TASKS.find((task) => !done[task.key]),
  };
}

function TasksCard() {
  const { isPending, done, doneCount, allDone } = useTaskProgress();
  if (isPending || allDone) return null;
  return (
    <div className='rounded-lg border border-input bg-card p-4.5'>
      <div className='mb-2 text-[12px] text-muted-foreground'>
        {tNodes('misc-getting-started-v0-v1', {
          v0: doneCount,
          v1: TASKS.length,
        })}
      </div>
      <div className='flex flex-col gap-1 text-[13px]'>
        {TASKS.map((task) =>
          done[task.key] ? (
            <span key={task.key} className='text-muted-foreground'>
              ✓ {task.label}
            </span>
          ) : (
            <Link
              key={task.key}
              to={task.to}
              state={breadcrumbState({ label: t('shell-dashboard'), to: '/' })}
              className='text-primary'
            >
              → {task.label}
            </Link>
          ),
        )}
      </div>
    </div>
  );
}

function TasksBannerMobile() {
  const { isPending, doneCount, next } = useTaskProgress();
  if (isPending || !next) return null;
  return (
    <Link
      to={next.to}
      state={breadcrumbState({ label: t('shell-dashboard'), to: '/' })}
      className='block rounded-[10px] border border-accent-border bg-accent px-4 py-3.5 text-[12px] text-muted-foreground transition-colors hover:border-primary'
    >
      <span className='font-semibold text-accent-foreground'>
        {tNodes('misc-getting-started-v0-v1', {
          v0: doneCount,
          v1: TASKS.length,
        })}
      </span>{' '}
      {t('misc-next-label', { label: next.label })}
    </Link>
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
          ref:
            p.ref.marketType === 'perp' || p.ref.marketType === 'option'
              ? p.ref
              : null,
          symbol: displaySymbol(p.ref.symbol, { keepPerp: true }),
          tag: p.leverage ? `${p.leverage}x` : null,
          up: pnl >= 0,
          absPnl: Math.abs(Number(p.unrealizedPnlUsd ?? p.unrealizedPnl)),
          sub: [
            MARKET_TYPE_LABELS[p.ref.marketType] ?? p.ref.marketType,
            EXCHANGE_NAMES[a.exchange] ?? a.exchange,
            p.liquidationPrice
              ? t('misc-liquidation-v0', { v0: fmtUsd(p.liquidationPrice) })
              : null,
          ]
            .filter(Boolean)
            .join(' · '),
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

function PositionsTable() {
  const state = usePositionRows();
  const { rows, isPending, isError } = state;
  const shown = rows.slice(0, POSITION_ROWS);
  const goToTradePage = useGoToTradePage();
  return (
    <div className='flex-1 rounded-lg border border-input bg-card p-4.5'>
      <div className='mb-3 flex justify-between'>
        <span className='font-semibold text-[15px]'>
          {tNodes('misc-open-positions-v0', {
            v0: isPending || isError ? '' : ` (${rows.length})`,
          })}
        </span>
      </div>
      <PositionsStatus {...state} />
      {shown.length > 0 && (
        <div className='grid grid-cols-[2fr_1fr_1fr_1fr_1.4fr] gap-2 border-input border-b px-3 pb-2 text-[11px] text-faint'>
          <span>{t('misc-instrument')}</span>
          <span className='text-right'>{t('positions-position-size')}</span>
          <span className='text-right'>{t('perp-avg-entry-price')}</span>
          <span className='text-right'>{t('positions-mark-price')}</span>
          <span className='text-right'>{t('misc-unrealized-pnl')}</span>
        </div>
      )}
      {shown.map((p, i) => (
        <PositionRow
          key={p.key}
          row={p}
          onOpen={goToTradePage}
          className={`grid w-full grid-cols-[2fr_1fr_1fr_1fr_1.4fr] items-center gap-2 p-3 text-left font-mono text-[12px] ${
            i < shown.length - 1 ? 'border-border border-b' : ''
          }`}
        >
          <span>
            <span className='font-semibold'>{p.symbol}</span>
            {p.tag && (
              <span
                className={`ml-1 text-[10px] ${p.up ? 'text-up' : 'text-down'}`}
              >
                {p.tag}
              </span>
            )}
            <br />
            <span className='text-[10px] text-faint'>{p.sub}</span>
          </span>
          <span className='text-right'>{p.qty}</span>
          <span className='text-right'>{p.entry}</span>
          <span className='text-right'>{p.mark}</span>
          <span className={`text-right ${p.up ? 'text-up' : 'text-down'}`}>
            {p.pnl}
            {p.pnlPct && (
              <>
                <br />
                <span className='text-[10px]'>{p.pnlPct}</span>
              </>
            )}
          </span>
        </PositionRow>
      ))}
      {rows.length > POSITION_ROWS && (
        <div className='pt-3 text-center text-[11px] text-faint'>
          {tNodes('misc-showing-first-position-rows-v1', {
            POSITION_ROWS,
            v1: rows.length,
          })}
        </div>
      )}
    </div>
  );
}

function PositionsListMobile() {
  const state = usePositionRows();
  const { rows, isPending, isError } = state;
  const shown = rows.slice(0, POSITION_ROWS);
  const goToTradePage = useGoToTradePage();
  return (
    <div className='rounded-[10px] border border-input bg-card p-4'>
      <div className='mb-2.5 flex justify-between'>
        <span className='font-semibold text-[14px]'>
          {tNodes('misc-open-positions-v0', {
            v0: isPending || isError ? '' : ` (${rows.length})`,
          })}
        </span>
      </div>
      <PositionsStatus {...state} />
      {shown.map((p, i) => (
        <PositionRow
          key={p.key}
          row={p}
          onOpen={goToTradePage}
          className={`block w-full py-2.5 text-left ${i < shown.length - 1 ? 'border-border border-b' : ''}`}
        >
          <div className='flex justify-between gap-2 font-mono font-semibold text-[12px]'>
            <span className='truncate'>
              {p.symbol}
              {p.tag && (
                <span className='ml-1 font-normal text-[10px] text-faint'>
                  {p.tag}
                </span>
              )}
            </span>
            <span className={`shrink-0 ${p.up ? 'text-up' : 'text-down'}`}>
              {p.pnlPct ?? p.pnl}
            </span>
          </div>
          <div className='mt-1 flex justify-between gap-2 text-[11px] text-muted-foreground'>
            <span className='truncate'>
              {p.sub} · {p.qty}
            </span>
            <span
              className={`shrink-0 font-mono ${p.up ? 'text-up' : 'text-down'}`}
            >
              {p.pnl}
            </span>
          </div>
        </PositionRow>
      ))}
      {rows.length > POSITION_ROWS && (
        <div className='pt-2 text-center text-[11px] text-faint'>
          {tNodes('misc-showing-first-position-rows-v1', {
            POSITION_ROWS,
            v1: rows.length,
          })}
        </div>
      )}
    </div>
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

function MarketsCard() {
  const { data, isError, refetch } = useTickers('okx', MARKET_SYMBOLS);
  useReportLoadError('dash-markets', t('misc-markets-glance'), {
    isError,
    refetch,
  });
  const bySymbol = new Map((data ?? []).map((item) => [item.symbol, item]));

  return (
    <div className='rounded-lg border border-input bg-card p-4.5'>
      <Carousel opts={{ align: 'start', containScroll: 'trimSnaps' }}>
        <div className='mb-3 flex items-center justify-between'>
          <span className='font-semibold text-[15px]'>
            {t('misc-markets-glance')}
          </span>
          <div className='flex items-center gap-2'>
            {isError ? (
              <LoadErrorLine
                className='text-[11px]'
                onRetry={() => void refetch()}
              />
            ) : (
              <span className='text-[11px] text-faint'>
                {t('misc-24h-change')}
              </span>
            )}
            <CarouselPrevious className='static size-6 translate-y-0' />
            <CarouselNext className='static size-6 translate-y-0' />
          </div>
        </div>
        <CarouselContent className='font-mono'>
          {MARKETS.map((m) => {
            const tk = bySymbol.get(m.symbol)?.ticker;
            const change = fmtChangePct(tk?.change24hPct);
            return (
              <CarouselItem key={m.symbol} className='basis-1/3'>
                <div className='rounded-md border border-input bg-background p-3'>
                  <div className='flex items-baseline gap-1 font-sans text-[11px] text-muted-foreground'>
                    <span className='truncate'>{displaySymbol(m.symbol)}</span>
                    {'tag' in m && <span className='text-faint'>{m.tag}</span>}
                  </div>
                  <div className='mt-1 font-semibold text-[15px]'>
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
              </CarouselItem>
            );
          })}
        </CarouselContent>
      </Carousel>
    </div>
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

function OpportunitiesCard() {
  const { data, isPending, isError, refetch } = useOpportunities();
  useReportLoadError('dash-opportunities', t('misc-todays-trade-ideas'), {
    isError,
    refetch,
  });
  const items = hostOpportunities(data ?? []);
  return (
    <div className='rounded-lg border border-input bg-card p-4.5'>
      <div className='mb-2.5 font-semibold text-[15px]'>
        {t('misc-todays-trade-ideas')}
      </div>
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
    </div>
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
const DashboardTop = HOST.DashboardTop;

export function DashboardPage() {
  return (
    <div className='mx-auto max-w-360 px-4 py-4 md:px-6 md:py-6'>
      <ExchangeConnectionAlert className='mb-3 md:mb-4' />
      <PageLoadAlert className='mb-3 md:mb-4' />
      {DashboardTop && <DashboardTop />}

      <div className='hidden grid-cols-[340px_1fr_340px] gap-4 md:grid'>
        <div className='flex flex-col gap-4'>
          {DashboardEquity ? <DashboardEquity /> : <EquityCardDesktop />}
          <div className='rounded-lg border border-input bg-card p-4.5'>
            <div className='mb-2.5 text-[12px] text-muted-foreground'>
              {t('misc-start-trading')}
            </div>
            <EntryGrid />
          </div>
          {HOST.onboardingTasks && <TasksCard />}
        </div>
        <div className='flex flex-col gap-4'>
          <PositionsTable />
          <MarketsCard />
        </div>
        <div className='flex flex-col gap-4'>
          <OpportunitiesCard />
        </div>
      </div>

      <div className='flex flex-col gap-3 md:hidden'>
        {DashboardEquity ? <DashboardEquity /> : <EquityCardMobile />}
        <EntryGrid mobile />
        <PositionsListMobile />
        {HOST.onboardingTasks && <TasksBannerMobile />}
      </div>
    </div>
  );
}
