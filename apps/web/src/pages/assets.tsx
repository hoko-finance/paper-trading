import type {
  Balance,
  ExchangeAccount,
  ExchangeId,
  FillAttribution,
  PositionCloseRow,
  PositionHistoryRow,
} from '@hoko/schemas';
import { cn, HoverCard, HoverCardContent, HoverCardTrigger } from '@hoko/ui';
import { ChevronDown } from 'lucide-react';
import {
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  useId,
  useRef,
  useState,
} from 'react';
import {
  FillHistoryTable,
  OrderHistoryTable,
} from '@/components/activity-tables';
import { ClosePnlValue } from '@/components/close-pnl-value';
import { ExactAmount } from '@/components/exact-amount';
import {
  FillAttributionToggle,
  OrderHistoryScopeNote,
} from '@/components/fill-attribution-toggle';
import { Hint } from '@/components/hint';
import { HistoryRangePicker } from '@/components/history-range-picker';
import { PageSizeSelect } from '@/components/page-size-select';
import { PositionPnlValue } from '@/components/review-pnl';
import { InfoTip } from '@/components/stat-row';
import { TradeNoteEntry, TradeNoteView } from '@/components/trade-note';
import { useMediaQuery } from '@/hooks/use-media-query';
import { HOST } from '@/host-edition';
import { joinSep, t } from '@/i18n';
import { tNodes } from '@/i18n/trans';
import { useActivityFills, useActivityOrderHistory } from '@/lib/activity';
import {
  type AccountAssets,
  type ExchangeAssetGroup,
  groupAssetsByExchange,
} from '@/lib/asset-groups';
import { fmtHourMinute, fmtMonthDay } from '@/lib/display-time';
import {
  EQUITY_ERROR_LABEL,
  useExchangeAccounts,
  usePortfolio,
} from '@/lib/exchange-accounts';
import { exchangeName } from '@/lib/exchanges';
import {
  type HistoryDays,
  type HistoryRange,
  rangeOfDays,
} from '@/lib/history-range';
import {
  LoadErrorLine,
  PageLoadAlert,
  useReportLoadError,
} from '@/lib/load-errors';
import { isBullishOnUnderlying, parseOptionSymbol } from '@/lib/option-format';
import { isResetClosed } from '@/lib/paper-reset-close';
import { fmtExactUsd, fmtSignedUsd, fmtUsd } from '@/lib/perp-format';
import { fmtClosePrice, fmtInstrumentPrice } from '@/lib/position-price';
import {
  unattributedNote,
  usePositionHistory,
  usePositionsSummary,
} from '@/lib/positions';
import { todayPnlDisplay } from '@/lib/today-pnl';
import { tradeAccountLabel } from '@/lib/trade-account';
import { truncFixed, truncTo } from '@/lib/truncate';

const MARKET_LABEL: Record<string, string> = {
  perp: t('order-perp'),
  option: t('shell-options'),
  spot: t('order-spot'),
};

function orDash(v: string | undefined, fmt: (s: string) => string): string {
  return v === undefined ? '—' : fmt(v);
}

function fmtPct(v: number | undefined): string {
  return v === undefined
    ? '—'
    : `${v < 0 ? '-' : ''}${truncFixed(Math.abs(v), 2)}%`;
}

function fmtQty(v: string): string {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  return truncTo(n, 8).toLocaleString('en-US', { maximumFractionDigits: 8 });
}

function fmtWhen(ts: number): string {
  return `${fmtMonthDay(ts)} ${fmtHourMinute(ts)}`;
}

function fmtDuration(ms: number): string {
  const min = Math.floor(ms / 60_000);
  if (min < 60) return t('positions-min-min', { min });
  const hr = Math.floor(min / 60);
  if (hr < 24) return t('positions-hr-h', { hr });
  return t('positions-v0', { v0: Math.floor(hr / 24) });
}

function excludedNote(
  totals:
    | { uncountedPositions: number; simulatedPositions: number }
    | undefined,
): string | undefined {
  if (!totals) return undefined;
  const parts = [
    totals.uncountedPositions > 0
      ? t('positions-uncountedpositions-not-converted-usd', {
          uncountedPositions: totals.uncountedPositions,
        })
      : null,
    totals.simulatedPositions > 0
      ? t('positions-simulatedpositions-demo', {
          simulatedPositions: totals.simulatedPositions,
        })
      : null,
  ].filter((v): v is string => v !== null);
  return parts.length
    ? t('positions-v0-not-included', { v0: parts.join(joinSep()) })
    : undefined;
}

