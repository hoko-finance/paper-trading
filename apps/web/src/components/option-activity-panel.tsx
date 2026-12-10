import {
  type ActivityOrder,
  type ConditionalOrderView,
  type ExchangeId,
  type FillAttribution,
  isBreakevenBackstop,
  isPremiumAxisSource,
  legFavorableUp,
  type OptionPanelPosition,
  type Order,
  type Position,
  trailingEffectiveFloor,
  trailingTriggerLevel,
} from '@hoko/schemas';
import { cn, Tooltip, TooltipContent, TooltipTrigger } from '@hoko/ui';
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { Check, Copy, Info, Pencil, RefreshCw } from 'lucide-react';
import { Fragment, type ReactNode, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ActionHeader,
  CardActionItems,
  CardActions,
  CardButton,
  CardChip,
  CardField,
  CardFields,
  Cell,
  CHIP_SIZE,
  ExchangeTag,
  LabelHint,
  OrderCard,
  ScrollXHints,
  TabScrollX,
} from '@/components/activity-layout';
import {
  FillHistoryTable,
  OrderHistoryTable,
} from '@/components/activity-tables';
import { AmendOrderDialog } from '@/components/amend-order-dialog';
import { ClosePositionDialog } from '@/components/close-position-dialog';
import { ConfirmDetail } from '@/components/confirm-detail';
import {
  FillAttributionToggle,
  OrderHistoryScopeNote,
} from '@/components/fill-attribution-toggle';
import { Hint } from '@/components/hint';
import { ModalSheet } from '@/components/modal-sheet';
import { OptionCloseAllDetail } from '@/components/option-close-all-detail';
import {
  isAmendablePlanLeg,
  OptionPlanAmendDialog,
} from '@/components/option-plan-amend-dialog';
import { OptionRatioHintBody } from '@/components/option-ratio-hint';
import { PageSizeBar } from '@/components/page-size-select';
import {
  RealizedPnlHintBody,
  RealizedPnlSheet,
  realizedPnlBreakdown,
} from '@/components/realized-pnl';
import { InfoTip } from '@/components/stat-row';
import { SyncCountdown } from '@/components/sync-countdown';
import { AmendConditionalDialog } from '@/components/tpsl/amend-conditional-dialog';
import { OptionProtectionSetDialog } from '@/components/tpsl/option-protection-set-pane';
import { TradeNoteEntry, useTradeNoteAddAction } from '@/components/trade-note';
import { TtlRemaining, ttlHintText } from '@/components/ttl-remaining';
import {
  useOptionInstrument,
  useOptionWholeContracts,
} from '@/hooks/use-option-market';
import { currentLang, t } from '@/i18n';
import { tNodes } from '@/i18n/trans';
import {
  invalidateActivity,
  useActivityFills,
  useActivityOpenOrders,
  useActivityOrderHistory,
  useOptionTriggerOrders,
} from '@/lib/activity';
import { useCancelTriggerOrder } from '@/lib/activity-actions';
import { api, queryInit } from '@/lib/api';
import {
  fixedLegFloorSuffix,
  fixedLegFloorTip,
} from '@/lib/breakeven-floor-hint';
import {
  CONDITIONAL_KIND_TEXT,
  CONDITIONAL_STATUS_TEXT,
  conditionalFailReason,
  conditionalKindText,
  triggerSourceLabel,
} from '@/lib/conditional-rows';
import { fmtDateSecond } from '@/lib/display-time';
import { EXCHANGES } from '@/lib/exchanges';
import { LoadErrorLine, useReportLoadError } from '@/lib/load-errors';
import {
  decStr,
  fmtMarkPx,
  fmtPnlAmt,
  fmtPremiumAmt,
  fmtPx,
  fmtQty,
  fmtSignedPnl,
  isBullishOnUnderlying,
  parseOptionExpiryTs,
  parseOptionSymbol,
} from '@/lib/option-format';
import type { CloseOptionPositionRequest } from '@/lib/option-orders';
import {
  OPEN_ORDER_STATUS_TEXT,
  useAmendOptionOrder,
  useCancelOptionOrder,
  useCloseOptionPosition,
} from '@/lib/option-orders';
import {
  optionMarketCloseVars,
  optionPositionQtyText,
  pendingCloseBaseQty,
  pendingCloseOrders,
} from '@/lib/option-position-close';
import { optionRowTpslEditTarget } from '@/lib/option-row-tpsl';
import {
  groupPlatformCondByOrder,
  type OrderSubTab,
  platformOrderSubTab,
} from '@/lib/order-subtabs';
import {
  premiumDecayInForceNotice,
  summaryHasPremiumSlExposure,
} from '@/lib/tpsl-templates';
import { truncFixed, truncTo } from '@/lib/truncate';
import { usePageSize } from '@/stores/ui';

export const OPTION_ACTIVITY_ANCHOR = 'option-activity-panel';

export function scrollToOptionActivity() {
  const el = document.getElementById(OPTION_ACTIVITY_ANCHOR);
  if (!el) return;
  el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  setTimeout(() => {
    const r = el.getBoundingClientRect();
    if (r.top > window.innerHeight || r.bottom < 0) {
      el.scrollIntoView({ block: 'start' });
    }
  }, 600);
}

export function useOptionOpenOrders() {
  const q = useActivityOpenOrders('option');
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = q;

  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  const first = q.data?.pages[0];
  const orders = (q.data?.pages ?? [])
    .flatMap((p) => p.orders)
    .filter((o) => o.hasExchangeId);
  const openIds =
    q.data && !q.isError && !hasNextPage && !first?.error
      ? new Set(
          q.data.pages.flatMap((p) => p.orders.map((o) => o.localOrderId)),
        )
      : undefined;
  return { ...q, data: first ? { ...first, orders } : undefined, openIds };
}

function useOptionPositions() {
  return useQuery({
    queryKey: ['option-positions'],
    queryFn: async ({ signal }) => {
      const res = await api.options.positions.$get({}, queryInit(signal));
      if (!res.ok) throw new Error(t('option-failed-load-positions'));
      return res.json();
    },
    refetchInterval: 10_000,
    staleTime: 5_000,
  });
}

function useConditionalOrders() {
  const q = useOptionTriggerOrders();
  return {
    ...q,
    data: q.data
      ? { items: q.data.platformSide, terminated: q.data.terminatedSide ?? [] }
      : undefined,
  };
}

function useOptionSettlements() {
  const limit = usePageSize();
  return useInfiniteQuery({
    queryKey: ['option-settlements', limit],
    queryFn: async ({ signal, pageParam }) => {
      const res = await api.options.settlements.$get(
        {
          query: {
            ...(pageParam ? { cursor: pageParam } : {}),
            limit: String(limit),
          },
        },
        queryInit(signal),
      );
      if (!res.ok) throw new Error(t('option-failed-load-settled-records'));
      return res.json();
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor,
    refetchInterval: 60_000,
    staleTime: 30_000,
  });
}

function useSyncOptionActivity() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      const res = await api.options.sync.$post();
      const status: number = res.status;
      const body = await res.json().catch(() => undefined);
      if (!res.ok || !body) {
        throw new Error(
          status === 429
            ? t('option-syncing-too-often-please-try-again')
            : t('option-sync-failed-please-try-again-shortly'),
        );
      }
      if (body.error) {
        const code = 'errorDetail' in body ? body.errorDetail : undefined;
        const detail = code ? t('option-code', { code }) : '';
        throw new Error(
          `${ACTIVITY_ERROR_TEXT[body.error] ?? t('option-sync-failed-please-try-again-shortly')}${detail}`,
        );
      }
      return body;
    },
    onSettled: () => {
      invalidateActivity(queryClient);
      void queryClient.invalidateQueries({ queryKey: ['option-positions'] });
    },
  });
}

const ACTIVITY_ERROR_TEXT: Record<string, string> = {
  exchange_not_supported: t('option-exchange-cannot-sync-hoko-yet-okx'),
  no_exchange_account: t(
    'option-no-tradable-account-connected-orders-positions',
  ),
  trade_permission_missing: t('perp-connected-api-key-lacks-trade-permission'),
  invalid_key: t('perp-api-key-no-longer-valid-connect'),
  ip_rejected: t('option-exchange-rejected-hokos-server-ip-add'),
  exchange_unavailable: t(
    'option-exchange-temporarily-unavailable-retry-automatically',
  ),
};

const EXCHANGE_NAMES: Record<string, string> = Object.fromEntries(
  EXCHANGES.map((e) => [e.id, e.name]),
);

const ACTIONABLE_EXCHANGES: readonly string[] = ['okx', 'deribit'];

function NotActionable({ exchange }: { exchange: string }) {
  return (
    <Hint
      className='text-faint'
      text={t('option-orders-positions-exchange-view-only-now', {
        exchange: EXCHANGE_NAMES[exchange] ?? exchange,
      })}
    >
      {t('option-actions-not-supported-yet')}
    </Hint>
  );
}

function fmtValue(px: string | undefined, qty: string, unit: string): string {
  const n = Number(px) * Number(qty);
  if (!Number.isFinite(n) || !(Number(px) > 0)) return '—';
  const dp = unit === 'USD' ? 2 : 6;
  return truncTo(n, dp).toLocaleString('en-US', {
    maximumFractionDigits: dp,
  });
}

function withUnit(v: string, unit: string): string {
  return v === '—' ? v : `${v} ${unit}`;
}

function fmtTime(ts: number): string {
  if (!ts) return '—';
  return fmtDateSecond(ts);
}

function StatusRow({
  isPending,
  isError,
  refetch,
  errorText,
  emptyText,
  isEmpty,
  reportLabel,
}: {
  isPending: boolean;
  isError: boolean;
  refetch: () => void;
  errorText?: string;
  emptyText: string;
  isEmpty: boolean;
  reportLabel: string;
}) {
  useReportLoadError('option-activity', reportLabel, { isError, refetch });
  if (isPending) {
    return (
      <div className='animate-pulse py-6 text-center text-faint text-xs'>
        {t('shell-loading')}
      </div>
    );
  }
  if (isError) {
    return (
      <div className='py-6 text-center'>
        <LoadErrorLine onRetry={refetch} />
      </div>
    );
  }
  if (errorText) {
    return (
      <div className='py-6 text-center text-muted-foreground text-xs'>
        {errorText}
        {errorText.includes(t('option-connect')) && (
          <>
            {' '}
            <Link to='/api-binding' className='text-primary'>
              {t('option-connect-exchange')}
            </Link>
          </>
        )}
      </div>
    );
  }
  if (isEmpty) {
    return (
      <div className='py-6 text-center text-muted-foreground text-xs'>
        {emptyText}
      </div>
    );
  }
  return null;
}

function StackedCell({ top, bottom }: { top: ReactNode; bottom: ReactNode }) {
  return (
    <span>
      <span className='text-[10px] text-faint'>{top}</span>
      <br />
      {bottom}
    </span>
  );
}