function SummaryCards() {
  const portfolio = usePortfolio();
  const { data } = usePositionsSummary();
  const history = usePositionHistory();
  const totals = data?.totals;
  const stats = history.data?.pages[0]?.stats;
  const today = todayPnlDisplay(portfolio.data?.todayPnl);
  const accounts = portfolio.data?.accounts ?? [];
  const missing = accounts.filter((a) => a.equityUsd === undefined).length;
  const allMissing = accounts.length > 0 && missing === accounts.length;
  const demo = accounts.filter(
    (a) => a.simulated && a.equityUsd !== undefined,
  ).length;
  const totalNote = [
    missing > 0 && !allMissing
      ? t('positions-missing-account-unavailable-not-included', { missing })
      : null,
    demo > 0 ? t('positions-includes-demo-demo-account', { demo }) : null,
  ].filter((v): v is string => v !== null);
  return (
    <div className='grid grid-cols-2 gap-3 md:grid-cols-4'>
      <Card
        label={t('misc-total-equity')}
        value={
          !portfolio.data || allMissing ? '—' : fmtUsd(portfolio.data.totalUsd)
        }
        note={totalNote.length ? totalNote.join(joinSep()) : undefined}
      />
      <Card
        label={t('positions-todays-pnl')}
        value={orDash(today.pnlUsd, fmtSignedUsd)}
        tone={pnlTone(today.pnlUsd)}
        note={today.note}
        tip={today.tip}
      />
      <Card
        label={t('positions-unrealized-pnl')}
        value={orDash(totals?.unrealizedPnlUsd, fmtSignedUsd)}
        tone={pnlTone(totals?.unrealizedPnlUsd)}
        note={excludedNote(totals)}
      />
      <Card
        label={t('positions-realized-pnl')}
        value={<SignedUsdStat v={stats?.realizedPnlUsd} />}
        tone={pnlTone(stats?.realizedPnlUsd)}
        note={[
          t('positions-all-time-incl-fees-funding'),
          ...(stats && stats.fundingUnknown > 0
            ? [t('positions-some-positions-funding-unknown')]
            : []),
        ]}
      />
    </div>
  );
}

function SignedUsdStat({ v }: { v: string | undefined }) {
  if (v === undefined) return <>—</>;
  return (
    <ExactAmount
      display={fmtSignedUsd(v)}
      exact={fmtExactUsd(v, { signed: true })}
    />
  );
}

function pnlTone(v: string | undefined): 'up' | 'down' | 'muted' {
  if (v === undefined) return 'muted';
  return Number(v) >= 0 ? 'up' : 'down';
}

function Card({
  label,
  value,
  note,
  tone = 'muted',
  className,
  tip,
}: {
  label: string;
  value: ReactNode;
  note?: ReactNode | string[];
  tip?: string;
  tone?: 'up' | 'down' | 'muted';
  className?: string;
}) {
  return (
    <div
      className={cn('rounded-lg border border-input bg-card p-3.5', className)}
    >
      <div className='flex items-center gap-1 text-[11px] text-faint'>
        {label}
        {tip && <InfoTip text={tip} />}
      </div>
      <div
        className={cn(
          'mt-1 font-mono font-semibold text-[17px]',
          tone === 'up' && 'text-up',
          tone === 'down' && 'text-down',
        )}
      >
        {value}
      </div>
      {Array.isArray(note) ? (
        note.map((n) => (
          <div key={n} className='mt-0.5 text-[10px] text-faint'>
            {n}
          </div>
        ))
      ) : note ? (
        <div className='mt-0.5 text-[10px] text-faint'>{note}</div>
      ) : null}
    </div>
  );
}

const ASSETS_COLS = 'grid-cols-[1.6fr_repeat(4,1fr)_16px]';

function CurrencyCell({
  exchange,
  balance,
}: {
  exchange: ExchangeId;
  balance: Balance;
}) {
  return (
    <>
      <span className='font-semibold'>{balance.currency}</span>
      {exchange === 'bitget' && (
        <Hint
          className='ml-1.5 text-[10px] text-faint'
          text={t('positions-bitget-balances-shown-one-usdt-valued')}
        >
          {t('positions-valued')}
        </Hint>
      )}
    </>
  );
}

function DemoBadge() {
  return (
    <span className='ml-1.5 text-[10px] text-warning'>{t('shell-demo')}</span>
  );
}

function UsdSum({ v, unvalued }: { v: number; unvalued: number }) {
  if (unvalued === 0) return <>{fmtUsd(v)}</>;
  return (
    <Hint text={t('positions-unvalued-coins-not-included', { unvalued })}>
      {fmtUsd(v)}*
    </Hint>
  );
}

function accountName(
  a: AccountAssets['account'],
  rows: readonly ExchangeAccount[] | undefined,
): string {
  const row = rows?.find((r) => r.id === a.accountId);
  return row
    ? tradeAccountLabel(row)
    : a.apiKeyMasked || a.accountId.slice(0, 6);
}

function GroupRow({
  g,
  grandTotal,
  open,
  onToggle,
}: {
  g: ExchangeAssetGroup;
  grandTotal: number;
  open: boolean;
  onToggle: () => void;
}) {
  const meta = t('positions-accounts-coins', {
    accounts: g.accounts.length,
    coins: g.coins,
  });
  const known = g.failedAccounts < g.accounts.length;
  const usd = (v: number) => (known ? fmtUsd(v) : '—');
  const value = known ? (
    <UsdSum v={g.sums.value} unvalued={g.sums.unvalued} />
  ) : (
    '—'
  );
  const share =
    known && grandTotal > 0
      ? fmtPct((g.sums.value / grandTotal) * 100)
      : undefined;
  const failed =
    g.failedAccounts > 0
      ? t('positions-missing-account-unavailable-not-included', {
          missing: g.failedAccounts,
        })
      : undefined;
  const chevron = (
    <ChevronDown
      aria-hidden
      className={cn(
        'size-4 shrink-0 text-muted-foreground transition-transform',
        open && 'rotate-180',
      )}
    />
  );
  return (
    <button
      type='button'
      aria-expanded={open}
      aria-label={`${exchangeName(g.exchange)} · ${open ? t('positions-collapse') : t('positions-expand')}`}
      onClick={onToggle}
      className='block w-full border-border border-b text-left hover:bg-secondary/40'
    >
      <div
        className={cn(
          'hidden items-center gap-2 px-3 py-3 font-mono text-[12px] md:grid',
          ASSETS_COLS,
        )}
      >
        <span className='min-w-0 font-sans'>
          <span className='font-semibold text-[13px]'>
            {exchangeName(g.exchange)}
          </span>
          {g.simulated && <DemoBadge />}
          <span className='ml-2 text-[11px] text-faint'>{meta}</span>
          {failed && (
            <span className='ml-2 text-[11px] text-warning'>{failed}</span>
          )}
        </span>
        <span />
        <span className='text-right'>{usd(g.sums.available)}</span>
        <span className='text-right text-muted-foreground'>
          {usd(g.sums.frozen)}
        </span>
        <span className='text-right'>
          <span className='font-semibold'>{value}</span>
          {share && (
            <span className='block text-[10px] text-faint'>
              {t('positions-share-of-total', { pct: share })}
            </span>
          )}
        </span>
        {chevron}
      </div>
      <div className='flex items-center gap-2 p-3 md:hidden'>
        <div className='min-w-0 flex-1'>
          <div className='flex items-baseline justify-between gap-2'>
            <span className='truncate'>
              <span className='font-semibold text-[13px]'>
                {exchangeName(g.exchange)}
              </span>
              {g.simulated && <DemoBadge />}
            </span>
            <span className='shrink-0 font-mono font-semibold text-[13px]'>
              {value}
            </span>
          </div>
          <div className='mt-1 flex items-baseline justify-between gap-2 text-[11px] text-faint'>
            <span className={cn('truncate', failed && 'text-warning')}>
              {failed ?? meta}
            </span>
            <span className='shrink-0 font-mono'>
              {t('positions-avail-in-use', {
                available: usd(g.sums.available),
                frozen: usd(g.sums.frozen),
              })}
            </span>
          </div>
        </div>
        {chevron}
      </div>
    </button>
  );
}

function AccountRow({ a, name }: { a: AccountAssets; name: string }) {
  const label = (
    <>
      <span className='font-sans text-[12px]'>{name}</span>
      {a.account.readOnly && (
        <span className='ml-1.5 text-[10px] text-faint'>
          {t('exchange-read-only')}
        </span>
      )}
      {a.failed && (
        <span className='ml-2 font-sans text-[11px] text-warning'>
          {t('positions-balances-unavailable-reason', {
            reason: a.account.equityError
              ? EQUITY_ERROR_LABEL[a.account.equityError]
              : t('exchange-temporarily-unreachable'),
          })}
        </span>
      )}
    </>
  );
  const usd = (v: number) => (a.failed ? '—' : fmtUsd(v));
  return (
    <div className='border-border/60 border-b bg-secondary/20'>
      <div
        className={cn(
          'hidden items-center gap-2 px-3 py-2 font-mono text-[12px] text-muted-foreground md:grid',
          ASSETS_COLS,
        )}
      >
        <span className='min-w-0 truncate pl-4 text-foreground'>{label}</span>
        <span />
        <span className='text-right'>{usd(a.sums.available)}</span>
        <span className='text-right'>{usd(a.sums.frozen)}</span>
        <span className='text-right text-foreground'>
          {a.failed ? (
            '—'
          ) : (
            <UsdSum v={a.sums.value} unvalued={a.sums.unvalued} />
          )}
        </span>
        <span />
      </div>
      <div className='flex items-baseline justify-between gap-2 py-2 pr-3 pl-6 md:hidden'>
        <span className='min-w-0 truncate'>{label}</span>
        {!a.failed && (
          <span className='shrink-0 font-mono text-[12px]'>
            <UsdSum v={a.sums.value} unvalued={a.sums.unvalued} />
          </span>
        )}
      </div>
    </div>
  );
}

function CoinRow({
  exchange,
  balance,
}: {
  exchange: ExchangeId;
  balance: Balance;
}) {
  return (
    <div className='border-border/60 border-b'>
      <div
        className={cn(
          'hidden gap-2 px-3 py-2.5 font-mono text-[12px] md:grid',
          ASSETS_COLS,
        )}
      >
        <span className='pl-8'>
          <CurrencyCell exchange={exchange} balance={balance} />
        </span>
        <span className='text-right'>{fmtQty(balance.total)}</span>
        <span className='text-right'>{fmtQty(balance.available)}</span>
        <span className='text-right text-muted-foreground'>
          {fmtQty(balance.frozen)}
        </span>
        <span className='text-right'>{orDash(balance.usdValue, fmtUsd)}</span>
        <span />
      </div>
      <div className='py-2.5 pr-3 pl-10 md:hidden'>
        <div className='flex items-baseline justify-between gap-2 font-mono text-[12px]'>
          <span className='truncate'>
            <CurrencyCell exchange={exchange} balance={balance} />
          </span>
          <span className='shrink-0'>{orDash(balance.usdValue, fmtUsd)}</span>
        </div>
        <div className='mt-1 truncate text-right font-mono text-[11px] text-faint'>
          {t('positions-total-total-avail-available', {
            total: fmtQty(balance.total),
            available: fmtQty(balance.available),
          })}
        </div>
      </div>
    </div>
  );
}