function OrderIdCopy({ orderId }: { orderId: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const short =
    orderId.length > 9
      ? `${orderId.slice(0, 3)}...${orderId.slice(-3)}`
      : orderId;
  return (
    <span className='inline-flex items-center gap-1'>
      <Hint text={orderId} className='font-mono'>
        {short}
      </Hint>
      <button
        type='button'
        aria-label={copied ? t('misc-copied') : t('option-copy-order-id')}
        onClick={() => {
          void navigator.clipboard?.writeText(orderId).catch(() => {});
          setCopied(true);
          clearTimeout(timer.current);
          timer.current = setTimeout(() => setCopied(false), 3000);
        }}
        className='text-faint hover:text-primary'
      >
        {copied ? (
          <Check size={11} className='text-success' />
        ) : (
          <Copy size={11} />
        )}
      </button>
    </span>
  );
}

function useOptionLots(exchange: ExchangeId, symbol: string, asset: string) {
  const instQ = useOptionInstrument(exchange, symbol);
  const ctMult =
    Number(instQ.data?.contractMultiplier) > 0
      ? Number(instQ.data?.contractMultiplier)
      : 0;
  const unit = ctMult > 0 ? t('order-contracts-unit') : asset;
  return {
    unit,
    toLots: (v: string) =>
      `${ctMult > 0 ? fmtQty(decStr(Number(v) / ctMult)) : fmtQty(v)} ${unit}`,
  };
}

const ORDERS_CONTENT_COLS =
  'grid-cols-[1.9fr_1.2fr_0.6fr_0.6fr_1fr_1fr_1.05fr_1fr]';

const ORDERS_ACTION_TRACK = currentLang() === 'zh' ? 212 : 250;
const ORDERS_OUTER_COLS =
  currentLang() === 'zh' ? 'grid-cols-[1fr_212px]' : 'grid-cols-[1fr_250px]';

const ORDERS_ACTION_W = ORDERS_ACTION_TRACK + 12;

const ORDERS_MIN_W = 'md:min-w-[1240px]';

function OptionOrderRow({
  order: o,
  highlighted,
  busy,
  onAmend,
  onCancel,
}: {
  order: ActivityOrder;
  highlighted: boolean;
  busy: boolean;
  onAmend: () => void;
  onCancel: () => void;
}) {
  const s = parseOptionSymbol(o.ref.symbol);
  const actionable = ACTIONABLE_EXCHANGES.includes(o.ref.exchange);
  const noteTarget = { kind: 'order' as const, orderId: o.localOrderId };
  const notes = o.note ? [o.note] : undefined;
  const { toLots } = useOptionLots(o.ref.exchange, o.ref.symbol, s.asset);
  const noteFacts = [
    {
      label: t('trade-note-fact-order-price'),
      value: o.price ? `${fmtPx(o.price)} ${s.unit}` : t('order-market'),
    },
    { label: t('trade-note-fact-order-qty'), value: toLots(o.quantity) },
    {
      label: t('trade-note-fact-order-value'),
      value: `${fmtValue(o.price, o.quantity, s.unit)} ${s.unit}`,
    },
  ];
  const note = useTradeNoteAddAction(
    noteTarget,
    notes,
    o.ref.symbol,
    noteFacts,
  );
  const decayNotice = summaryHasPremiumSlExposure(o.tpsl)
    ? premiumDecayInForceNotice(parseOptionExpiryTs(o.ref.symbol))
    : undefined;
  const isMarket = (o.orderType ?? o.type) === 'market';
  const buy = o.side === 'buy';
  const tpslLabel = o.tpsl?.exchangeAttached
    ? t('option-tp-sl-exchange')
    : o.tpsl?.legs.length
      ? decayNotice
        ? t('option-tp-sl-near-expiry')
        : t('option-tp-sl-set')
      : undefined;
  const tpslState = o.tpsl?.exchangeAttached
    ? t('option-tp-sl-exchange')
    : o.tpsl?.legs.length
      ? t('option-tp-sl-set')
      : undefined;
  const exchangeHint = o.tpsl?.exchangeAttached
    ? t('option-tp-sl-exchange-hint')
    : undefined;
  return (
    <div
      className={`border-border/60 border-b last:border-0 ${
        highlighted ? 'bg-accent/60' : ''
      }`}
    >
      <OrderCard
        name={
          <>
            {o.ref.symbol}
            <TradeNoteEntry
              opensEditor
              facts={noteFacts}
              notes={notes}
              target={noteTarget}
              subtitle={o.ref.symbol}
              addable={!actionable}
              className='ml-2'
            />
          </>
        }
        nameOwnLine
        meta={fmtTime(o.exchangeCreatedTs ?? o.createdTs)}
        chips={
          <>
            <CardChip tone={buy ? 'up' : 'down'}>
              {buy ? t('order-buy') : t('order-sell')}
            </CardChip>
            <CardChip tone='accent'>
              {isMarket ? t('order-market') : t('order-limit')}
            </CardChip>
            {o.ttlMinutes ? (
              <CardChip hint={ttlHintText(o.ttlMinutes)}>
                <TtlRemaining
                  createdTs={o.createdTs}
                  ttlMinutes={o.ttlMinutes}
                />
              </CardChip>
            ) : null}
            <ExchangeTag
              exchange={o.ref.exchange}
              simulated={o.simulated}
              className={CHIP_SIZE}
            />
            {buy && !decayNotice && tpslState ? (
              <CardChip tone='accent' hint={exchangeHint}>
                {tpslState}
              </CardChip>
            ) : null}
            {highlighted ? (
              <CardChip tone='accent'>{t('option-just-placed')}</CardChip>
            ) : null}
            {decayNotice ? (
              <CardChip tone='warning' hint={decayNotice.detail}>
                {decayNotice.badge}
              </CardChip>
            ) : null}
          </>
        }
        actions={
          actionable ? (
            <CardActionItems
              actions={[
                ...(note.addAction ? [note.addAction] : []),
                {
                  key: 'amend',
                  label: t('option-amend'),
                  disabled: busy,
                  onSelect: onAmend,
                },
                {
                  key: 'cancel',
                  label: t('order-cancel-order-action'),
                  disabled: busy,
                  onSelect: onCancel,
                },
              ]}
            />
          ) : (
            <span className='flex items-center font-sans text-[12px]'>
              <NotActionable exchange={o.ref.exchange} />
            </span>
          )
        }
      >
        <CardFields>
          <CardField
            label={t('tpsl-order-price')}
            value={o.price ? `${fmtPx(o.price)} ${s.unit}` : t('order-market')}
          />
          <CardField
            label={t('perp-order-size-col')}
            value={toLots(o.quantity)}
            align='end'
          />
          <CardField
            label={t('option-filled-size')}
            value={toLots(o.filledQuantity)}
          />
          <CardField
            label={t('tpsl-avg-fill-price')}
            value={o.avgFillPrice ? `${fmtPx(o.avgFillPrice)} ${s.unit}` : '—'}
            align='end'
          />
        </CardFields>
      </OrderCard>

      <div
        className={`group hidden items-stretch gap-2 px-3 py-2.5 font-mono text-xs md:grid ${ORDERS_OUTER_COLS}`}
      >
        <div
          className={`grid items-center gap-2 group-hover:bg-secondary/40 ${ORDERS_CONTENT_COLS}`}
        >
          <span className='flex min-w-0 flex-col gap-0.5'>
            <span className='flex min-w-0 items-center font-semibold'>
              <span className='truncate'>{o.ref.symbol}</span>
              <TradeNoteEntry
                opensEditor
                facts={noteFacts}
                notes={notes}
                target={noteTarget}
                subtitle={o.ref.symbol}
                addable
                className='ml-1.5'
              />
            </span>
            <span className='flex min-w-0 items-center gap-1.5'>
              <ExchangeTag
                exchange={o.ref.exchange}
                simulated={o.simulated}
                className=''
              />
              {highlighted && (
                <span className='text-[10px] text-primary'>
                  {t('option-just-placed')}
                </span>
              )}
            </span>
          </span>
          <span className='text-[11px] text-muted-foreground'>
            {fmtTime(o.exchangeCreatedTs ?? o.createdTs)}
          </span>
          <span
            className={`font-sans text-[11px] ${buy ? 'text-up' : 'text-down'}`}
          >
            {buy ? t('order-buy') : t('order-sell')}
          </span>
          <span className='flex flex-col items-start gap-0.5 font-sans text-[11px] text-muted-foreground'>
            <span>{isMarket ? t('order-market') : t('order-limit')}</span>
            {o.ttlMinutes ? (
              <Hint
                className='whitespace-nowrap rounded bg-secondary px-1 text-[10px]'
                text={ttlHintText(o.ttlMinutes)}
              >
                <TtlRemaining
                  createdTs={o.createdTs}
                  ttlMinutes={o.ttlMinutes}
                />
              </Hint>
            ) : null}
          </span>
          <StackedCell
            top={o.avgFillPrice ? `${fmtPx(o.avgFillPrice)} ${s.unit}` : '—'}
            bottom={`${o.price ? fmtPx(o.price) : '—'} ${s.unit}`}
          />
          <StackedCell
            top={toLots(o.filledQuantity)}
            bottom={toLots(o.quantity)}
          />
          <StackedCell
            top={withUnit(
              fmtValue(o.avgFillPrice, o.filledQuantity, s.unit),
              s.unit,
            )}
            bottom={`${fmtValue(o.price, o.quantity, s.unit)} ${s.unit}`}
          />
          <span>
            <span className='font-sans text-[11px] text-muted-foreground'>
              {OPEN_ORDER_STATUS_TEXT[o.status]}
            </span>
            <br />
            <OrderIdCopy orderId={o.orderId} />
          </span>
        </div>
        <span className='sticky right-0 z-20 -mr-3 flex items-center justify-end gap-1 bg-card py-2.5 pr-3 pl-2 font-sans text-[11px] group-hover:bg-row-hover'>
          {!actionable ? (
            <NotActionable exchange={o.ref.exchange} />
          ) : (
            <>
              {buy && tpslLabel && (
                <Hint
                  text={decayNotice?.detail ?? exchangeHint}
                  className={`whitespace-nowrap px-1 ${
                    decayNotice ? 'text-warning' : 'text-primary'
                  }`}
                >
                  {tpslLabel}
                </Hint>
              )}
              <button
                type='button'
                disabled={busy}
                onClick={onAmend}
                className='pointer-coarse:min-h-7 rounded border border-input px-2.5 py-1 text-muted-foreground hover:border-primary/60 hover:text-primary disabled:opacity-60'
              >
                {t('option-amend')}
              </button>
              <button
                type='button'
                disabled={busy}
                onClick={onCancel}
                className='pointer-coarse:min-h-7 rounded border border-input px-2.5 py-1 text-muted-foreground hover:border-destructive/60 hover:text-destructive disabled:opacity-60'
              >
                {t('order-cancel-order-action')}
              </button>
            </>
          )}
        </span>
      </div>
      {note.dialog}
    </div>
  );
}

function OrdersTable({
  orders,
  positions,
  highlightOrderId,
}: {
  orders: ActivityOrder[];
  positions: Position[];
  highlightOrderId?: string;
}) {
  const cancel = useCancelOptionOrder();
  const amend = useAmendOptionOrder();
  const [confirmOrder, setConfirmOrder] = useState<
    (Order & { accountId: string }) | null
  >(null);
  const [amendOrder, setAmendOrder] = useState<
    (Order & { accountId: string }) | null
  >(null);
  const amending =
    amendOrder &&
    (orders.find((o) => o.orderId === amendOrder.orderId) ?? amendOrder);

  return (
    <>
      <ScrollXHints actionWidth={ORDERS_ACTION_W} empty={orders.length === 0}>
        <div className={ORDERS_MIN_W}>
          <div
            data-scroll-header
            className={`hidden gap-2 border-input border-b px-3 py-2 text-[11px] text-faint md:grid ${ORDERS_OUTER_COLS}`}
          >
            <div className={`grid items-center gap-2 ${ORDERS_CONTENT_COLS}`}>
              <span>{t('misc-instrument')}</span>
              <span>{t('option-placed')}</span>
              <span>{t('option-side')}</span>
              <span>{t('order-order-type')}</span>
              <span>{t('option-avg-fill-order-price')}</span>
              <span>{t('perp-filled-size-order-size')}</span>
              <span>{t('perp-filled-value-order-value')}</span>
              <span>{t('option-status-id')}</span>
            </div>
            <ActionHeader sticky={orders.length > 0} />
          </div>
          {orders.map((o) => (
            <OptionOrderRow
              key={o.orderId}
              order={o}
              highlighted={o.orderId === highlightOrderId}
              busy={amend.isPending || cancel.isPending}
              onAmend={() => setAmendOrder(o)}
              onCancel={() => setConfirmOrder(o)}
            />
          ))}
        </div>
      </ScrollXHints>

      {confirmOrder && (
        <ModalSheet
          onClose={() => {
            if (!cancel.isPending) setConfirmOrder(null);
          }}
          closable={!cancel.isPending}
          className='md:w-100'
        >
          <div className='flex flex-col gap-3 p-4 pb-[max(1rem,env(safe-area-inset-bottom))] md:pb-4'>
            <div className='font-semibold text-sm'>
              {t('order-cancel-order-confirm')}
            </div>
            <div className='text-[11px] text-muted-foreground'>
              {t('order-order-stop-waiting-fill-anything-already')}
            </div>
            <ConfirmDetail rows={cancelDetailRows(confirmOrder)} />
            <div className='flex gap-2.5'>
              <button
                type='button'
                onClick={() => setConfirmOrder(null)}
                disabled={cancel.isPending}
                className='basis-24 rounded-lg border border-input py-2.5 text-muted-foreground text-sm disabled:opacity-60'
              >
                {t('order-keep-order')}
              </button>
              <button
                type='button'
                disabled={cancel.isPending}
                onClick={() => {
                  cancel.mutate(
                    {
                      exchange: confirmOrder.ref.exchange,
                      accountId: confirmOrder.accountId,
                      symbol: confirmOrder.ref.symbol,
                      orderId: confirmOrder.orderId,
                    },
                    { onSuccess: () => setConfirmOrder(null) },
                  );
                }}
                className='flex-1 rounded-lg bg-destructive py-2.5 font-bold text-destructive-foreground text-sm hover:brightness-110 disabled:opacity-60'
              >
                {cancel.isPending
                  ? t('order-canceling')
                  : t('order-cancel-order')}
              </button>
            </div>
          </div>
        </ModalSheet>
      )}

      {amending && (
        <AmendOrderDialog
          order={amending}
          orders={orders}
          positions={positions}
          exchangeName={
            EXCHANGE_NAMES[amending.ref.exchange] ?? amending.ref.exchange
          }
          amend={amend}
          onClose={() => setAmendOrder(null)}
        />
      )}
    </>
  );
}

function PositionSizeCell({ p, asset }: { p: Position; asset: string }) {
  const usd = Number(p.notionalUsd);
  const whole = useOptionWholeContracts(p.ref.exchange, p.ref.symbol);
  const row = (label: string, value: string) => (
    <>
      <span className='text-faint'>{label}</span>
      <span className='text-right font-mono text-foreground'>{value}</span>
    </>
  );
  return (
    <span className='flex items-center'>
      <Hint
        className='underline decoration-faint decoration-dotted underline-offset-4'
        text={
          <span className='grid grid-cols-[auto_auto] gap-x-6 gap-y-1 font-sans text-[11px]'>
            {whole !== false &&
              row(
                t('option-contracts-held'),
                p.contracts
                  ? t('option-v0-contract', { v0: fmtQty(p.contracts) })
                  : '—',
              )}
            {row(t('perp-coins-held'), `${fmtQty(p.quantity)} ${asset}`)}
            {row(
              t('perp-position-value'),
              usd > 0
                ? `$${truncTo(usd, 2).toLocaleString('en-US', { maximumFractionDigits: 2 })}`
                : '—',
            )}
          </span>
        }
      >
        {optionPositionQtyText(p, undefined, whole)}
      </Hint>
    </span>
  );
}

function cancelDetailRows(o: Order): [string, string][] {
  const s = parseOptionSymbol(o.ref.symbol);
  const rows: [string, string][] = [
    [t('misc-instrument'), o.ref.symbol],
    [t('order-side'), o.side === 'buy' ? t('order-buy') : t('order-sell')],
    [t('perp-exchange'), EXCHANGE_NAMES[o.ref.exchange] ?? o.ref.exchange],
    [t('order-order-price'), o.price ? `${fmtPx(o.price)} ${s.unit}` : '—'],
    [t('perp-order-size-col'), `${fmtQty(o.quantity)} ${s.asset}`],
  ];
  if (Number(o.filledQuantity) > 0) {
    rows.push([
      t('perp-filled-done'),
      `${fmtQty(o.filledQuantity)} ${s.asset}`,
    ]);
  }
  return rows;
}

const POSITIONS_CONTENT_COLS =
  'grid-cols-[2fr_1fr_1.3fr_1.2fr_1fr_1.35fr_1.2fr_2fr]';

const POSITIONS_ACTION_TRACK = currentLang() === 'zh' ? 128 : 188;
const POSITIONS_OUTER_COLS =
  currentLang() === 'zh' ? 'grid-cols-[1fr_128px]' : 'grid-cols-[1fr_188px]';

const POSITIONS_ACTION_W = POSITIONS_ACTION_TRACK + 12;

const POSITIONS_MIN_W = 'md:min-w-[1620px]';

const OPTION_ENTRY_PRICE_HINT = t(
  'option-entry-price-average-premium-position-which',
);
const OPTION_MARK_PRICE_HINT = t(
  'option-mark-price-theoretical-premium-exchange-derives',
);

function approxUsdText(v: string | undefined): string | undefined {
  const n = Number(v);
  if (v === undefined || !Number.isFinite(n)) return undefined;
  return `≈ ${n < 0 ? '-' : ''}$${truncTo(Math.abs(n), 2).toLocaleString(
    'en-US',
    { maximumFractionDigits: 2 },
  )}`;
}

function OptionPositionRow({
  position: p,
  orders,
  closing,
  marketClosing,
  onClose,
  onCloseAll,
}: {
  position: OptionPanelPosition;
  orders: (Order & { accountId: string })[];
  closing: boolean;
  marketClosing: string | undefined;
  onClose: () => void;
  onCloseAll: (args: {
    qtyText: string;
    vars: CloseOptionPositionRequest;
  }) => void;
}) {
  const s = parseOptionSymbol(p.ref.symbol);
  const bullish = isBullishOnUnderlying(p.side, s.isPut);
  const actionable = ACTIONABLE_EXCHANGES.includes(p.ref.exchange);
  const noteTarget = p.noteAnchorLotId
    ? { kind: 'position' as const, anchorLotId: p.noteAnchorLotId }
    : undefined;
  const pendingBase = pendingCloseBaseQty(p, orders);
  const availBase = Math.max(0, Number(p.quantity) - pendingBase);
  const fullyPending = pendingBase > 0 && availBase < 1e-12;
  const whole = useOptionWholeContracts(p.ref.exchange, p.ref.symbol);
  const lots = (base: number) => optionPositionQtyText(p, base, whole);
  const pendingQtyText = lots(pendingBase);
  const availQtyText = lots(availBase);
  const up = Number(p.unrealizedPnl) >= 0;
  const ratio = Number(p.unrealizedPnlRatio);
  const ratioText =
    Number.isFinite(ratio) && p.unrealizedPnlRatio !== undefined
      ? `${ratio >= 0 ? '+' : '-'}${truncFixed(Math.abs(ratio * 100), 2)}%`
      : undefined;
  const usdText = approxUsdText(p.unrealizedPnlUsd);
  const realized = p.realizedPnl;
  const realizedNum = Number(realized);
  const realizedTone =
    realized === undefined || !Number.isFinite(realizedNum) || realizedNum === 0
      ? 'text-muted-foreground'
      : realizedNum > 0
        ? 'text-up'
        : 'text-down';
  const realizedText =
    realized === undefined ? '—' : fmtSignedPnl(realized, s.unit);
  const realizedUsdText = approxUsdText(p.realizedPnlUsd);
  const realizedBreakdown = realizedPnlBreakdown({
    total: realized,
    parts: p.realizedPnlParts,
    epsilon: 0.000000005,
    dropZeroFunding: true,
  });
  const fmtPart = (v: string | number) => fmtPnlAmt(v, s.unit);
  const posUsd = Number(p.notionalUsd);
  const entryPremium = Number(p.entryPrice) * Number(p.quantity);
  const entryPremiumText = fmtPremiumAmt(entryPremium, s.unit);
  const noteFacts = [
    {
      label: t('trade-note-fact-entry-price'),
      value: `${fmtPx(p.entryPrice)} ${s.unit}`,
    },
    {
      label: t('trade-note-fact-position-qty'),
      value: optionPositionQtyText(p, undefined, whole),
    },
    { label: t('trade-note-fact-entry-premium'), value: entryPremiumText },
    {
      label: t('trade-note-fact-position-value'),
      value:
        posUsd > 0
          ? `$${truncTo(posUsd, 2).toLocaleString('en-US', { maximumFractionDigits: 2 })}`
          : '—',
    },
  ];
  const note = useTradeNoteAddAction(
    noteTarget,
    p.notes,
    p.ref.symbol,
    noteFacts,
  );
  const ratioHint = (
    <OptionRatioHintBody
      position={p}
      entryPremium={entryPremium}
      format={fmtPart}
    />
  );
  const openedText = p.openedTs ? fmtTime(p.openedTs) : '—';
  const [openedDate = openedText, openedClock] = openedText.split(' ');
  const openedNode = (
    <span className='flex flex-col'>
      <span>{openedDate}</span>
      {openedClock ? <span>{openedClock}</span> : null}
    </span>
  );
  const isMarketClosing = marketClosing === `${p.ref.symbol}:${p.side}`;
  const fireCloseAll = () =>
    onCloseAll(optionMarketCloseVars(p, pendingBase, whole));
  const [realizedOpen, setRealizedOpen] = useState(false);
  const pendingNote =
    pendingBase > 0 ? (
      <Hint
        className='font-sans text-[10px] text-warning'
        text={t('option-close-orders-already-placed-see-open')}
      >
        {tNodes('option-close-orders-resting-pendingqtytext', {
          pendingQtyText,
        })}
      </Hint>
    ) : null;
  const pnlNode = (
    <>
      {fmtSignedPnl(p.unrealizedPnl, s.unit)}
      {ratioText && (
        <Hint
          className='ml-1 text-[10px] underline decoration-faint decoration-dotted underline-offset-4 opacity-80'
          text={ratioHint}
        >
          {ratioText}
        </Hint>
      )}
      {usdText && (
        <>
          <br />
          <span className='text-[10px] opacity-80'>{usdText}</span>
        </>
      )}
    </>
  );
  const realizedNode = (
    <>
      {realizedBreakdown ? (
        <Hint
          className='underline decoration-faint decoration-dotted underline-offset-4'
          text={
            <RealizedPnlHintBody
              breakdown={realizedBreakdown}
              format={fmtPart}
            />
          }
        >
          {realizedText}
        </Hint>
      ) : (
        realizedText
      )}
      {realizedUsdText && (
        <>
          <br />
          <span className='text-[10px] opacity-80'>{realizedUsdText}</span>
        </>
      )}
    </>
  );
  const closeAllHint = fullyPending
    ? t('option-close-orders-already-out-whole-position')
    : undefined;

  return (
    <div className='border-border/60 border-b last:border-0'>
      <div className='flex flex-col gap-2.5 p-3 md:hidden'>
        <div className='flex flex-col gap-0.5'>
          <span className='truncate font-mono font-semibold text-[13px]'>
            {p.ref.symbol}
            <TradeNoteEntry
              opensEditor
              facts={noteFacts}
              notes={p.notes}
              target={noteTarget}
              subtitle={p.ref.symbol}
              addable={!actionable}
              className='ml-2'
            />
          </span>
          <span className='flex min-w-0 items-center gap-1.5'>
            <ExchangeTag
              exchange={p.ref.exchange}
              simulated={p.simulated}
              className=''
            />
            <span
              className={`font-sans text-[10px] ${bullish ? 'text-up' : 'text-down'}`}
            >
              {bullish ? t('positions-long') : t('positions-short')}·{s.kind}
            </span>
          </span>
        </div>

        <div className='grid grid-cols-3 gap-x-3 gap-y-2.5'>
          <Cell
            label={t('option-unrealized-pnl-unit', { unit: s.unit })}
            tone={up ? 'text-up' : 'text-down'}
            value={
              <span className='flex min-w-0 flex-wrap items-baseline gap-x-1'>
                <span className='whitespace-nowrap'>
                  {fmtSignedPnl(p.unrealizedPnl, '').trimEnd()}
                </span>
                {usdText && (
                  <span className='whitespace-nowrap text-[10px] opacity-80'>
                    {usdText}
                  </span>
                )}
              </span>
            }
          />
          <Cell
            label={<LabelHint text={ratioHint}>{t('option-roe')}</LabelHint>}
            tone={up ? 'text-up' : 'text-down'}
            value={ratioText ?? '—'}
          />
          <Cell
            label={
              realizedBreakdown ? (
                <button
                  type='button'
                  onClick={() => setRealizedOpen(true)}
                  className='tap-area cursor-help underline decoration-faint decoration-dotted underline-offset-4 [text-align:inherit]'
                >
                  {t('option-realized-pnl-unit', { unit: s.unit })}
                </button>
              ) : (
                t('option-realized-pnl-unit', { unit: s.unit })
              )
            }
            align='end'
            tone={realizedTone}
            value={
              <span className='flex min-w-0 flex-wrap items-baseline justify-end gap-x-1'>
                <span className='whitespace-nowrap'>
                  {realized === undefined
                    ? '—'
                    : fmtSignedPnl(realized, '').trimEnd()}
                </span>
                {realizedUsdText && (
                  <span className='whitespace-nowrap text-[10px] opacity-80'>
                    {realizedUsdText}
                  </span>
                )}
              </span>
            }
          />
        </div>
        <div className='grid grid-cols-2 gap-x-3 gap-y-2.5'>
          <Cell
            label={t('positions-position-size')}
            value={optionPositionQtyText(p, undefined, whole)}
          />
          <Cell
            label={
              <LabelHint text={OPTION_ENTRY_PRICE_HINT}>
                {t('perp-avg-entry-price')}
              </LabelHint>
            }
            align='end'
            value={fmtPx(p.entryPrice)}
          />
          <Cell label={t('option-entry-premium')} value={entryPremiumText} />
          <Cell label={t('perp-opened')} align='end' value={openedText} />
          <Cell
            label={
              <LabelHint text={OPTION_MARK_PRICE_HINT}>
                {t('positions-mark-price')}
              </LabelHint>
            }
            value={fmtMarkPx(p.markPrice)}
          />
          <Cell
            label={t('perp-position-value')}
            align='end'
            value={
              posUsd > 0
                ? `$${truncTo(posUsd, 2).toLocaleString('en-US', { maximumFractionDigits: 2 })}`
                : '—'
            }
          />
        </div>
        {pendingNote}
        <span className='font-sans text-[11px]'>
          <PositionProtectionCell position={p} />
        </span>
        {actionable ? (
          <CardActions>
            {note.addAction ? (
              <CardButton onClick={note.addAction.onSelect}>
                {note.addAction.label}
              </CardButton>
            ) : null}
            <CardButton onClick={onClose} disabled={closing}>
              {t('positions-close')}
            </CardButton>
            <CardButton
              onClick={fireCloseAll}
              disabled={closing}
              hint={closeAllHint}
            >
              {isMarketClosing
                ? t('positions-closing')
                : t('perp-close-all-market')}
            </CardButton>
          </CardActions>
        ) : (
          <span className='font-sans text-[11px]'>
            <NotActionable exchange={p.ref.exchange} />
          </span>
        )}
      </div>

      <div
        className={`group hidden items-stretch gap-2 px-3 py-2.5 font-mono text-xs md:grid ${POSITIONS_OUTER_COLS}`}
      >
        <div
          className={`grid items-center gap-2 group-hover:bg-secondary/40 ${POSITIONS_CONTENT_COLS}`}
        >
          <span className='flex min-w-0 flex-col gap-0.5'>
            <span className='flex min-w-0 items-center font-semibold'>
              <span className='truncate'>{p.ref.symbol}</span>
              <TradeNoteEntry
                opensEditor
                facts={noteFacts}
                notes={p.notes}
                target={noteTarget}
                subtitle={p.ref.symbol}
                addable
                className='ml-1.5'
              />
              <span
                className={`ml-1 shrink-0 font-normal font-sans text-[10px] ${
                  bullish ? 'text-up' : 'text-down'
                }`}
              >
                {bullish ? t('positions-long') : t('positions-short')}·{s.kind}
              </span>
            </span>
            <ExchangeTag
              exchange={p.ref.exchange}
              simulated={p.simulated}
              className=''
            />
            {pendingNote}
          </span>
          <PositionSizeCell p={p} asset={s.asset} />
          <span>
            {fmtPx(p.entryPrice)}
            <br />
            <span className='text-muted-foreground'>
              {fmtMarkPx(p.markPrice)}
            </span>
          </span>
          <span className='truncate'>{entryPremiumText}</span>
          <span className='text-muted-foreground'>{openedNode}</span>
          <span className={up ? 'text-up' : 'text-down'}>{pnlNode}</span>
          <span className={realizedTone}>{realizedNode}</span>
          <span className='font-sans text-[11px]'>
            <PositionProtectionCell position={p} />
          </span>
        </div>
        <span className='sticky right-0 z-20 -mr-3 flex items-center justify-end gap-1 bg-card py-2.5 pr-3 pl-2 font-sans text-[11px] group-hover:bg-row-hover'>
          {!actionable ? (
            <NotActionable exchange={p.ref.exchange} />
          ) : (
            <>
              <button
                type='button'
                disabled={closing}
                onClick={onClose}
                className='pointer-coarse:min-h-7 rounded border border-input px-2.5 py-1 text-muted-foreground hover:border-destructive/60 hover:text-destructive disabled:opacity-60'
              >
                {t('positions-close')}
              </button>
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className='inline-block'>
                    <button
                      type='button'
                      disabled={closing || fullyPending}
                      onClick={fireCloseAll}
                      className='pointer-coarse:min-h-7 rounded border border-destructive/60 px-2.5 py-1 font-semibold text-destructive hover:bg-destructive/10 disabled:pointer-events-none disabled:opacity-60'
                    >
                      {isMarketClosing
                        ? t('positions-closing')
                        : t('perp-close-all-market')}
                    </button>
                  </span>
                </TooltipTrigger>
                <TooltipContent className='max-w-64'>
                  {closeAllHint ??
                    t('option-closes-scope-position-against-book-qty', {
                      scope:
                        pendingBase > 0
                          ? t('option-still-closable')
                          : t('option-close-scope-all'),
                      qty:
                        pendingBase > 0
                          ? availQtyText
                          : optionPositionQtyText(p, undefined, whole),
                    })}
                </TooltipContent>
              </Tooltip>
            </>
          )}
        </span>
      </div>

      {realizedOpen && realizedBreakdown && (
        <RealizedPnlSheet
          breakdown={realizedBreakdown}
          format={fmtPart}
          onClose={() => setRealizedOpen(false)}
        />
      )}
      {note.dialog}
    </div>
  );
}

function PositionsTable({
  positions,
  orders,
}: {
  positions: OptionPanelPosition[];
  orders: (Order & { accountId: string })[];
}) {
  const close = useCloseOptionPosition();
  const [closingPos, setClosingPos] = useState<
    (Position & { accountId: string }) | null
  >(null);
  const [closeAll, setCloseAll] = useState<{
    position: OptionPanelPosition;
    qtyText: string;
    vars: CloseOptionPositionRequest;
  } | null>(null);
  const [closeAllOpen, setCloseAllOpen] = useState(false);
  const marketClosing =
    close.isPending && close.variables?.execution === 'market'
      ? `${close.variables.symbol}:${close.variables.positionSide}`
      : undefined;
  const closing =
    closingPos &&
    (positions.find(
      (p) =>
        p.ref.symbol === closingPos.ref.symbol && p.side === closingPos.side,
    ) ??
      closingPos);

  return (
    <>
      <ScrollXHints
        actionWidth={POSITIONS_ACTION_W}
        empty={positions.length === 0}
      >
        <div className={POSITIONS_MIN_W}>
          <div
            data-scroll-header
            className={`hidden gap-2 border-input border-b px-3 py-2 text-[11px] text-faint md:grid ${POSITIONS_OUTER_COLS}`}
          >
            <div
              className={`grid items-center gap-2 ${POSITIONS_CONTENT_COLS}`}
            >
              <span>{t('misc-instrument')}</span>
              <span>{t('positions-position-size')}</span>
              <span>
                <LabelHint text={OPTION_ENTRY_PRICE_HINT}>
                  {t('perp-avg-entry-price')}
                </LabelHint>
                {' | '}
                <LabelHint text={OPTION_MARK_PRICE_HINT}>
                  {t('perp-mark-price-merged-header')}
                </LabelHint>
              </span>
              <span>{t('option-entry-premium')}</span>
              <span>{t('perp-opened')}</span>
              <span>{t('perp-unrealized-pnl-roe')}</span>
              <span>{t('positions-realized-pnl')}</span>
              <span>{t('tpsl-tp-sl')}</span>
            </div>
            <ActionHeader sticky={positions.length > 0} />
          </div>
          {positions.map((p) => (
            <OptionPositionRow
              key={`${p.ref.symbol}:${p.side}`}
              position={p}
              orders={orders}
              closing={close.isPending}
              marketClosing={marketClosing}
              onClose={() => setClosingPos(p)}
              onCloseAll={(args) => {
                setCloseAll({ position: p, ...args });
                setCloseAllOpen(true);
              }}
            />
          ))}
        </div>
      </ScrollXHints>

      {closeAllOpen && (
        <ModalSheet
          onClose={() => {
            if (!close.isPending) setCloseAllOpen(false);
          }}
          closable={!close.isPending}
          className='md:w-100'
        >
          <div className='flex flex-col gap-3 p-4 pb-[max(1rem,env(safe-area-inset-bottom))] md:pb-4'>
            <div className='font-semibold text-sm'>
              {t('perp-close-whole-position-market')}
            </div>
            <div className='text-[11px] text-muted-foreground'>
              {t('option-closes-closable-size-against-book-right')}
            </div>
            {closeAll && (
              <OptionCloseAllDetail
                position={closeAll.position}
                close={closeAll}
              />
            )}
            <div className='flex gap-2.5'>
              <button
                type='button'
                onClick={() => setCloseAllOpen(false)}
                disabled={close.isPending}
                className='basis-24 rounded-lg border border-input py-2.5 text-muted-foreground text-sm disabled:opacity-60'
              >
                {t('perp-not-now')}
              </button>
              <button
                type='button'
                disabled={close.isPending}
                onClick={() => {
                  if (!closeAll) return;
                  close.mutate(closeAll.vars, {
                    onSuccess: () => setCloseAllOpen(false),
                  });
                }}
                className='flex-1 rounded-lg bg-destructive py-2.5 font-bold text-destructive-foreground text-sm hover:brightness-110 disabled:opacity-60'
              >
                {close.isPending ? t('positions-closing') : t('perp-close-all')}
              </button>
            </div>
          </div>
        </ModalSheet>
      )}

      {closing && (
        <ClosePositionDialog
          position={closing}
          exchangeName={
            EXCHANGE_NAMES[closing.ref.exchange] ?? closing.ref.exchange
          }
          pendingOrders={pendingCloseOrders(closing, orders)}
          close={close}
          onClose={() => setClosingPos(null)}
        />
      )}
    </>
  );
}

function PositionProtectionCell({
  position: p,
}: {
  position: OptionPanelPosition;
}) {
  const cov = p.coverage;
  const [managing, setManaging] = useState(false);
  const label =
    p.protection === 'full'
      ? t('option-protected')
      : p.protection === 'partial'
        ? t('option-partly-protected')
        : t('option-unprotected');
  const tone =
    p.protection === 'full'
      ? 'text-success'
      : p.protection === 'partial'
        ? 'text-warning'
        : 'text-muted-foreground';
  const qty =
    cov?.coveredContracts !== undefined && cov.totalContracts !== undefined
      ? t('option-v0-v1-contract', {
          v0: fmtQty(cov.coveredContracts),
          v1: fmtQty(cov.totalContracts),
        })
      : undefined;
  const exchangeSide = cov?.orders?.some((o) => o.exchangeAttached) ?? false;
  const decayNotice = cov?.orders?.some((o) =>
    summaryHasPremiumSlExposure(o.tpsl),
  )
    ? premiumDecayInForceNotice(parseOptionExpiryTs(p.ref.symbol))
    : undefined;
  const editable = p.side === 'long';
  const editLabel =
    p.protection === 'none' ? t('tpsl-set-tp-sl') : t('tpsl-edit-tp-sl');
  const notes: { text: string; tone?: string }[] = [];
  if (decayNotice)
    notes.push({ text: decayNotice.badge, tone: 'text-warning' });
  if (exchangeSide)
    notes.push({
      text: t(
        'option-includes-exchange-side-protection-exchange-authoritative',
      ),
    });
  if (cov?.foreignPosition)
    notes.push({ text: t('option-includes-position-not-opened-through-hoko') });
  return (
    <span className='inline-flex flex-col items-start gap-0.5'>
      <span className={`flex items-center gap-1 ${tone}`}>
        <span>
          {label}
          {qty && <span className='ml-1 font-mono text-[10px]'>{qty}</span>}
        </span>
        {notes.length > 0 && (
          <Hint
            className={`shrink-0 ${notes.some((n) => n.tone) ? 'text-warning' : 'text-faint'}`}
            text={
              <span className='flex flex-col gap-1'>
                {notes.map((n) => (
                  <span key={n.text} className={n.tone}>
                    {n.text}
                  </span>
                ))}
              </span>
            }
          >
            <Info className='size-3' />
          </Hint>
        )}
        {editable && (
          <Tooltip tapToOpen={false}>
            <TooltipTrigger asChild>
              <button
                type='button'
                onClick={() => setManaging(true)}
                aria-label={editLabel}
                className='tap-area shrink-0 text-faint hover:text-primary'
              >
                <Pencil className='size-3' />
              </button>
            </TooltipTrigger>
            <TooltipContent>{editLabel}</TooltipContent>
          </Tooltip>
        )}
      </span>
      {managing && (
        <OptionProtectionSetDialog
          position={p}
          onClose={() => setManaging(false)}
        />
      )}
    </span>
  );
}

function conditionalTriggerText(c: ConditionalOrderView): string {
  if (c.kind === 'timed_close' && c.triggerAt !== undefined) {
    return t('option-close-v0', { v0: fmtTime(c.triggerAt) });
  }
  if (!c.trigger) {
    return isBreakevenBackstop(c) ? t('tpsl-breakeven-backstop-dormant') : '—';
  }
  const src = triggerSourceLabel(c.trigger);
  if (c.trailing) {
    const pct = c.trailing.callbackPct;
    const cb =
      pct !== undefined
        ? t('option-fires-v0-retracement', { v0: fmtPct(pct) })
        : t('option-fires-v0-retracement-abs', {
            v0: fmtPx(c.trailing.callbackAbs ?? '0'),
          });
    const up = legFavorableUp(c);
    const floor = trailingEffectiveFloor({
      favorableUp: up,
      hardStop: Number(c.trailing.hardStopPrice),
      breakevenFloor: Number(c.effectiveTriggerPrice),
    });
    if (c.trailingExtreme === undefined) {
      if (floor !== undefined) {
        return t('option-cb-src-stop-line-v2-trails', {
          cb,
          src,
          v2: fmtPx(String(floor)),
          v3: fmtPx(c.trailing.activationPrice),
        });
      }
      return t('option-cb-not-active-src-activation-v2', {
        cb,
        src,
        v2: fmtPx(c.trailing.activationPrice),
      });
    }
    const level = trailingTriggerLevel({
      favorableUp: up,
      extreme: Number(c.trailingExtreme),
      ...(pct !== undefined
        ? { callbackPct: Number(pct) }
        : { callbackAbs: Number(c.trailing.callbackAbs ?? 0) }),
      ...(floor !== undefined ? { breakevenFloor: floor } : {}),
    });
    return t('option-cb-active-src-extreme-v2-v3', {
      cb,
      src,
      v2: fmtPx(c.trailingExtreme),
      v3: fmtPx(String(level)),
    });
  }
  return `${src} ${c.trigger.direction === 'risesTo' ? '≥' : '≤'} ${fmtPx(c.trigger.price)}${fixedLegFloorSuffix(c)}`;
}

function ConditionalTrigger({ leg }: { leg: ConditionalOrderView }) {
  const tip = leg.trigger ? fixedLegFloorTip(leg, fmtPx) : undefined;
  return (
    <>
      {conditionalTriggerText(leg)}
      {tip ? <InfoTip text={tip} className='ml-0.5' /> : null}
    </>
  );
}

function fmtPct(v: string): string {
  const n = Number(v);
  return Number.isFinite(n) ? String(truncTo(n, 2)) : v;
}

function condGroupView(legs: ConditionalOrderView[]) {
  const head = legs[0] as ConditionalOrderView;
  const userLegs = legs.filter((l) => !isBreakevenBackstop(l));
  const actionable = legs.filter(
    (l) => l.status === 'pending' || l.status === 'active',
  );
  return {
    head,
    actionable,
    amendable: actionable.filter(
      (l) =>
        ((l.kind === 'tp' || l.kind === 'sl') && !isBreakevenBackstop(l)) ||
        isAmendablePlanLeg(l),
    ),
    amended: legs.some((l) => l.amendedAt),
    kindLabel: !userLegs[0]
      ? t('tpsl-breakeven-backstop')
      : userLegs.length === 1
        ? CONDITIONAL_KIND_TEXT[userLegs[0].kind]
        : userLegs.filter((l) => l.kind === 'tp').length > 1
          ? t('tpsl-staged-tp-sl')
          : t('tpsl-tp-sl'),
    scope: userLegs.every((l) => l.kind === 'tp' || l.kind === 'sl')
      ? userLegs.some((l) => l.quantity === undefined)
        ? undefined
        : userLegs.every((l) => Number(l.quantity) >= 100)
      : undefined,
    ofPosition:
      userLegs.length > 0 && userLegs.every((l) => l.scope === 'position'),
  };
}

function condLegTag(l: ConditionalOrderView): string | undefined {
  if (isBreakevenBackstop(l)) return t('tpsl-breakeven-backstop');
  if (l.kind === 'tp') return t('perp-leg-tp');
  if (l.kind === 'sl') return t('perp-leg-sl');
  return undefined;
}

function condLegColor(kind: ConditionalOrderView['kind']): string {
  return kind === 'tp' ? 'text-up' : 'text-down';
}

function condQtyText(l: ConditionalOrderView): string {
  if (isBreakevenBackstop(l)) return t('tpsl-breakeven-backstop-remaining');
  if (l.quantity === undefined) return t('misc-all');
  return l.kind === 'entry'
    ? t('option-quantity-contract', { quantity: l.quantity })
    : `${l.quantity}%`;
}

function condDecayNotice(l: ConditionalOrderView) {
  return l.kind === 'sl' &&
    (l.status === 'pending' || l.status === 'active') &&
    isPremiumAxisSource(l.trigger?.source)
    ? premiumDecayInForceNotice(parseOptionExpiryTs(l.symbol))
    : undefined;
}

function TerminatedDivider() {
  return (
    <div className='px-1 pt-3 pb-1 text-[10px] text-faint'>
      {t('tpsl-recently-voided-last-24h')}
    </div>
  );
}

function CondLegStatus({ leg: l }: { leg: ConditionalOrderView }) {
  return (
    <CondStatusView
      status={l.status}
      decayNotice={condDecayNotice(l)}
      reason={conditionalFailReason(l)}
    />
  );
}

function condMergedStatus(legs: ConditionalOrderView[]): ReactNode | undefined {
  const [first] = legs;
  if (
    !first ||
    legs.length < 2 ||
    first.status === 'failed' ||
    legs.some((l) => l.status !== first.status)
  ) {
    return undefined;
  }
  return (
    <CondStatusView
      status={first.status}
      decayNotice={legs.map(condDecayNotice).find(Boolean)}
      reason={undefined}
    />
  );
}

function CondStatusView({
  status,
  decayNotice,
  reason,
}: {
  status: ConditionalOrderView['status'];
  decayNotice: ReturnType<typeof condDecayNotice>;
  reason: string | undefined;
}) {
  return (
    <>
      <span className='inline-flex items-center gap-1'>
        <span
          className={
            status === 'triggered'
              ? 'text-warning'
              : status === 'active'
                ? 'text-primary'
                : status === 'failed'
                  ? 'text-destructive'
                  : 'text-muted-foreground'
          }
        >
          {CONDITIONAL_STATUS_TEXT[status]}
        </span>
        {decayNotice && (
          <Hint
            className='inline-flex items-center text-warning'
            text={decayNotice.detail}
          >
            <Info aria-hidden className='size-3' />
            <span className='sr-only'>{decayNotice.badge}</span>
          </Hint>
        )}
      </span>
      {reason && (
        <span className='block text-[10px] text-muted-foreground'>
          {reason}
        </span>
      )}
      {status === 'pending' && (
        <span className='block text-[10px] text-faint'>
          {t('option-takes-effect-once-entry-fills')}
        </span>
      )}
    </>
  );
}

function ConditionalsTable({
  groups,
  terminated = [],
  positions,
  openOrderIds,
}: {
  groups: { key: string; legs: ConditionalOrderView[] }[];
  terminated?: { key: string; legs: ConditionalOrderView[] }[];
  positions: readonly OptionPanelPosition[];
  openOrderIds: ReadonlySet<string> | undefined;
}) {
  const trigger = useCancelTriggerOrder();
  const [confirming, setConfirming] = useState<ConditionalOrderView[] | null>(
    null,
  );
  const [amending, setAmending] = useState<string[] | null>(null);
  const targetOf = (legs: ConditionalOrderView[]) =>
    optionRowTpslEditTarget(legs, positions, openOrderIds);
  const [setEdit, setSetEdit] = useState<{
    position: OptionPanelPosition;
    removeLegIds?: string[];
  } | null>(null);
  const setEditPosition =
    setEdit &&
    (positions.find(
      (p) =>
        p.side === 'long' &&
        p.accountId === setEdit.position.accountId &&
        p.ref.exchange === setEdit.position.ref.exchange &&
        p.ref.symbol === setEdit.position.ref.symbol,
    ) ??
      setEdit.position);
  const openAmend = (
    legs: ConditionalOrderView[],
    amendable: ConditionalOrderView[],
  ) => {
    const target = targetOf(legs);
    if (target.kind === 'set') setSetEdit({ position: target.position });
    else setAmending(amendable.map((l) => l.id));
  };
  const openCancel = (
    legs: ConditionalOrderView[],
    actionable: ConditionalOrderView[],
  ) => {
    const target = targetOf(legs);
    if (target.kind === 'set') {
      setSetEdit({
        position: target.position,
        removeLegIds: actionable
          .filter((l) => !isBreakevenBackstop(l))
          .map((l) => l.id),
      });
    } else setConfirming(actionable);
  };
  const canAmend = (legs: ConditionalOrderView[]) => {
    const target = targetOf(legs);
    return target.kind === 'set' || target.amendable;
  };
  const head0 = confirming?.[0] as ConditionalOrderView | undefined;
  const amendingLive = amending
    ? groups.flatMap((g) => g.legs).filter((l) => amending.includes(l.id))
    : [];
  const allGroups = [
    ...groups.map((g) => ({ ...g, dead: false })),
    ...terminated.map((g) => ({ ...g, dead: true })),
  ];
  const firstDead = terminated.length > 0 ? groups.length : -1;
  const amendLabel = (amended: boolean) =>
    tNodes('option-amend-v0', {
      v0: amended && (
        <span className='ml-1 text-[9px] text-primary'>
          {t('option-amended')}
        </span>
      ),
    });

  return (
    <>
      <div className='md:hidden'>
        {allGroups.map(({ key, legs, dead }, i) => {
          const {
            head,
            actionable,
            amendable,
            amended,
            kindLabel,
            scope,
            ofPosition,
          } = condGroupView(legs);
          const showKind = kindLabel !== t('tpsl-tp-sl');
          const scopeText =
            scope === undefined
              ? undefined
              : ofPosition
                ? scope
                  ? t('perp-whole-position')
                  : t('perp-partial-position')
                : scope
                  ? t('option-whole-order')
                  : t('option-part-order');
          return (
            <Fragment key={key}>
              {i === firstDead && <TerminatedDivider />}
              <div
                className={cn(
                  'border-border/60 border-b last:border-0',
                  dead && 'opacity-70',
                )}
              >
                <OrderCard
                  name={head.symbol}
                  nameOwnLine
                  meta={fmtTime(head.createdAt)}
                  chips={
                    <>
                      {showKind || scopeText === undefined ? (
                        <CardChip tone='accent'>{kindLabel}</CardChip>
                      ) : null}
                      {scopeText && (
                        <CardChip
                          tone={showKind ? 'neutral' : 'accent'}
                          hint={t(
                            'option-percentage-measured-against-entry-orders-filled',
                          )}
                        >
                          {scopeText}
                        </CardChip>
                      )}
                      <ExchangeTag
                        exchange={head.exchange}
                        simulated={head.simulated}
                        className={CHIP_SIZE}
                      />
                      {[...new Set(legs.map((l) => l.status))].map((s) => (
                        <CardChip
                          key={s}
                          tone={
                            s === 'triggered'
                              ? 'warning'
                              : s === 'active'
                                ? 'accent'
                                : 'neutral'
                          }
                          {...(s === 'pending'
                            ? {
                                hint: t('option-takes-effect-once-entry-fills'),
                              }
                            : {})}
                        >
                          {CONDITIONAL_STATUS_TEXT[s]}
                        </CardChip>
                      ))}
                      {(() => {
                        const notice = legs.map(condDecayNotice).find(Boolean);
                        return notice ? (
                          <CardChip tone='warning' hint={notice.detail}>
                            {notice.badge}
                          </CardChip>
                        ) : null;
                      })()}
                    </>
                  }
                  actions={
                    actionable.length > 0 ? (
                      <>
                        {amendable.length > 0 && canAmend(legs) && (
                          <CardButton
                            onClick={() => openAmend(legs, amendable)}
                            disabled={trigger.isPending}
                          >
                            {amendLabel(amended)}
                          </CardButton>
                        )}
                        <CardButton
                          onClick={() => openCancel(legs, actionable)}
                          disabled={trigger.isPending}
                        >
                          {t('positions-cancel')}
                        </CardButton>
                      </>
                    ) : undefined
                  }
                >
                  <CardFields>
                    {legs.map((l) => {
                      const tag = condLegTag(l);
                      const label = (text: string) =>
                        tag ? (
                          <>
                            <span className={condLegColor(l.kind)}>{tag}</span>{' '}
                            {text}
                          </>
                        ) : (
                          text
                        );
                      return (
                        <Fragment key={l.id}>
                          <CardField
                            span={l.trailing ? 2 : undefined}
                            label={label(t('option-trigger'))}
                            value={<ConditionalTrigger leg={l} />}
                            wrap
                          />
                          <CardField
                            label={label(t('order-quantity'))}
                            value={condQtyText(l)}
                            align={l.trailing ? 'start' : 'end'}
                            {...(l.trailing ? { span: 2 as const } : {})}
                          />
                        </Fragment>
                      );
                    })}
                  </CardFields>
                </OrderCard>
              </div>
            </Fragment>
          );
        })}
      </div>

      <div className='hidden overflow-x-auto md:block'>
        <table className='w-full min-w-130 text-left text-xs'>
          <thead>
            <tr className='border-border border-b text-[11px] text-muted-foreground'>
              <th className='py-2 pr-3 font-normal'>{t('misc-instrument')}</th>
              <th className='py-2 pr-3 font-normal'>{t('positions-type')}</th>
              <th className='py-2 pr-3 font-normal'>{t('option-trigger')}</th>
              <th className='py-2 pr-3 font-normal'>{t('order-quantity')}</th>
              <th className='py-2 pr-3 font-normal'>{t('order-status')}</th>
              <th className='py-2 font-normal' />
            </tr>
          </thead>
          <tbody>
            {allGroups.map(({ key, legs, dead }, i) => {
              const { head, actionable, amendable, amended, kindLabel } =
                condGroupView(legs);
              const legLines = (
                render: (l: ConditionalOrderView) => ReactNode,
              ) =>
                legs.length === 1 ? (
                  render(head)
                ) : (
                  <span className='flex flex-col gap-0.5 leading-tight'>
                    {legs.map((l) => (
                      <span
                        key={l.id}
                        className='flex items-baseline gap-1 whitespace-nowrap'
                      >
                        <span
                          className={`shrink-0 text-[10px] ${condLegColor(l.kind)}`}
                        >
                          {condLegTag(l)}
                        </span>
                        <span className='min-w-0'>{render(l)}</span>
                      </span>
                    ))}
                  </span>
                );
              return (
                <Fragment key={key}>
                  {i === firstDead && (
                    <tr>
                      <td
                        colSpan={6}
                        className='pt-3 pb-1 text-[10px] text-faint'
                      >
                        {t('tpsl-recently-voided-last-24h')}
                      </td>
                    </tr>
                  )}
                  <tr
                    className={cn(
                      'border-border/60 border-b',
                      dead && 'opacity-70',
                    )}
                  >
                    <td className='py-2.5 pr-3'>
                      <div className='whitespace-nowrap font-mono font-semibold text-[11px]'>
                        {head.symbol}
                      </div>
                      <div className='text-[10px] text-faint'>
                        {EXCHANGE_NAMES[head.exchange] ?? head.exchange}
                        {head.simulated && (
                          <span className='ml-1 font-semibold text-warning'>
                            {t('shell-demo')}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className='whitespace-nowrap py-2.5 pr-3'>
                      {kindLabel}
                    </td>
                    <td className='py-2.5 pr-3 font-mono text-[11px]'>
                      {legLines((l) => (
                        <ConditionalTrigger leg={l} />
                      ))}
                    </td>
                    <td className='py-2.5 pr-3 font-mono text-[11px]'>
                      {legLines((l) => condQtyText(l))}
                    </td>
                    <td className='py-2.5 pr-3'>
                      {condMergedStatus(legs) ??
                        legLines((l) => <CondLegStatus leg={l} />)}
                    </td>
                    <td className='py-2.5 text-right'>
                      {actionable.length > 0 && (
                        <span className='inline-flex items-center gap-1'>
                          {amendable.length > 0 && canAmend(legs) && (
                            <button
                              type='button'
                              onClick={() => openAmend(legs, amendable)}
                              className='pointer-coarse:min-h-7 rounded border border-input px-2 py-1 text-[11px] text-muted-foreground hover:border-primary hover:text-primary'
                            >
                              {amendLabel(amended)}
                            </button>
                          )}
                          <button
                            type='button'
                            onClick={() => openCancel(legs, actionable)}
                            disabled={trigger.isPending}
                            className='pointer-coarse:min-h-7 rounded border border-input px-2 py-1 text-[11px] text-muted-foreground hover:border-destructive hover:text-destructive disabled:opacity-50'
                          >
                            {t('positions-cancel')}
                          </button>
                        </span>
                      )}
                    </td>
                  </tr>
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>

      {amendingLive.length === 1 &&
      amendingLive[0] &&
      (amendingLive[0].kind === 'entry' ||
        amendingLive[0].kind === 'timed_close') ? (
        <OptionPlanAmendDialog
          leg={amendingLive[0]}
          onClose={() => setAmending(null)}
        />
      ) : (
        amendingLive.length > 0 && (
          <AmendConditionalDialog
            items={amendingLive}
            onClose={() => setAmending(null)}
          />
        )
      )}
      {setEdit && setEditPosition && (
        <OptionProtectionSetDialog
          position={setEditPosition}
          removeLegIds={setEdit.removeLegIds}
          onClose={() => setSetEdit(null)}
        />
      )}
      {confirming && (
        <ModalSheet onClose={() => setConfirming(null)} className='md:w-100'>
          <div className='flex flex-col gap-3 p-4 pb-[max(1rem,env(safe-area-inset-bottom))] md:pb-4'>
            <div className='font-semibold text-sm'>
              {t('option-cancel-conditional-order')}
            </div>
            <div className='text-[11px] text-muted-foreground'>
              {confirming.length > 1
                ? t('option-these-legs-all-sit-one-order')
                : tNodes('option-v0-v1-v2-once-canceled-no', {
                    v0: head0 ? conditionalKindText(head0) : '—',
                    v1: head0?.symbol ?? '—',
                    v2: head0 ? conditionalTriggerText(head0) : '—',
                    v3:
                      head0?.kind === 'tp' || head0?.kind === 'sl'
                        ? t('option-legs-tp-sl-protection-goes')
                        : '',
                  })}
            </div>
            {confirming.length > 1 && (
              <ConfirmDetail
                rows={[
                  [t('misc-instrument'), head0?.symbol ?? '—'],
                  ...confirming.map(
                    (l) =>
                      [conditionalKindText(l), conditionalTriggerText(l)] as [
                        string,
                        string,
                      ],
                  ),
                ]}
              />
            )}
            <div className='flex gap-2.5'>
              <button
                type='button'
                onClick={() => setConfirming(null)}
                disabled={trigger.isPending}
                className='basis-24 rounded-lg border border-input py-2.5 text-muted-foreground text-sm disabled:opacity-60'
              >
                {t('positions-keep')}
              </button>
              <button
                type='button'
                disabled={trigger.isPending}
                onClick={() =>
                  confirming.length > 1
                    ? trigger.cancelPlatformGroup(
                        confirming.map((l) => l.id),
                        { onSuccess: () => setConfirming(null) },
                      )
                    : trigger.cancelPlatformSide(head0?.id ?? '', {
                        onSuccess: () => setConfirming(null),
                      })
                }
                className='flex-1 rounded-lg bg-destructive py-2.5 font-bold text-destructive-foreground text-sm hover:brightness-110 disabled:opacity-60'
              >
                {trigger.isPending
                  ? t('positions-canceling')
                  : t('positions-cancel')}
              </button>
            </div>
          </div>
        </ModalSheet>
      )}
    </>
  );
}

interface SettlementRow {
  exchange: string;
  symbol: string;
  side?: 'long' | 'short';
  quantity?: string;
  settlementPrice?: string;
  pnl: string;
  pnlCurrency: string;
  simulated: boolean;
  settledTs: number;
}

function SettlementsTable({
  rows,
  hasMore,
  loadingMore,
  onLoadMore,
}: {
  rows: SettlementRow[];
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
}) {
  const view = (r: SettlementRow) => {
    const s = parseOptionSymbol(r.symbol);
    return {
      s,
      bullish: r.side ? isBullishOnUnderlying(r.side, s.isPut) : undefined,
      up: Number(r.pnl) >= 0,
      qtyText: r.quantity ? `${fmtQty(r.quantity)} ${s.asset}` : '—',
      priceText: r.settlementPrice
        ? `${fmtPx(r.settlementPrice)} ${s.unit}`
        : '—',
    };
  };
  return (
    <div>
      <div className='md:hidden'>
        {rows.map((r) => {
          const { s, bullish, up, qtyText, priceText } = view(r);
          return (
            <div
              key={`${r.exchange}:${r.symbol}:${r.settledTs}`}
              className='border-border/60 border-b last:border-0'
            >
              <OrderCard
                name={r.symbol}
                nameOwnLine
                meta={fmtTime(r.settledTs)}
                chips={
                  <>
                    {bullish === undefined ? (
                      <CardChip
                        hint={t('option-entries-such-worthless-expiry-do-not')}
                      >
                        —
                      </CardChip>
                    ) : (
                      <CardChip tone={bullish ? 'up' : 'down'}>
                        {bullish ? t('positions-long') : t('positions-short')}·
                        {s.kind}
                      </CardChip>
                    )}
                    <ExchangeTag
                      exchange={r.exchange}
                      simulated={r.simulated}
                      className={CHIP_SIZE}
                    />
                  </>
                }
              >
                <CardFields>
                  <CardField label={t('order-quantity')} value={qtyText} />
                  <CardField
                    label={t('option-settlement-price')}
                    value={priceText}
                    align='end'
                  />
                  <CardField
                    label={t('option-settlement-pnl')}
                    value={fmtSignedPnl(r.pnl, r.pnlCurrency)}
                    tone={up ? 'text-up' : 'text-down'}
                  />
                </CardFields>
              </OrderCard>
            </div>
          );
        })}
      </div>

      <div className='hidden overflow-x-auto md:block'>
        <table className='w-full min-w-130 text-left text-xs'>
          <thead>
            <tr className='border-border border-b text-[11px] text-muted-foreground'>
              <th className='py-2 pr-3 font-normal'>{t('misc-instrument')}</th>
              <th className='py-2 pr-3 font-normal'>{t('order-side')}</th>
              <th className='py-2 pr-3 text-right font-normal'>
                {t('order-quantity')}
              </th>
              <th className='py-2 pr-3 text-right font-normal'>
                {t('option-settlement-price')}
              </th>
              <th className='py-2 pr-3 text-right font-normal'>
                {t('option-settlement-pnl')}
              </th>
              <th className='py-2 text-right font-normal'>
                {t('option-settled')}
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const { s, bullish, up, qtyText, priceText } = view(r);
              return (
                <tr
                  key={`${r.exchange}:${r.symbol}:${r.settledTs}`}
                  className='border-border/60 border-b font-mono text-[11px]'
                >
                  <td className='py-2.5 pr-3'>
                    <div className='font-semibold'>{r.symbol}</div>
                    <div className='font-sans text-[10px] text-faint'>
                      {EXCHANGE_NAMES[r.exchange] ?? r.exchange}
                      {r.simulated && (
                        <span className='ml-1 font-semibold text-warning'>
                          {t('shell-demo')}
                        </span>
                      )}
                    </div>
                  </td>
                  <td className='py-2.5 pr-3 font-sans'>
                    {bullish === undefined ? (
                      <Hint
                        className='text-faint'
                        text={t('option-entries-such-worthless-expiry-do-not')}
                      >
                        —
                      </Hint>
                    ) : (
                      <span className={bullish ? 'text-up' : 'text-down'}>
                        {bullish ? t('positions-long') : t('positions-short')}·
                        {s.kind}
                      </span>
                    )}
                  </td>
                  <td className='py-2.5 pr-3 text-right'>{qtyText}</td>
                  <td className='py-2.5 pr-3 text-right'>{priceText}</td>
                  <td
                    className={`py-2.5 pr-3 text-right ${up ? 'text-up' : 'text-down'}`}
                  >
                    {fmtSignedPnl(r.pnl, r.pnlCurrency)}
                  </td>
                  <td className='py-2.5 text-right'>{fmtTime(r.settledTs)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {hasMore && (
        <div className='border-border/60 border-t px-3 py-2.5 text-center'>
          <button
            type='button'
            onClick={onLoadMore}
            disabled={loadingMore}
            className='tap-h text-[12px] text-primary hover:brightness-110 disabled:opacity-40'
          >
            {loadingMore ? t('shell-loading') : t('order-load-more')}
          </button>
        </div>
      )}
    </div>
  );
}

export function OptionActivityPanel({
  highlightOrderId,
  initialTab,
}: {
  highlightOrderId?: string;
  initialTab?: 'positions';
}) {
  const [tab, setTab] = useState<
    'orders' | 'positions' | 'orderHistory' | 'fillHistory' | 'settlements'
  >(initialTab ?? 'orders');
  const [sub, setSub] = useState<OrderSubTab>('plain');
  const rootRef = useRef<HTMLElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  const [inView, setInView] = useState(false);

  const ordersQ = useOptionOpenOrders();
  const orders = ordersQ.data?.orders ?? [];
  const ordersError = ordersQ.data?.error
    ? (ACTIVITY_ERROR_TEXT[ordersQ.data.error] ??
      t('option-open-orders-unavailable-right-now'))
    : undefined;

  const posQ = useOptionPositions();
  const positions = posQ.data?.positions ?? [];
  const posError = posQ.data?.error;

  const conditionalsQ = useConditionalOrders();
  const conditionals = conditionalsQ.data?.items ?? [];
  const terminated = conditionalsQ.data?.terminated ?? [];
  const condBy = {
    plan: conditionals.filter((o) => platformOrderSubTab(o) === 'plan'),
    tpsl: conditionals.filter((o) => platformOrderSubTab(o) === 'tpsl'),
    trail: conditionals.filter((o) => platformOrderSubTab(o) === 'trail'),
  };
  const condRows = {
    plan: condBy.plan.map((c) => ({ key: c.id, legs: [c] })),
    tpsl: groupPlatformCondByOrder(condBy.tpsl),
    trail: condBy.trail.map((c) => ({ key: c.id, legs: [c] })),
  };
  const condDead = {
    plan: terminated
      .filter((o) => platformOrderSubTab(o) === 'plan')
      .map((c) => ({ key: c.id, legs: [c] })),
    tpsl: terminated
      .filter((o) => platformOrderSubTab(o) === 'tpsl')
      .map((c) => ({ key: c.id, legs: [c] })),
    trail: terminated
      .filter((o) => platformOrderSubTab(o) === 'trail')
      .map((c) => ({ key: c.id, legs: [c] })),
  };

  const orderHistoryQ = useActivityOrderHistory('option', {
    includeConditionals: true,
  });
  const orderHistory = (orderHistoryQ.data?.pages ?? []).flatMap(
    (p) => p.orders,
  );
  const orderHistoryConds = (orderHistoryQ.data?.pages ?? []).flatMap(
    (p) => p.conditionals ?? [],
  );
  const [fillAttribution, setFillAttribution] =
    useState<FillAttribution>('hoko');
  const fillHistoryQ = useActivityFills('option', fillAttribution);
  const fillHistory = (fillHistoryQ.data?.pages ?? []).flatMap((p) => p.fills);

  const settlementsQ = useOptionSettlements();
  const settlements = (settlementsQ.data?.pages ?? []).flatMap(
    (p) => p.settlements,
  );

  useEffect(() => {
    const sc = tabsRef.current;
    const el = sc?.querySelector<HTMLElement>(`[data-tab="${tab}"]`);
    if (!sc || !el) return;
    const pad = 8;
    const scLeft = sc.getBoundingClientRect().left;
    const elRect = el.getBoundingClientRect();
    const left = elRect.left - scLeft + sc.scrollLeft;
    const right = left + elRect.width;
    if (left < sc.scrollLeft) {
      sc.scrollLeft = Math.max(0, left - pad);
    } else if (right > sc.scrollLeft + sc.clientWidth) {
      sc.scrollLeft = right - sc.clientWidth + pad;
    }
  }, [tab]);

  const sync = useSyncOptionActivity();
  const syncedAt = ordersQ.data?.syncedAt ?? posQ.data?.syncedAt;
  const syncError = ordersQ.data?.syncError ?? posQ.data?.syncError;
  const syncErrorDetail =
    ordersQ.data?.syncErrorDetail ?? posQ.data?.syncErrorDetail;

  useEffect(() => {
    const check = () => {
      const el = rootRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      setInView(r.top < window.innerHeight && r.bottom > 0);
    };
    check();
    window.addEventListener('scroll', check, { passive: true });
    window.addEventListener('resize', check);
    return () => {
      window.removeEventListener('scroll', check);
      window.removeEventListener('resize', check);
    };
  }, []);
  const chipParts = [
    orders.length > 0 && t('option-orders-length', { length: orders.length }),
    positions.length > 0 &&
      t('option-positions-length', { length: positions.length }),
  ].filter(Boolean);

  const subTabs: { key: OrderSubTab; label: string }[] = [
    {
      key: 'plain',
      label: t('perp-limit-market-length', { length: orders.length }),
    },
    {
      key: 'plan',
      label: t('perp-trigger-orders-length', { length: condRows.plan.length }),
    },
    {
      key: 'tpsl',
      label: t('perp-tp-sl-length', { length: condRows.tpsl.length }),
    },
    {
      key: 'trail',
      label: t('perp-trailing-orders-length', {
        length: condRows.trail.length,
      }),
    },
  ];

  const tabs = [
    {
      key: 'orders' as const,
      label: t('option-open-orders'),
      count:
        orders.length +
        condRows.plan.length +
        condRows.tpsl.length +
        condRows.trail.length,
    },
    {
      key: 'positions' as const,
      label: t('option-positions'),
      count: positions.length,
    },
    {
      key: 'orderHistory' as const,
      label: t('positions-order-history'),
      count: 0,
    },
    {
      key: 'fillHistory' as const,
      label: t('positions-trade-history'),
      count: 0,
    },
    {
      key: 'settlements' as const,
      label: t('option-settled-status'),
      count: settlements.length,
    },
  ];

  return (
    <>
      <section
        id={OPTION_ACTIVITY_ANCHOR}
        ref={rootRef}
        className='mt-4 scroll-mt-4 rounded-lg border border-input bg-card p-4'
      >
        <div className='mb-3 flex items-end gap-1 border-border border-b'>
          <TabScrollX
            className='-mb-px min-w-0'
            trackClassName='flex items-end gap-0.5 sm:gap-1'
            scrollRef={tabsRef}
          >
            {tabs.map((item) => (
              <button
                key={item.key}
                type='button'
                data-tab={item.key}
                onClick={() => setTab(item.key)}
                className={`tap-h shrink-0 whitespace-nowrap border-b-2 px-2 pb-2 text-[13px] sm:px-3 ${
                  tab === item.key
                    ? 'border-primary font-bold text-foreground'
                    : 'border-transparent text-muted-foreground hover:text-foreground'
                }`}
              >
                {item.label}
                {item.count > 0 && (
                  <span className='ml-1 font-mono text-[11px]'>
                    ({item.count})
                  </span>
                )}
              </button>
            ))}
          </TabScrollX>
          <span className='mb-2 ml-auto flex shrink-0 items-center gap-2'>
            {syncedAt !== undefined && (
              <SyncCountdown
                className='whitespace-nowrap font-mono text-[10px] text-faint'
                syncedAt={syncedAt}
                syncing={sync.isPending}
              />
            )}
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type='button'
                  aria-label={t('perp-sync')}
                  onClick={() => {
                    if (!sync.isPending) sync.mutate();
                  }}
                  className='tap-area rounded border border-input p-1 text-muted-foreground hover:border-primary/60 hover:text-primary'
                >
                  <RefreshCw
                    className={`size-3 ${sync.isPending ? 'animate-spin' : ''}`}
                  />
                </button>
              </TooltipTrigger>
              <TooltipContent>
                {sync.isPending
                  ? t('perp-syncing')
                  : t('option-sync-latest-orders-positions-from-exchange')}
              </TooltipContent>
            </Tooltip>
          </span>
        </div>
        {sync.isError && (
          <div className='mb-2 text-right text-[11px] text-warning'>
            {sync.error.message}
          </div>
        )}
        {!sync.isError && syncError && (
          <div className='mb-2 text-right text-[11px] text-warning'>
            {tNodes('option-sync-failed-so-list-may-stale', {
              v0:
                ACTIVITY_ERROR_TEXT[syncError] ??
                t(
                  'option-exchange-temporarily-unavailable-retry-automatically',
                ),
              v1: syncErrorDetail && (
                <span className='text-faint'>
                  {tNodes('option-syncerrordetail', { syncErrorDetail })}
                </span>
              ),
            })}
          </div>
        )}

        {tab === 'orders' && (
          <>
            <TabScrollX
              className='mb-3'
              trackClassName='flex gap-1 text-[11px]'
            >
              {subTabs.map((item) => (
                <button
                  key={item.key}
                  type='button'
                  onClick={() => setSub(item.key)}
                  className={`pointer-coarse:min-h-7 shrink-0 whitespace-nowrap rounded-md px-2.5 py-1 transition-colors ${
                    sub === item.key
                      ? 'bg-secondary font-semibold text-foreground'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </TabScrollX>
            {sub === 'plain' ? (
              <>
                <StatusRow
                  isPending={ordersQ.isPending}
                  isError={ordersQ.isError}
                  refetch={() => void ordersQ.refetch()}
                  errorText={ordersError}
                  emptyText={t('option-no-orders')}
                  reportLabel={t('option-open-orders')}
                  isEmpty={orders.length === 0}
                />
                {orders.length > 0 && (
                  <OrdersTable
                    orders={orders}
                    positions={positions}
                    highlightOrderId={highlightOrderId}
                  />
                )}
              </>
            ) : (
              <>
                <StatusRow
                  isPending={conditionalsQ.isPending}
                  isError={conditionalsQ.isError}
                  refetch={() => void conditionalsQ.refetch()}
                  emptyText={
                    sub === 'plan'
                      ? t('perp-no-trigger-orders')
                      : sub === 'tpsl'
                        ? t('perp-no-tp-sl-orders')
                        : t('perp-no-trailing-orders')
                  }
                  reportLabel={t('option-open-orders')}
                  isEmpty={
                    condRows[sub].length === 0 && condDead[sub].length === 0
                  }
                />
                {(condRows[sub].length > 0 || condDead[sub].length > 0) && (
                  <ConditionalsTable
                    groups={condRows[sub]}
                    terminated={condDead[sub]}
                    positions={positions}
                    openOrderIds={ordersQ.openIds}
                  />
                )}
              </>
            )}
          </>
        )}
        {tab === 'positions' && (
          <>
            <StatusRow
              isPending={posQ.isPending}
              isError={posQ.isError}
              refetch={() => void posQ.refetch()}
              errorText={
                positions.length === 0 && posError
                  ? (ACTIVITY_ERROR_TEXT[posError] ??
                    t('option-positions-unavailable-right-now'))
                  : undefined
              }
              emptyText={t('option-no-positions-they-appear-here-once')}
              reportLabel={t('option-positions')}
              isEmpty={positions.length === 0}
            />
            {positions.length > 0 && (
              <PositionsTable positions={positions} orders={orders} />
            )}
          </>
        )}
        {tab === 'orderHistory' && (
          <>
            <StatusRow
              isPending={orderHistoryQ.isPending}
              isError={orderHistoryQ.isError}
              refetch={() => void orderHistoryQ.refetch()}
              emptyText={t('option-no-order-history-filled-canceled-expired')}
              reportLabel={t('positions-order-history')}
              isEmpty={
                orderHistory.length === 0 && orderHistoryConds.length === 0
              }
            />
            <PageSizeBar
              left={<OrderHistoryScopeNote />}
              pageSize={orderHistory.length > 0 || orderHistoryConds.length > 0}
            />
            {(orderHistory.length > 0 || orderHistoryConds.length > 0) && (
              <OrderHistoryTable
                rows={orderHistory}
                conditionals={orderHistoryConds}
                hasMore={orderHistoryQ.hasNextPage}
                loadingMore={orderHistoryQ.isFetchingNextPage}
                onLoadMore={() => void orderHistoryQ.fetchNextPage()}
              />
            )}
          </>
        )}
        {tab === 'fillHistory' && (
          <>
            <StatusRow
              isPending={fillHistoryQ.isPending}
              isError={fillHistoryQ.isError}
              refetch={() => void fillHistoryQ.refetch()}
              emptyText={t('positions-no-trade-history')}
              reportLabel={t('positions-trade-history')}
              isEmpty={fillHistory.length === 0}
            />
            <PageSizeBar
              left={
                <FillAttributionToggle
                  value={fillAttribution}
                  onChange={setFillAttribution}
                />
              }
              pageSize={fillHistory.length > 0}
            />
            {fillHistory.length > 0 && (
              <FillHistoryTable
                rows={fillHistory}
                hasMore={fillHistoryQ.hasNextPage}
                loadingMore={fillHistoryQ.isFetchingNextPage}
                onLoadMore={() => void fillHistoryQ.fetchNextPage()}
              />
            )}
          </>
        )}
        {tab === 'settlements' && (
          <>
            <StatusRow
              isPending={settlementsQ.isPending}
              isError={settlementsQ.isError}
              refetch={() => void settlementsQ.refetch()}
              emptyText={t('option-no-settled-records-settlement-entries-from')}
              reportLabel={t('option-settled-status')}
              isEmpty={settlements.length === 0}
            />
            {settlements.length > 0 && (
              <>
                <PageSizeBar />
                <SettlementsTable
                  rows={settlements}
                  hasMore={settlementsQ.hasNextPage}
                  loadingMore={settlementsQ.isFetchingNextPage}
                  onLoadMore={() => void settlementsQ.fetchNextPage()}
                />
              </>
            )}
          </>
        )}
      </section>

      {!inView && chipParts.length > 0 && (
        <button
          type='button'
          onClick={scrollToOptionActivity}
          className='fixed right-4 bottom-[calc(var(--tabbar-h)+0.625rem)] z-40 rounded-full border border-input bg-card px-3.5 py-2 font-semibold text-xs shadow-lg md:hidden'
        >
          {chipParts.join(' · ')} ↓
        </button>
      )}
    </>
  );
}