function AssetsSection() {
  const { data, isPending, isError, refetch } = usePortfolio();
  const { data: accountRows } = useExchangeAccounts();
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  useReportLoadError('assets-balances', t('shell-assets'), {
    isError,
    refetch,
  });
  if (isPending) {
    return (
      <div className='animate-pulse py-10 text-center text-[13px] text-faint'>
        {t('positions-loading-assets')}
      </div>
    );
  }
  if (isError) {
    return (
      <div className='py-10 text-center'>
        <LoadErrorLine
          label={t('positions-assets-unavailable-right-now')}
          onRetry={() => void refetch()}
        />
      </div>
    );
  }
  const groups = groupAssetsByExchange(data.accounts);
  const grandTotal = groups.reduce((s, g) => s + g.sums.value, 0);
  const toggle = (key: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  return (
    <>
      {groups.length === 0 ? (
        <Empty text={t('positions-no-assets')} />
      ) : (
        <>
          <div
            className={cn(
              'hidden gap-2 border-input border-b px-3 py-2 text-[11px] text-faint md:grid',
              ASSETS_COLS,
            )}
          >
            <span>
              <Hint text={t('positions-usd-converted-at-each-coin-value')}>
                {t('positions-name-col')}
              </Hint>
            </span>
            <span className='text-right'>{t('positions-total')}</span>
            <span className='text-right'>{t('perp-available')}</span>
            <span className='text-right'>
              <Hint text={t('positions-held-open-orders-position-margin-etc')}>
                {t('positions-use')}
              </Hint>
            </span>
            <span className='text-right'>{t('positions-value-usd')}</span>
            <span />
          </div>
          {groups.map((g) => {
            const isOpen = open.has(g.key);
            return (
              <div key={g.key}>
                <GroupRow
                  g={g}
                  grandTotal={grandTotal}
                  open={isOpen}
                  onToggle={() => toggle(g.key)}
                />
                {isOpen &&
                  g.accounts.map((a) => (
                    <div key={a.account.accountId}>
                      <AccountRow
                        a={a}
                        name={accountName(a.account, accountRows)}
                      />
                      {a.balances.map((b) => (
                        <CoinRow
                          key={b.currency}
                          exchange={g.exchange}
                          balance={b}
                        />
                      ))}
                    </div>
                  ))}
              </div>
            );
          })}
        </>
      )}
    </>
  );
}

function SideTag({
  r,
}: {
  r: { marketType: string; symbol: string; side: 'long' | 'short' };
}) {
  const opt = r.marketType === 'option' ? parseOptionSymbol(r.symbol) : null;
  const bullish = isBullishOnUnderlying(r.side, opt?.isPut ?? false);
  return (
    <span
      className={cn('ml-1.5 text-[10px]', bullish ? 'text-up' : 'text-down')}
    >
      {bullish ? t('positions-long') : t('positions-short')}
      {opt ? `·${opt.kind}` : ''}
    </span>
  );
}

function CloseKindTag({
  kind,
  reset = false,
}: {
  kind: PositionCloseRow['closeKind'];
  reset?: boolean;
}) {
  if (reset && kind === 'reconcile') return <ResetClosedTag />;
  if (kind === 'settlement') {
    return (
      <Hint
        className='ml-1.5 text-[10px] text-muted-foreground'
        text={t('positions-contract-expired-settled-settlement-price-p')}
      >
        {t('order-settled-expiry')}
      </Hint>
    );
  }
  if (kind === 'reconcile') {
    return (
      <Hint
        className='ml-1.5 text-[10px] text-warning'
        text={t('positions-part-position-gone-exchange-but-matching')}
      >
        {t('positions-reconciled-out')}
      </Hint>
    );
  }
  return null;
}

function ResetClosedTag() {
  return (
    <Hint
      className='ml-1.5 text-[10px] text-muted-foreground'
      text={t('paper-reset-closed-tip')}
    >
      {t('paper-reset-closed')}
    </Hint>
  );
}

function PositionSymbol({
  r,
  reset,
  note,
}: {
  r: PositionHistoryRow;
  reset: boolean;
  note?: ReactNode;
}) {
  const kinds = new Set(r.closes.map((c) => c.closeKind));
  return (
    <>
      <span className='font-semibold'>{r.symbol}</span>
      {note}
      <SideTag r={r} />
      {r.marketType === 'perp' && (
        <span className='ml-1.5 text-[10px] text-faint'>
          {r.marginMode === 'isolated'
            ? t('positions-isolated')
            : t('positions-cross')}
        </span>
      )}
      {r.source === 'genesis' && (
        <span className='ml-1.5 text-[10px] text-warning'>
          {t('positions-unknown-origin')}
        </span>
      )}
      {kinds.has('settlement') && <CloseKindTag kind='settlement' />}
      {kinds.has('reconcile') && (
        <CloseKindTag kind='reconcile' reset={reset} />
      )}
    </>
  );
}

function PositionSub({ r }: { r: PositionHistoryRow }) {
  return (
    <span className='font-sans text-[10px] text-faint'>
      {tNodes('positions-v0-v1-held-v2-v3', {
        v0: MARKET_LABEL[r.marketType] ?? r.marketType,
        v1: exchangeName(r.exchange),
        v2: fmtDuration(r.holdingMs),
        v3: fmtWhen(r.closedAt),
      })}
    </span>
  );
}

function positionClosePrice(r: PositionHistoryRow): string {
  const settled = r.closes.some((c) => c.closeKind === 'settlement');
  if (r.marketType === 'option' && settled) {
    const only = r.closes.length === 1 ? r.closes[0] : undefined;
    return only ? fmtClosePrice(only) : '—';
  }
  return fmtInstrumentPrice(r, r.closePrice);
}

function ClosesToggle({
  r,
  open,
  controls,
  onToggle,
}: {
  r: PositionHistoryRow;
  open: boolean;
  controls: string;
  onToggle: () => void;
}) {
  return (
    <button
      type='button'
      aria-expanded={open}
      aria-controls={controls}
      onClick={onToggle}
      className='tap-area ml-1.5 inline-flex items-center gap-0.5 align-middle text-[10px] text-primary'
    >
      <span className='sr-only'>
        {`${open ? t('positions-hide') : t('positions-show')} `}
      </span>
      {t('positions-closes-n', { n: r.closes.length })}
      <ChevronDown
        aria-hidden
        className={cn('size-3 transition-transform', open && 'rotate-180')}
      />
    </button>
  );
}

function CloseRows({
  r,
  id,
  reset,
}: {
  r: PositionHistoryRow;
  id: string;
  reset: boolean;
}) {
  return (
    <div
      id={id}
      className='divide-y divide-border border-border border-b bg-secondary/40'
    >
      {r.closes.map((c) => {
        const known = c.realizedPnlUsd !== undefined;
        const up = known && Number(c.realizedPnlUsd) >= 0;
        const tone = !known ? 'text-faint' : up ? 'text-up' : 'text-down';
        return (
          <div key={c.id}>
            <div className='hidden grid-cols-[1.6fr_repeat(5,1fr)] gap-2 px-3 py-2 font-mono text-[11px] md:grid md:items-center'>
              <span className='pl-4 font-sans text-faint'>
                {fmtWhen(c.closedAt)}
                {c.parts > 1 && (
                  <Hint
                    className='ml-1.5 text-[10px] text-faint'
                    text={t('positions-close-combines-parts-fill-lot-entries', {
                      parts: c.parts,
                    })}
                  >
                    {t('positions-parts-merged', { parts: c.parts })}
                  </Hint>
                )}
                <CloseKindTag kind={c.closeKind} reset={reset} />
              </span>
              <span className='text-right'>{fmtQty(c.qty)}</span>
              <span className='text-right'>
                {fmtInstrumentPrice(c, c.entryPrice)}
              </span>
              <span className='text-right'>
                {c.closeKind === 'settlement' && c.marketType === 'option' ? (
                  <Hint
                    text={t('positions-underlying-index-price-settlement-usd')}
                  >
                    {fmtClosePrice(c)}
                  </Hint>
                ) : (
                  fmtClosePrice(c)
                )}
              </span>
              <span className='text-right text-muted-foreground'>
                {fmtDuration(c.holdingMs)}
              </span>
              <span className={cn('text-right', tone)}>
                <ClosePnlValue r={c} />
              </span>
            </div>
            <div className='flex items-baseline justify-between gap-2 px-3 py-2 text-[11px] md:hidden'>
              <span className='truncate text-faint'>
                {fmtWhen(c.closedAt)}
                <CloseKindTag kind={c.closeKind} reset={reset} />
              </span>
              <span className='shrink-0 font-mono'>
                {fmtQty(c.qty)} @ {fmtClosePrice(c)}
                <span className={cn('ml-2', tone)}>
                  <ClosePnlValue r={c} sheet />
                </span>
              </span>
            </div>
          </div>
        );
      })}
    </div>
  );
}

const HOVER_POINTER_QUERY = '(hover: hover) and (pointer: fine)';

const NOTE_HOVER_OPEN_MS = 400;
const NOTE_HOVER_CLOSE_MS = 150;

export function ReviewRow({
  r,
  reset = false,
}: {
  r: PositionHistoryRow;
  reset?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const closesId = useId();
  const known = r.realizedPnlUsd !== undefined;
  const up = known && Number(r.realizedPnlUsd) >= 0;
  const tone = !known ? 'text-faint' : up ? 'text-up' : 'text-down';
  const expandable = r.closes.length > 1;
  const toggle = expandable ? (
    <ClosesToggle
      r={r}
      open={open}
      controls={closesId}
      onToggle={() => setOpen((v) => !v)}
    />
  ) : null;
  const onRowClick = (e: MouseEvent<HTMLDivElement>) => {
    const target = e.target as Element;
    if (!e.currentTarget.contains(target)) return;
    if (target.closest('button, a, [role="button"]')) return;
    setOpen((v) => !v);
  };
  const rowClick = expandable
    ? { onClick: onRowClick, className: 'cursor-pointer hover:bg-secondary/30' }
    : { onClick: undefined, className: '' };

  const hasNotes = r.notes.length > 0;
  const canHover = useMediaQuery(HOVER_POINTER_QUERY);
  const subtitle = `${r.symbol} ${MARKET_LABEL[r.marketType] ?? r.marketType}`;
  const noteTarget = { kind: 'position', anchorLotId: r.id } as const;
  const [noteLayerOpen, setNoteLayerOpen] = useState(false);
  const [hoverOpen, setHoverOpen] = useState(false);
  const mouseOver = useRef(false);
  const layerUsed = useRef(false);
  const trackPointer = (e: PointerEvent<HTMLDivElement>) => {
    mouseOver.current = e.pointerType !== 'touch';
  };
  const onNoteLayerChange = (layerOpen: boolean) => {
    setNoteLayerOpen(layerOpen);
    layerUsed.current = true;
    setHoverOpen(false);
  };
  const onHoverOpenChange = (next: boolean) =>
    setHoverOpen(
      next && hasNotes && canHover && mouseOver.current && !layerUsed.current,
    );

  return (
    <div>
      <HoverCard
        open={hoverOpen && hasNotes && !noteLayerOpen}
        onOpenChange={onHoverOpenChange}
        openDelay={NOTE_HOVER_OPEN_MS}
        closeDelay={NOTE_HOVER_CLOSE_MS}
      >
        <HoverCardTrigger asChild>
          {/* biome-ignore lint/a11y/noStaticElementInteractions: keyboard path is the toggle button inside; see onRowClick */}
          {/* biome-ignore lint/a11y/useKeyWithClickEvents: same */}
          <div
            onClick={rowClick.onClick}
            onPointerEnter={(e) => {
              trackPointer(e);
              layerUsed.current = false;
            }}
            onPointerMove={trackPointer}
            onPointerLeave={() => {
              mouseOver.current = false;
            }}
            className={cn(
              'group hidden grid-cols-[1.6fr_repeat(5,1fr)] gap-2 border-border border-b p-3 font-mono text-[12px] md:grid md:items-center',
              rowClick.className,
            )}
          >
            <span>
              <PositionSymbol
                r={r}
                reset={reset}
                note={
                  <TradeNoteEntry
                    notes={r.notes}
                    target={noteTarget}
                    subtitle={subtitle}
                    addable={canHover}
                    onOpenChange={onNoteLayerChange}
                    className={cn(
                      'ml-1.5',
                      !hasNotes &&
                        'opacity-0 focus-visible:opacity-100 group-hover:opacity-100',
                    )}
                  />
                }
              />
              {toggle}
              <br />
              <PositionSub r={r} />
            </span>
            <span className='text-right'>{fmtQty(r.qty)}</span>
            <span className='text-right'>
              {fmtInstrumentPrice(r, r.entryPrice)}
            </span>
            <span className='text-right'>{positionClosePrice(r)}</span>
            <span className='text-right text-muted-foreground'>
              {fmtDuration(r.holdingMs)}
            </span>
            <span className={cn('text-right', tone)}>
              {reset ? (
                <span className='font-sans text-[11px]'>
                  {t('paper-reset-closed')}
                </span>
              ) : (
                <PositionPnlValue r={r} />
              )}
            </span>
          </div>
        </HoverCardTrigger>
        <HoverCardContent
          side='bottom'
          align='start'
          sideOffset={2}
          className='ml-3 w-80 font-sans'
        >
          <div className='mb-2 font-mono text-[11px] text-muted-foreground'>
            {subtitle}
          </div>
          <TradeNoteView notes={r.notes} compact />
        </HoverCardContent>
      </HoverCard>

      {/* biome-ignore lint/a11y/noStaticElementInteractions: keyboard path is the toggle button inside; see onRowClick */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: same */}
      <div
        onClick={rowClick.onClick}
        className={cn(
          'border-border border-b p-3 md:hidden',
          rowClick.className,
        )}
      >
        <div className='flex items-baseline justify-between gap-2 font-mono text-[13px]'>
          <span className='truncate'>
            <PositionSymbol
              r={r}
              reset={reset}
              note={
                <TradeNoteEntry
                  notes={r.notes}
                  target={noteTarget}
                  subtitle={subtitle}
                  className='ml-1.5'
                />
              }
            />
          </span>
          <span className={cn('shrink-0', tone)}>
            {reset ? t('paper-reset-closed') : <PositionPnlValue r={r} sheet />}
          </span>
        </div>
        <div className='mt-1 flex items-baseline justify-between gap-2 text-[11px] text-faint'>
          <span className='truncate'>
            <PositionSub r={r} />
          </span>
          <span className='shrink-0 font-mono'>
            {fmtQty(r.qty)} · {fmtInstrumentPrice(r, r.entryPrice)} →{' '}
            {positionClosePrice(r)}
          </span>
        </div>
        {toggle && <div className='mt-1'>{toggle}</div>}
      </div>
      {expandable && open && <CloseRows r={r} id={closesId} reset={reset} />}
    </div>
  );
}

function ReviewSection({
  market,
  range,
}: {
  market: MarketFilter;
  range: HistoryRange;
}) {
  const {
    data,
    isPending,
    isError,
    refetch,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
  } = usePositionHistory({
    ...(market === 'all' ? {} : { marketType: market }),
    range,
  });
  const ranged = range.fromTs !== undefined || range.toTs !== undefined;
  const resets = useResetBoundaries();
  useReportLoadError('positions-review', t('positions-review'), {
    isError,
    refetch,
  });
  const stats = data?.pages[0]?.stats;
  const rows = data?.pages.flatMap((p) => p.rows) ?? [];
  const note = [
    unattributedNote(stats),
    stats && stats.fundingUnknown > 0
      ? t('positions-funding-unknown-perp-positions-pnl-excludes', {
          n: stats.fundingUnknown,
        })
      : null,
  ].filter((n): n is string => Boolean(n));

  return (
    <>
      <div className='border-input border-b p-3.5'>
        <div className='grid grid-cols-2 gap-3 md:grid-cols-4'>
          <Card
            label={t('positions-cumulative-realized-pnl')}
            value={<SignedUsdStat v={stats?.realizedPnlUsd} />}
            tone={
              stats && Number(stats.realizedPnlUsd) >= 0
                ? 'up'
                : stats
                  ? 'down'
                  : 'muted'
            }
            note={t('positions-incl-fees-funding')}
            tip={t('positions-realized-pnl-closed-pnl-fees-funding-p')}
          />
          <Card
            label={t('positions-win-rate')}
            value={fmtPct(stats?.winRatePct)}
            note={
              stats
                ? t('positions-wins-w-losses-l', {
                    wins: stats.wins,
                    losses: stats.losses,
                  })
                : undefined
            }
          />
          <Card
            label={t('positions-avg-win-loss-ratio')}
            value={
              stats?.payoffRatio === undefined
                ? '—'
                : `${truncFixed(stats.payoffRatio, 2)}`
            }
            note={
              stats?.avgWinUsd && stats?.avgLossUsd ? (
                <ExactAmount
                  className='tap-area'
                  display={t('positions-avg-win-v0-avg-loss-v1', {
                    v0: fmtUsd(stats.avgWinUsd),
                    v1: fmtUsd(stats.avgLossUsd),
                  })}
                  exact={t('positions-avg-win-v0-avg-loss-v1', {
                    v0: fmtExactUsd(stats.avgWinUsd),
                    v1: fmtExactUsd(stats.avgLossUsd),
                  })}
                />
              ) : undefined
            }
          />
          <Card
            label={t('positions-attributed-positions')}
            value={stats ? String(stats.attributed) : '—'}
            note={note.length ? note : undefined}
          />
        </div>
      </div>

      {isPending && (
        <div className='animate-pulse py-8 text-center text-[13px] text-faint'>
          {t('positions-loading-review')}
        </div>
      )}
      {isError && (
        <div className='py-8 text-center'>
          <LoadErrorLine
            label={t('positions-closed-trades-unavailable-right-now')}
            onRetry={() => void refetch()}
          />
        </div>
      )}
      {!isPending && !isError && rows.length === 0 && (
        <div className='py-8 text-center text-[13px] text-muted-foreground'>
          {ranged
            ? t('positions-nothing-in-this-date-range')
            : t('positions-no-closed-positions-yet')}
        </div>
      )}
      {rows.length > 0 && (
        <>
          <div className='flex items-center justify-end border-input border-b px-3 py-2'>
            <PageSizeSelect />
          </div>
          <div className='hidden grid-cols-[1.6fr_repeat(5,1fr)] gap-2 border-input border-b px-3 py-2 text-[11px] text-faint md:grid'>
            <span>{t('misc-instrument')}</span>
            <span className='text-right'>{t('order-quantity')}</span>
            <span className='text-right'>
              {t('positions-entry-price-short')}
            </span>
            <span className='text-right'>{t('positions-exit-price')}</span>
            <span className='text-right'>{t('positions-holding-time')}</span>
            <span className='text-right'>{t('positions-realized-pnl')}</span>
          </div>
          {rows.map((r) => (
            <ReviewRow key={r.id} r={r} reset={isResetClosed(r, resets)} />
          ))}
          {hasNextPage && (
            <button
              type='button'
              onClick={() => void fetchNextPage()}
              disabled={isFetchingNextPage}
              className='w-full py-3 text-center text-[12px] text-primary disabled:text-faint'
            >
              {isFetchingNextPage ? t('shell-loading') : t('order-load-more')}
            </button>
          )}
        </>
      )}
    </>
  );
}

function HistoryTab({
  market,
  range,
  focusOrderId,
}: {
  market: MarketFilter;
  range: HistoryRange;
  focusOrderId?: string;
}) {
  const mt = market === 'all' ? undefined : market;
  const [view, setView] = useState<'orders' | 'fills'>(
    focusOrderId ? 'orders' : 'fills',
  );
  const [attribution, setAttribution] = useState<FillAttribution>('hoko');
  const ordersQ = useActivityOrderHistory(mt, {
    includeConditionals: true,
    range,
  });
  const fillsQ = useActivityFills(mt, attribution, range);
  const ranged = range.fromTs !== undefined || range.toTs !== undefined;
  const orders = (ordersQ.data?.pages ?? []).flatMap((p) => p.orders);
  const orderConds = (ordersQ.data?.pages ?? []).flatMap(
    (p) => p.conditionals ?? [],
  );
  const fills = (fillsQ.data?.pages ?? []).flatMap((p) => p.fills);
  const focusMissing =
    focusOrderId !== undefined &&
    view === 'orders' &&
    !ordersQ.isPending &&
    !orders.some((o) => o.localOrderId === focusOrderId);

  return (
    <>
      <div className='flex flex-wrap items-center justify-between gap-2 border-input border-b px-3.5 py-2.5 text-[11px]'>
        <div className='flex gap-1'>
          {(
            [
              ['fills', t('positions-trade-history')],
              ['orders', t('positions-order-history')],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type='button'
              onClick={() => setView(k)}
              className={cn(
                'pointer-coarse:min-h-7 rounded-md px-2 py-1',
                view === k
                  ? 'bg-secondary text-foreground'
                  : 'text-muted-foreground',
              )}
            >
              {label}
            </button>
          ))}
        </div>
        <div className='flex flex-wrap items-center gap-3'>
          {view === 'fills' ? (
            <FillAttributionToggle
              value={attribution}
              onChange={setAttribution}
            />
          ) : (
            <OrderHistoryScopeNote />
          )}
          <PageSizeSelect />
        </div>
      </div>
      <div className='px-3.5'>
        {view === 'orders' ? (
          ordersQ.isPending ? (
            <Empty text={t('shell-loading')} />
          ) : orders.length === 0 && orderConds.length === 0 ? (
            <Empty
              text={
                ranged
                  ? t('positions-nothing-in-this-date-range')
                  : t('positions-no-order-history')
              }
            />
          ) : (
            <>
              {focusMissing && (
                <div className='py-2 text-[11px] text-warning'>
                  {t('positions-order-has-not-paged-yet-historyid', {
                    id: `${focusOrderId?.slice(0, 8)}…`,
                  })}
                </div>
              )}
              <OrderHistoryTable
                rows={orders}
                conditionals={orderConds}
                highlightOrderId={focusOrderId}
                hasMore={ordersQ.hasNextPage}
                loadingMore={ordersQ.isFetchingNextPage}
                onLoadMore={() => void ordersQ.fetchNextPage()}
              />
            </>
          )
        ) : fillsQ.isPending ? (
          <Empty text={t('shell-loading')} />
        ) : fills.length === 0 ? (
          <Empty
            text={
              ranged
                ? t('positions-nothing-in-this-date-range')
                : t('positions-no-trade-history')
            }
          />
        ) : (
          <FillHistoryTable
            rows={fills}
            hasMore={fillsQ.hasNextPage}
            loadingMore={fillsQ.isFetchingNextPage}
            onLoadMore={() => void fillsQ.fetchNextPage()}
          />
        )}
      </div>
    </>
  );
}

function Empty({ text }: { text: string }) {
  return (
    <div className='px-3.5 py-8 text-center text-[12px] text-muted-foreground'>
      {text}
    </div>
  );
}

type MarketFilter = 'all' | 'perp' | 'option';
type AssetsTab = 'assets' | 'history' | 'review' | 'extra';

const AssetsSummary = HOST.AssetsSummary;
const ExtraTab = HOST.AssetsExtraTab;
const useResetBoundaries = HOST.useResetBoundaries;

export function AssetsPage() {
  const [market, setMarket] = useState<MarketFilter>('all');
  const [tab, setTab] = useState<AssetsTab>('assets');
  const [days, setDays] = useState<HistoryDays | null>(null);
  const range = rangeOfDays(days);

  const tabs = [
    { key: 'assets' as const, label: t('shell-assets') },
    { key: 'history' as const, label: t('positions-history') },
    { key: 'review' as const, label: t('positions-review') },
    ...(ExtraTab ? [{ key: 'extra' as const, label: ExtraTab.label() }] : []),
  ];

  const filters =
    tab === 'assets' || tab === 'extra' ? null : (
      <>
        <HistoryRangePicker value={days} onChange={setDays} />
        <div className='flex gap-0.5 rounded-md bg-secondary/60 p-0.5 text-[11px]'>
          {(
            [
              ['all', t('misc-all')],
              ['perp', t('order-perp')],
              ['option', t('shell-options')],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type='button'
              onClick={() => setMarket(k)}
              className={cn(
                'pointer-coarse:min-h-6 rounded px-2.5 py-0.5',
                market === k
                  ? 'bg-card text-foreground'
                  : 'text-muted-foreground',
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </>
    );

  return (
    <div className='mx-auto flex max-w-7xl flex-col gap-4 px-3 py-4 md:px-6'>
      <PageLoadAlert />
      <h1 className='font-semibold text-[18px]'>{t('positions-assets')}</h1>
      {AssetsSummary ? <AssetsSummary /> : <SummaryCards />}
      <div className='rounded-lg border border-input bg-card'>
        <div className='flex items-end gap-1 border-input border-b px-3'>
          {tabs.map((item) => (
            <button
              key={item.key}
              type='button'
              onClick={() => setTab(item.key)}
              className={cn(
                '-mb-px border-b-2 px-3 py-2.5 text-[13px]',
                tab === item.key
                  ? 'border-primary font-semibold text-foreground'
                  : 'border-transparent text-muted-foreground',
              )}
            >
              {item.label}
            </button>
          ))}
          {filters && (
            <div className='ml-auto hidden items-center gap-2 self-center py-1.5 sm:flex'>
              {filters}
            </div>
          )}
        </div>
        {filters && (
          <div className='flex items-center justify-between gap-2 border-input border-b px-3 py-2 sm:hidden'>
            {filters}
          </div>
        )}
        {tab === 'assets' && <AssetsSection />}
        {tab === 'history' && <HistoryTab market={market} range={range} />}
        {tab === 'review' && <ReviewSection market={market} range={range} />}
        {tab === 'extra' && ExtraTab && <ExtraTab.Component />}
      </div>
    </div>
  );
}
