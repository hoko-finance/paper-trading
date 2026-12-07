import type {
  ActivityFill,
  ActivityOrder,
  ConditionalOrderView,
  ConditionalTriggerSource,
  ExchangeId,
  FillAttribution,
  Order,
  PerpPanelPosition,
  PerpPanelTpslLeg,
  PerpPlanOrder,
  Position,
  TradeNoteView as TradeNoteRecord,
} from '@hoko/schemas';
import {
  canAmendPlanAttachedTpsl,
  canCancelAttachedPositionTpsl,
  displaySymbol,
  isBreakevenBackstop,
  isPerpTriggerSource,
  planTpslUnreadable,
} from '@hoko/schemas';
import { cn, Tooltip, TooltipContent, TooltipTrigger } from '@hoko/ui';
import { Check, Copy, Pencil, Plus } from 'lucide-react';
import type { ReactNode } from 'react';
import {
  createContext,
  Fragment,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import type { CardAction, ChipTone } from '@/components/activity-layout';
import {
  ActionHeader,
  CARD_ACTIONS,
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
  ExecKindTag,
  ExternalFillTag,
  OrderOriginTag,
} from '@/components/activity-tables';
import {
  breakEvenClosePrice,
  ClosePerpPositionDialog,
  limitCloseCrosses,
} from '@/components/close-perp-position-dialog';
import { ConfirmDetail } from '@/components/confirm-detail';
import {
  FillAttributionToggle,
  OrderHistoryScopeNote,
} from '@/components/fill-attribution-toggle';
import { ActionHint, DisabledHint, Hint } from '@/components/hint';
import { ModalSheet } from '@/components/modal-sheet';
import { PageSizeBar } from '@/components/page-size-select';
import { PerpMarginDialog } from '@/components/perp-margin-dialog';
import {
  RealizedPnlHintBody,
  RealizedPnlSheet,
  realizedPnlBreakdown,
} from '@/components/realized-pnl';
import { InfoTip } from '@/components/stat-row';
import { fmtAgo, SyncCountdown } from '@/components/sync-countdown';
import { AmendConditionalDialog } from '@/components/tpsl/amend-conditional-dialog';
import {
  BackstopInline,
  BackstopName,
} from '@/components/tpsl/breakeven-backstop';
import { PerpOrderTpslDialog } from '@/components/tpsl/perp-order-tpsl-dialog';
import { AmendPlanOrderDialog } from '@/components/tpsl/perp-plan-amend-dialog';
import { AmendPlanTpslDialog } from '@/components/tpsl/perp-plan-tpsl-amend-dialog';
import { AmendPlanTpslGroupDialog } from '@/components/tpsl/perp-plan-tpsl-group-amend-dialog';
import { PerpPositionTpslDialog } from '@/components/tpsl/perp-position-tpsl-dialog';
import { PerpRowTpslAmendDialog } from '@/components/tpsl/perp-row-tpsl-amend-dialog';
import { TpslNote } from '@/components/tpsl-note';
import { TradeNoteEntry, useTradeNoteAddAction } from '@/components/trade-note';
import { TtlRemaining, ttlHintText } from '@/components/ttl-remaining';
import { useAccountPositionsStream } from '@/hooks/use-account-stream';
import { usePositionTicker } from '@/hooks/use-position-ticker';
import { currentLang, joinSep, t } from '@/i18n';
import { tNodes } from '@/i18n/trans';
import { useActivityTriggerOrders } from '@/lib/activity';
import { useCancelTriggerOrder } from '@/lib/activity-actions';
import {
  backstopArmedPrice,
  backstopStateText,
} from '@/lib/breakeven-backstop';
import {
  fixedLegFloorSuffix,
  fixedLegFloorTip,
} from '@/lib/breakeven-floor-hint';
import { useNeedsConfirm } from '@/lib/confirm-prefs';
import { fmtDateSecond } from '@/lib/display-time';
import { exchangeName } from '@/lib/exchanges';
import { snapToStep } from '@/lib/grid';
import {
  closeDirectionOf,
  groupPlanTpslByOco,
  groupPlatformCondByOrder,
  groupPositionTpslByOrder,
  legTriggerUp,
  type OrderSubTab,
  planLegOf,
  planOrderSubTab,
  platformOrderSubTab,
  type TradeDirection,
  tradeDirection,
} from '@/lib/order-subtabs';
import {
  decStr,
  fmtCcyAmount,
  fmtPct,
  fmtSignedCcyAmount,
  fmtSize,
  fmtUsd,
  orderLeverageBadge,
  parsePerpSymbol,
  perpTifBadge,
} from '@/lib/perp-format';
import { platformLegQty } from '@/lib/perp-leg-drafts';
import { livePositionPnl } from '@/lib/perp-live-pnl';
import { orderMarginEstimate } from '@/lib/perp-margin';
import {
  isDeterministicPerpReject,
  perpReadErrorText,
  useAmendPerpOrder,
  useCancelPerpOrder,
  useCancelPerpPlanOrder,
  useCancelPerpPlanOrderGroup,
  useCancelPerpPositionTpsl,
  useChasePerpOrder,
  useClosePerpPosition,
  usePerpActivity,
  usePerpAutoSync,
  usePerpIdempotencyKey,
  usePerpInstrument,
  usePerpTickSizes,
  useReversePerpPosition,
  useStopChasePerpOrder,
} from '@/lib/perp-orders';
import {
  exchangeRowAmend,
  planRowAmend,
  platformLegsPositionQty,
  platformRowAmend,
  type RowAmend,
} from '@/lib/perp-row-tpsl-targets';
import { trailingFloorOf, trailingLineOf } from '@/lib/perp-trailing-line';
import { positionRowKey } from '@/lib/position-row-key';
import { decimalsOf, fmtPrice, priceDecimals } from '@/lib/price-format';
import { tradeEnvSuffix } from '@/lib/trade-env-label';
import { truncTo } from '@/lib/truncate';
import { useOrderHover } from '@/stores/order-hover';

interface Row<T> {
  exchange: ExchangeId;
  item: T;
}

function Empty({ text }: { text: string }) {
  return (
    <div className='px-3 py-10 text-center text-muted-foreground text-xs'>
      {text}
    </div>
  );
}

function emptyText(empty: string, errors: { code: string }[]): string {
  return errors.length > 0
    ? t('perp-state-cannot-confirmed-no-data-please')
    : empty;
}

function ErrorBars({ errors }: { errors: { code: string }[] }) {
  if (errors.length === 0) return null;
  return errors.map((e) => (
    <div
      key={e.code}
      className='border-warning/30 border-b bg-warning/8 px-3 py-2 text-[11px] text-warning'
    >
      {perpReadErrorText(e.code)}
    </div>
  ));
}

function StaleBar({
  show,
  syncedAt,
  onSync,
  syncing,
}: {
  show: boolean;
  syncedAt?: number;
  onSync: () => void;
  syncing: boolean;
}) {
  if (!show) return null;
  return (
    <div className='flex items-center gap-2 border-warning/30 border-b bg-warning/8 px-3 py-2 text-[11px] text-warning'>
      <span>
        {tNodes('perp-automatic-sync-failed-so-data-may', {
          v0: syncedAt
            ? t('perp-last-reconciled-v0', { v0: fmtAgo(syncedAt) })
            : '',
        })}
      </span>
      <button
        type='button'
        onClick={onSync}
        disabled={syncing}
        className='underline underline-offset-2 disabled:opacity-40'
      >
        {syncing ? t('perp-syncing') : t('shell-retry')}
      </button>
    </div>
  );
}

function LoadMore({
  hasMore,
  loading,
  onLoad,
}: {
  hasMore: boolean;
  loading: boolean;
  onLoad: () => void;
}) {
  if (!hasMore) return null;
  return (
    <div className='border-border/60 border-t px-3 py-2.5 text-center'>
      <button
        type='button'
        onClick={onLoad}
        disabled={loading}
        className='text-[12px] text-primary hover:brightness-110 disabled:opacity-40'
      >
        {loading ? t('shell-loading') : t('order-load-more')}
      </button>
    </div>
  );
}

const PickInstrumentContext = createContext<
  ((exchange: ExchangeId, symbol: string) => void) | undefined
>(undefined);

function SymbolName({
  name,
  pick,
}: {
  name: string;
  pick?: { exchange: ExchangeId; symbol: string };
}) {
  const onPick = useContext(PickInstrumentContext);
  const body = (
    <>
      {name}
      <span className='ml-1 font-normal text-muted-foreground'>
        {t('order-perp')}
      </span>
    </>
  );
  if (!onPick || !pick) return body;
  return (
    <ActionHint text={t('order-show-contract-switch-order-form')}>
      <button
        type='button'
        onClick={() => onPick(pick.exchange, pick.symbol)}
        className='text-left hover:underline'
      >
        {body}
      </button>
    </ActionHint>
  );
}

export function AmendOrderDialog({
  order,
  exchange,
  onClose,
  initialPrice,
  onSubmitted,
  onFailed,
}: {
  order: Order & { accountId: string };
  exchange: ExchangeId;
  onClose: () => void;
  initialPrice?: string;
  onSubmitted?: (sent: { newPrice?: string; newQuantity?: string }) => void;
  onFailed?: () => void;
}) {
  const { base } = parsePerpSymbol(order.ref.symbol);
  const amend = useAmendPerpOrder();
  const instQ = usePerpInstrument(exchange, order.ref.symbol);
  const tickSize = Number(instQ.data?.tickSize) || 0;
  const lotSize = Number(instQ.data?.lotSize) || 0;
  const priceDp = decimalsOf(instQ.data?.tickSize);
  const qtyDp = decimalsOf(instQ.data?.lotSize);

  const [price, setPrice] = useState(initialPrice ?? order.price ?? '');
  const [qty, setQty] = useState(order.quantity);

  const priceNum = Number(price);
  const qtyNum = Number(qty);
  const priceValid = priceNum > 0;
  const qtyValid = qtyNum > 0;

  const snappedPrice =
    priceValid && tickSize > 0
      ? snapToStep(priceNum, tickSize, priceDp)
      : priceNum;
  const snappedQty =
    qtyValid && lotSize > 0 ? snapToStep(qtyNum, lotSize, qtyDp) : qtyNum;
  const priceOffGrid =
    priceValid &&
    tickSize > 0 &&
    Math.abs(priceNum - snappedPrice) > tickSize / 1e6;
  const qtyOffGrid =
    qtyValid && lotSize > 0 && Math.abs(qtyNum - snappedQty) > lotSize / 1e6;

  const oldPrice = Number(order.price ?? 0);
  const changedPrice = priceValid && snappedPrice !== oldPrice;
  const changedQty = qtyValid && snappedQty !== Number(order.quantity);
  const invalid = !changedPrice && !changedQty;
  const dirty = price !== (order.price ?? '') || qty !== order.quantity;

  const priceSnapsBack = priceOffGrid && snappedPrice === oldPrice;
  const qtySnapsBack = qtyOffGrid && snappedQty === Number(order.quantity);
  const nextTick =
    priceSnapsBack && tickSize > 0
      ? Number(
          (oldPrice + (priceNum > oldPrice ? tickSize : -tickSize)).toFixed(
            priceDp,
          ),
        )
      : 0;
  const noOpAfterSnap =
    invalid &&
    dirty &&
    priceValid &&
    qtyValid &&
    !priceSnapsBack &&
    !qtySnapsBack;

  const submit = () => {
    if (invalid) return;
    const sent = {
      ...(changedPrice ? { newPrice: decStr(snappedPrice, priceDp || 8) } : {}),
      ...(changedQty ? { newQuantity: decStr(snappedQty, qtyDp || 8) } : {}),
    };
    onSubmitted?.(sent);
    amend.mutate(
      {
        exchange,
        accountId: order.accountId,
        symbol: order.ref.symbol,
        orderId: order.orderId,
        ...sent,
      },
      { onSuccess: onClose, onError: () => onFailed?.() },
    );
  };

  return (
    <ModalSheet
      onClose={onClose}
      closable={!amend.isPending}
      className='md:w-96'
    >
      <div className='flex flex-col gap-3 p-4 pb-[max(1rem,env(safe-area-inset-bottom))] md:pb-4'>
        <div className='font-semibold text-sm'>
          {tNodes('perp-amend-v0', { v0: displaySymbol(order.ref.symbol) })}
        </div>
        <div className='text-[11px] text-muted-foreground'>
          {t('perp-amending-alternative-cancel-replace-once-exchange')}
        </div>
        <div>
          <label
            className={cn(
              'flex items-center justify-between rounded-md border bg-background px-3 py-2 text-xs',
              priceOffGrid
                ? 'border-warning'
                : 'border-input focus-within:border-primary',
            )}
          >
            <span className='text-muted-foreground'>
              {t('order-order-price')}
            </span>
            <input
              inputMode='decimal'
              value={price}
              onChange={(e) => setPrice(e.target.value)}
              onBlur={() => {
                if (priceOffGrid && !priceSnapsBack) {
                  setPrice(decStr(snappedPrice, priceDp || 8));
                }
              }}
              className='w-32 bg-transparent text-right font-mono outline-none'
            />
          </label>
          {priceSnapsBack ? (
            <div className='mt-1 text-[11px] text-warning'>
              {tNodes('perp-contracts-tick-size-v0-so-price', {
                v0: instQ.data?.tickSize,
                v1: decStr(oldPrice, priceDp || 8),
                v2: nextTick > 0 && (
                  <button
                    type='button'
                    onClick={() => setPrice(decStr(nextTick, priceDp || 8))}
                    className='ml-1 underline underline-offset-2 hover:text-primary'
                  >
                    {tNodes('perp-use-v0-instead', {
                      v0: decStr(nextTick, priceDp || 8),
                    })}
                  </button>
                ),
              })}
            </div>
          ) : priceOffGrid ? (
            <div className='mt-1 text-[11px] text-warning'>
              {tNodes('perp-contracts-tick-size-v0-so-price-adjusted', {
                v0: instQ.data?.tickSize,
                v1: decStr(snappedPrice, priceDp || 8),
              })}
            </div>
          ) : (
            tickSize > 0 && (
              <div className='mt-1 text-[11px] text-faint'>
                {tNodes('perp-tick-size-v0-v1', {
                  v0: instQ.data?.tickSize,
                  v1:
                    lotSize > 0
                      ? t('perp-size-step-lotsize-base', {
                          lotSize: instQ.data?.lotSize,
                          base,
                        })
                      : '',
                })}
              </div>
            )
          )}
        </div>
        <div>
          <label
            className={cn(
              'flex items-center justify-between rounded-md border bg-background px-3 py-2 text-xs',
              qtyOffGrid
                ? 'border-warning'
                : 'border-input focus-within:border-primary',
            )}
          >
            <span className='text-muted-foreground'>{t('order-quantity')}</span>
            <span className='flex items-center gap-1 font-mono'>
              <input
                inputMode='decimal'
                value={qty}
                onChange={(e) => setQty(e.target.value)}
                onBlur={() => {
                  if (qtyOffGrid && !qtySnapsBack) {
                    setQty(decStr(snappedQty, qtyDp || 8));
                  }
                }}
                className='w-28 bg-transparent text-right outline-none'
              />
              <span className='text-faint'>{base}</span>
            </span>
          </label>
          {qtySnapsBack ? (
            <div className='mt-1 text-[11px] text-warning'>
              {tNodes('perp-contracts-size-step-v0-so-size', {
                v0: instQ.data?.lotSize,
                v1: order.quantity,
                base,
              })}
            </div>
          ) : (
            qtyOffGrid && (
              <div className='mt-1 text-[11px] text-warning'>
                {tNodes('perp-contracts-size-step-v0-so-size-adjusted', {
                  v0: instQ.data?.lotSize,
                  v1: decStr(snappedQty, qtyDp || 8),
                })}
              </div>
            )
          )}
        </div>
        {noOpAfterSnap && (
          <div className='text-[11px] text-warning'>
            {tNodes('perp-once-snapped-contracts-steps-both-price', {
              v0: decStr(snappedPrice, priceDp || 8),
              v1: decStr(snappedQty, qtyDp || 8),
              base,
              v3:
                tickSize > 0
                  ? t('perp-price-ticksize', {
                      tickSize: instQ.data?.tickSize,
                    })
                  : '',
            })}
          </div>
        )}
        <button
          type='button'
          onClick={submit}
          disabled={invalid || amend.isPending}
          className='disabled:disabled-skin rounded-md bg-primary py-2.5 font-bold text-[13px] text-primary-foreground transition-[filter] hover:brightness-110'
        >
          {amend.isPending
            ? t('auth-submitting')
            : noOpAfterSnap || priceSnapsBack || qtySnapsBack
              ? t('perp-same-current-order')
              : invalid
                ? t('perp-nothing-changed')
                : t('tpsl-amend')}
        </button>
      </div>
    </ModalSheet>
  );
}

const POSITION_CONTENT_COLS =
  'md:grid-cols-[1.7fr_1.15fr_1.4fr_1.4fr_1.2fr_1.35fr_1.15fr]';

const POSITION_ACTION_TRACK = currentLang() === 'zh' ? 232 : 300;
const POSITION_OUTER_COLS =
  currentLang() === 'zh'
    ? 'md:grid-cols-[1fr_232px]'
    : 'md:grid-cols-[1fr_300px]';

const POSITION_ACTION_W = POSITION_ACTION_TRACK + 12;

const POSITION_MIN_W = 'md:min-w-[1480px]';

const ENTRY_PRICE_HINT = t('perp-entry-price-average-price-position-which');
const MARK_PRICE_HINT = t('perp-mark-price-derived-from-live-index');
const LIQ_PRICE_HINT = t('perp-estimated-price-which-maintenance-margin-ratio');
const MARGIN_HINT = t('perp-margin-entry-price-position-size-leverage');

function OrderTpslNote({
  legs,
  tick,
  showValues = true,
  chipClassName = 'ml-1.5 rounded-sm px-1 py-px text-[10px]',
}: {
  legs: ActivityOrder['perpTpsl'];
  tick: string | undefined;
  showValues?: boolean;
  chipClassName?: string;
}) {
  if (!legs?.length) return null;
  const missing = legs.filter((l) => l.registered === false);
  const platform = legs.some((l) => l.carrier === 'platform');
  return (
    <>
      {showValues ? (
        <TpslNote legs={legs} tick={tick} className='ml-1.5' />
      ) : null}
      {platform ? (
        <Hint
          className={cn(
            chipClassName,
            'bg-secondary font-normal text-muted-foreground',
          )}
          text={t('perp-staged-trailing-tp-sl-monitored-fired')}
        >
          {t('perp-hoko-monitored')}
        </Hint>
      ) : null}
      {missing.length ? (
        <Hint
          className={cn(
            chipClassName,
            'bg-destructive/15 font-normal text-destructive',
          )}
          text={
            platform
              ? t('perp-v0-requested-when-order-placed-but', {
                  v0: missing
                    .map((l) =>
                      l.leg === 'takeProfit'
                        ? t('perp-take-profit')
                        : t('perp-stop-loss'),
                    )
                    .join(joinSep()),
                })
              : t('perp-v0-requested-when-order-placed-but-reading', {
                  v0: missing
                    .map((l) =>
                      l.leg === 'takeProfit'
                        ? t('perp-take-profit')
                        : t('perp-stop-loss'),
                    )
                    .join(joinSep()),
                })
          }
        >
          {missing.length === legs.length
            ? t('perp-protection-not-placed')
            : t('perp-some-protection-not-placed')}
        </Hint>
      ) : null}
    </>
  );
}

function SideTag({
  side,
  leverage,
  marginMode,
}: {
  side: 'long' | 'short';
  leverage?: number;
  marginMode?: 'cross' | 'isolated';
}) {
  return (
    <span
      className={cn('text-[10px]', side === 'long' ? 'text-up' : 'text-down')}
    >
      {side === 'long' ? t('positions-long') : t('positions-short')}
      {leverage ? ` ${leverage}x` : ''}
      {marginMode === undefined
        ? ''
        : marginMode === 'isolated'
          ? t('perp-isolated')
          : t('perp-cross')}
    </span>
  );
}

function MarginModeBadge({
  marginMode,
  className,
}: {
  marginMode?: 'cross' | 'isolated';
  className?: string;
}) {
  if (marginMode === undefined) return null;
  return (
    <span
      className={cn(
        'rounded-sm bg-secondary px-1 py-px font-normal text-[10px] text-muted-foreground',
        className,
      )}
    >
      {marginMode === 'isolated'
        ? t('positions-isolated')
        : t('positions-cross')}
    </span>
  );
}

function LeverageText({ leverage, buy }: { leverage?: number; buy?: boolean }) {
  if (!leverage) return null;
  return (
    <span
      className={cn(
        'ml-1.5 font-normal text-[10px]',
        buy === undefined
          ? 'text-muted-foreground'
          : buy
            ? 'text-up'
            : 'text-down',
      )}
    >
      {leverage}x
    </span>
  );
}

function matchOrderPosition(
  order: ActivityOrder,
  exchange: ExchangeId,
  positions: Row<PerpPanelPosition>[],
): PerpPanelPosition | undefined {
  const wantLong = order.reduceOnly
    ? order.side === 'sell'
    : order.side === 'buy';
  const sameSymbol = positions.filter(
    (r) => r.exchange === exchange && r.item.ref.symbol === order.ref.symbol,
  );
  return (
    sameSymbol.find((r) => r.item.side === (wantLong ? 'long' : 'short'))
      ?.item ?? sameSymbol[0]?.item
  );
}

function DirectionChip({ dir }: { dir: TradeDirection | undefined }) {
  const cell = directionCell(dir);
  return <CardChip tone={cell.tone}>{cell.label}</CardChip>;
}

function MarginModeChip({ marginMode }: { marginMode?: 'cross' | 'isolated' }) {
  if (marginMode === undefined) return null;
  return (
    <CardChip>
      {marginMode === 'isolated'
        ? t('positions-isolated')
        : t('positions-cross')}
    </CardChip>
  );
}

function LeverageChip({ leverage }: { leverage?: number }) {
  if (!leverage) return null;
  return <CardChip>{leverage}x</CardChip>;
}

function legFieldLabel(
  leg: 'takeProfit' | 'stopLoss' | undefined,
  field: 'trigger' | 'price',
  index: number,
): string {
  if (leg === 'takeProfit')
    return field === 'trigger'
      ? t('tpsl-take-profit-trigger')
      : t('perp-tp-order-price');
  if (leg === 'stopLoss')
    return field === 'trigger'
      ? t('tpsl-stop-loss-trigger')
      : t('perp-sl-order-price');
  return `#${index + 1} ${field === 'trigger' ? t('positions-trigger-price') : t('tpsl-order-price')}`;
}

function TriggeredTpslNote({
  orders,
  tick,
  compact,
}: {
  orders: NonNullable<PerpPanelPosition['triggeredTpsl']>;
  tick: string | undefined;
  compact?: boolean;
}) {
  return (
    <>
      {orders.map((o) => {
        const leg =
          o.leg === 'takeProfit'
            ? t('tpsl-tp-triggered')
            : t('tpsl-sl-triggered');
        const px = o.price ? fmtPrice(o.price, tick) : undefined;
        const partial =
          Number(o.filledQuantity) > 0
            ? t('tpsl-filled-qty-filled', {
                filled: o.filledQuantity,
                qty: o.quantity,
              })
            : undefined;
        const tip = px
          ? t('tpsl-exchange-has-triggered-protection-closing-order', {
              price: px,
            })
          : t('tpsl-exchange-has-triggered-protection-closing-order-still');
        const text = compact
          ? joinDot([leg, t('tpsl-awaiting-fill')])
          : joinDot([
              leg,
              px
                ? t('tpsl-awaiting-fill-price', { price: px })
                : t('tpsl-awaiting-fill-long'),
              ...(partial ? [partial] : []),
            ]);
        return (
          <Hint key={o.orderId} className='text-warning' text={tip}>
            {text}
          </Hint>
        );
      })}
    </>
  );
}

function joinDot(parts: string[]): string {
  return parts.join(' · ');
}

function TpslSummary({
  position: p,
  tick,
  onOpen,
}: {
  position: PerpPanelPosition;
  tick: string | undefined;
  onOpen: (pane: 'default' | 'list') => void;
}) {
  const note = (
    <TpslNote
      legs={p.tpsl}
      platformLegs={p.platformTpsl}
      backstops={p.platformBackstops}
      planLegs={p.planTpsl}
      awaitingCount={p.platformTpslAwaiting?.length ?? 0}
      tick={tick}
      nested
    />
  );
  const count =
    (p.tpsl?.length ?? 0) +
    (p.platformTpsl?.length ?? 0) +
    (p.planTpsl?.length ?? 0);

  const triggered = p.triggeredTpsl?.length ? (
    <span className='flex flex-col gap-0.5 text-[10px]'>
      <TriggeredTpslNote orders={p.triggeredTpsl} tick={tick} />
    </span>
  ) : null;
  if (count === 0 && p.tpsl === undefined) return triggered;

  const row = (
    <button
      type='button'
      onClick={() =>
        onOpen(
          count === 0 && !p.platformTpslAwaiting?.length ? 'default' : 'list',
        )
      }
      className='-mx-1 flex min-h-9 w-full items-center gap-2 rounded-md px-1 text-left hover:bg-secondary/40'
    >
      <span className='min-w-0 flex-1 truncate text-left text-[10px]'>
        {note}
      </span>
      <span className='shrink-0 text-[10px] text-faint'>
        {count === 0 ? t('tpsl-set') : t('tpsl-count-leg', { count })}
      </span>
    </button>
  );
  return triggered ? (
    <div className='flex flex-col gap-1'>
      {triggered}
      {row}
    </div>
  ) : (
    row
  );
}

function PositionSizeCell({
  position: p,
  base,
}: {
  position: PerpPanelPosition;
  base: string;
}) {
  const usd = Number(p.notionalUsd);
  const row = (label: string, value: string, tone?: string) => (
    <>
      <span className='text-faint'>{label}</span>
      <span className={cn('text-right font-mono text-foreground', tone)}>
        {value}
      </span>
    </>
  );
  return (
    <span className='flex items-center'>
      <Hint
        className='underline decoration-faint decoration-dotted underline-offset-4'
        text={
          <span className='grid grid-cols-[auto_auto] gap-x-6 gap-y-1 font-sans text-[11px]'>
            {row(
              t('option-side'),
              p.side === 'long' ? t('positions-long') : t('positions-short'),
              p.side === 'long' ? 'text-up' : 'text-down',
            )}
            {row(t('perp-coins-held'), `${fmtCellSize(p.quantity)} ${base}`)}
            {row(t('perp-position-value'), usd > 0 ? fmtUsd(usd) : '—')}
          </span>
        }
      >
        {fmtCellSize(p.quantity)}
        <span className='ml-1 text-faint'>{base}</span>
      </Hint>
    </span>
  );
}
function perpRealizedBreakdown(p: PerpPanelPosition) {
  return realizedPnlBreakdown({
    total: p.realizedPnlUsd ?? p.realizedPnl,
    parts: p.realizedPnlParts,
    epsilon: 0.00005,
  });
}

function PnlRatioHintBody({
  position: p,
  ccy,
  ratio,
}: {
  position: PerpPanelPosition;
  ccy: string;
  ratio: number | undefined;
}) {
  const fee = Number(p.realizedPnlParts?.fee);
  const margin = Number(p.marginUsed);
  const net =
    ratio !== undefined && Number.isFinite(fee) && fee !== 0 && margin > 0
      ? ratio + fee / margin
      : undefined;
  return (
    <span className='flex flex-col gap-2 font-sans text-[11px]'>
      <span>{t('perp-roe-unrealized-pnl-initial-margin')}</span>
      {net !== undefined && (
        <>
          <span className='grid grid-cols-[auto_auto] gap-x-6 gap-y-1 border-input border-t pt-2'>
            <span className='text-faint'>{t('perp-after-fees')}</span>
            <span
              className={cn(
                'text-right font-mono',
                net >= 0 ? 'text-up' : 'text-down',
              )}
            >
              {fmtPct(net * 100)}
            </span>
            <span className='text-faint'>{t('positions-net-fees')}</span>
            <span className='text-right font-mono text-down'>
              {fmtCcyAmount(fee, ccy, { min: 4, max: 8 })}
            </span>
          </span>
          <span className='text-faint'>
            {t('perp-these-fees-actually-charged-opening-any')}
          </span>
        </>
      )}
    </span>
  );
}

function RealizedPnlCell({
  position: p,
  ccy,
  tone,
}: {
  position: PerpPanelPosition;
  ccy: string;
  tone: string;
}) {
  const total = p.realizedPnlUsd ?? p.realizedPnl;
  if (total === undefined) return <span>—</span>;
  const value = fmtSignedCcyAmount(total, ccy);
  const breakdown = perpRealizedBreakdown(p);
  if (!breakdown) return <span className={tone}>{value}</span>;
  return (
    <span className={cn('flex items-center', tone)}>
      <Hint
        className='underline decoration-faint decoration-dotted underline-offset-4'
        text={
          <RealizedPnlHintBody
            breakdown={breakdown}
            format={(v) => fmtCcyAmount(v, ccy, { min: 4, max: 8 })}
          />
        }
      >
        {value}
      </Hint>
    </span>
  );
}

function usePositionPnlView(p: PerpPanelPosition, exchange: ExchangeId) {
  return livePositionPnl(
    p,
    usePositionTicker(exchange, p.ref.symbol, p.simulated),
  );
}

function PositionRow({
  position: p,
  exchange,
  simulated,
  tick,
  onClose,
  onReverse,
  reversing,
  stale,
  onGoConditional,
}: {
  position: PerpPanelPosition;
  exchange: ExchangeId;
  simulated: boolean | undefined;
  tick: string | undefined;
  onClose: () => void;
  onReverse: (handlers: { onSuccess: () => void }) => void;
  reversing: boolean;
  stale: boolean;
  onGoConditional: () => void;
}) {
  const { base, quote } = parsePerpSymbol(p.ref.symbol);
  const { close, closeAll: closeAllWith } = usePositionMarketClose(p, exchange);
  const view = usePositionPnlView(p, exchange);
  const pnl = view.unrealizedPnl;
  const pnlTone = pnl >= 0 ? 'text-up' : 'text-down';
  const realized = p.realizedPnlUsd ?? p.realizedPnl;
  const realizedNum = Number(realized);
  const realizedTone =
    realized === undefined || !Number.isFinite(realizedNum) || realizedNum === 0
      ? 'text-muted-foreground'
      : realizedNum > 0
        ? 'text-up'
        : 'text-down';
  const ratio = view.ratio;
  const realizedRows = perpRealizedBreakdown(p);
  const ratioHint = <PnlRatioHintBody position={p} ccy={quote} ratio={ratio} />;
  const name = displaySymbol(p.ref.symbol);
  const noteTarget = p.noteAnchorLotId
    ? { kind: 'position' as const, anchorLotId: p.noteAnchorLotId }
    : undefined;
  const noteSubtitle = `${name} ${t('order-perp')}`;
  const noteFacts = [
    {
      label: t('trade-note-fact-entry-price'),
      value: withUnit(fmtPrice(p.entryPrice, tick), quote),
    },
    {
      label: t('trade-note-fact-position-qty'),
      value: withUnit(fmtSize(p.quantity), base),
    },
    {
      label: t('trade-note-fact-margin'),
      value: fmtCcyAmount(p.marginUsed, quote, 4),
    },
  ];
  const note = useTradeNoteAddAction(
    noteTarget,
    p.notes,
    noteSubtitle,
    noteFacts,
  );
  const [confirming, setConfirming] = useState<'closeAll' | 'reverse'>(
    'closeAll',
  );
  const [confirmOpen, setConfirmOpen] = useState(false);
  const confirmCloseAll = useNeedsConfirm('close-all');
  const askCloseAll = () => {
    if (!confirmCloseAll) {
      closeAll();
      return;
    }
    setConfirming('closeAll');
    setConfirmOpen(true);
  };
  const [tpslOpen, setTpslOpen] = useState<false | 'default' | 'list'>(false);
  const [marginOpen, setMarginOpen] = useState(false);
  const [realizedOpen, setRealizedOpen] = useState(false);
  const tpslCount =
    (p.tpsl?.length ?? 0) +
    (p.platformTpsl?.length ?? 0) +
    (p.planTpsl?.length ?? 0);
  const closeAll = () =>
    closeAllWith({ onSuccess: () => setConfirmOpen(false) });

  const staleTitle = stale
    ? t('perp-no-data-from-exchange-so-actions')
    : undefined;
  const marginAction =
    p.marginMode === 'isolated' ? (
      <DisabledHint text={staleTitle}>
        <ActionHint text={t('perp-adjust-margin')}>
          <button
            type='button'
            disabled={stale}
            aria-label={t('perp-adjust-margin')}
            onClick={() => setMarginOpen(true)}
            className='tap-area inline-flex size-4 shrink-0 items-center justify-center rounded-sm border border-input text-muted-foreground hover:border-primary hover:text-primary disabled:cursor-not-allowed disabled:opacity-40'
          >
            <Plus size={10} strokeWidth={2.5} />
          </button>
        </ActionHint>
      </DisabledHint>
    ) : null;
  const tpslBtn = (
    <DisabledHint text={staleTitle}>
      <button
        type='button'
        disabled={stale}
        onClick={() => setTpslOpen('default')}
        className='text-muted-foreground hover:text-foreground disabled:opacity-40'
      >
        {tpslCount
          ? t('tpsl-tp-sl-count', { count: tpslCount })
          : t('tpsl-tp-sl')}
      </button>
    </DisabledHint>
  );
  const restActions = (
    <>
      <DisabledHint text={staleTitle}>
        <button
          type='button'
          disabled={stale}
          onClick={onClose}
          className='text-primary hover:brightness-110 disabled:opacity-40'
        >
          {t('perp-close-reduce')}
        </button>
      </DisabledHint>
      <DisabledHint text={staleTitle}>
        <button
          type='button'
          disabled={close.isPending || stale}
          onClick={askCloseAll}
          className='text-destructive hover:brightness-110 disabled:opacity-40'
        >
          {t('perp-close-all-market')}
        </button>
      </DisabledHint>
      <DisabledHint text={staleTitle}>
        <button
          type='button'
          disabled={reversing || stale}
          onClick={() => {
            setConfirming('reverse');
            setConfirmOpen(true);
          }}
          className='text-muted-foreground hover:text-foreground disabled:opacity-40'
        >
          {reversing ? t('perp-reversing') : t('perp-reverse')}
        </button>
      </DisabledHint>
    </>
  );
  const actions = (
    <>
      {p.triggeredTpsl?.length ? (
        <TriggeredTpslNote orders={p.triggeredTpsl} tick={tick} compact />
      ) : null}
      {tpslBtn}
      {restActions}
    </>
  );
  const cardActions: CardAction[] = [
    ...(note.addAction ? [note.addAction] : []),
    ...(p.tpsl === undefined
      ? [
          {
            key: 'tpsl',
            label: tpslCount
              ? t('tpsl-tp-sl-count', { count: tpslCount })
              : t('tpsl-tp-sl'),
            onSelect: () => setTpslOpen('default'),
          },
        ]
      : []),
    {
      key: 'reverse',
      label: reversing ? t('perp-reversing') : t('perp-reverse'),
      disabled: reversing,
      onSelect: () => {
        setConfirming('reverse');
        setConfirmOpen(true);
      },
    },
    { key: 'close', label: t('perp-close-reduce'), onSelect: onClose },
    {
      key: 'closeAll',
      label: t('perp-close-all-market'),
      disabled: close.isPending,
      onSelect: askCloseAll,
    },
  ];

  return (
    <div className='border-border/60 border-b last:border-0'>
      <div className='flex flex-col gap-2.5 p-3 md:hidden'>
        <div className='flex min-w-0 flex-col gap-0.5'>
          <span className='truncate font-mono font-semibold text-[13px]'>
            <SymbolName name={name} pick={{ exchange, symbol: p.ref.symbol }} />
            <TradeNoteEntry
              opensEditor
              notes={p.notes}
              target={noteTarget}
              subtitle={noteSubtitle}
              facts={noteFacts}
              className='ml-2'
            />
          </span>
          <span className='flex items-center gap-1.5'>
            <ExchangeTag
              exchange={exchange}
              simulated={simulated}
              className=''
            />
            <SideTag
              side={p.side}
              leverage={p.leverage}
              marginMode={p.marginMode}
            />
          </span>
        </div>

        <div className='grid grid-cols-3 gap-x-3 gap-y-2.5'>
          <Cell
            label={t('positions-unrealized-pnl')}
            tone={pnlTone}
            value={fmtSignedCcyAmount(pnl, quote)}
          />
          <Cell
            label={<LabelHint text={ratioHint}>{t('option-roe')}</LabelHint>}
            tone={pnlTone}
            value={ratio !== undefined ? fmtPct(ratio * 100) : '—'}
          />
          <Cell
            label={
              realizedRows ? (
                <button
                  type='button'
                  onClick={() => setRealizedOpen(true)}
                  className='tap-area cursor-help underline decoration-faint decoration-dotted underline-offset-4 [text-align:inherit]'
                >
                  {t('positions-realized-pnl')}
                </button>
              ) : (
                t('positions-realized-pnl')
              )
            }
            align='end'
            value={
              realized === undefined ? '—' : fmtSignedCcyAmount(realized, quote)
            }
            tone={realizedTone}
          />
          <Cell
            label={t('perp-position-size-base', { base })}
            value={fmtSize(p.quantity)}
          />
          <Cell
            label={
              <LabelHint text={MARK_PRICE_HINT}>
                {t('positions-mark-price')}
              </LabelHint>
            }
            value={fmtPrice(view.markPrice, tick)}
          />
          <Cell
            label={
              <LabelHint text={ENTRY_PRICE_HINT}>
                {t('perp-avg-entry-price')}
              </LabelHint>
            }
            align='end'
            value={fmtPrice(p.entryPrice, tick)}
          />
          <Cell
            label={
              <LabelHint text={MARGIN_HINT}>
                {t('perp-margin-ccy', { ccy: quote })}
              </LabelHint>
            }
            value={fmtCcyAmount(p.marginUsed, '', 4).trimEnd()}
            action={marginAction}
          />
          <Cell
            label={
              <LabelHint text={LIQ_PRICE_HINT}>
                {t('perp-estimated-liquidation-price')}
              </LabelHint>
            }
            value={
              p.liquidationPrice ? fmtPrice(p.liquidationPrice, tick) : '—'
            }
            tone='text-warning'
          />
          <Cell
            label={t('perp-opened')}
            align='end'
            value={p.openedTs ? fmtOrderTime(p.openedTs) : '—'}
          />
        </div>
        <TpslSummary
          position={p}
          tick={tick}
          onOpen={(pane) => setTpslOpen(pane)}
        />
        <CardActions>
          <CardActionItems actions={cardActions} hint={staleTitle} />
        </CardActions>
      </div>

      <div
        className={cn(
          'group hidden items-stretch gap-2 px-3 py-2.5 font-mono text-xs md:grid',
          POSITION_OUTER_COLS,
        )}
      >
        <div
          className={cn(
            'grid items-center gap-2 group-hover:bg-secondary/40',
            POSITION_CONTENT_COLS,
          )}
        >
          <span className='flex min-w-0 flex-col gap-0.5'>
            <span className='flex min-w-0 items-center font-semibold'>
              <span className='truncate'>
                <SymbolName
                  name={name}
                  pick={{ exchange, symbol: p.ref.symbol }}
                />
              </span>
              <TradeNoteEntry
                opensEditor
                notes={p.notes}
                target={noteTarget}
                subtitle={noteSubtitle}
                facts={noteFacts}
                addable
                className='ml-1.5'
              />
              <LeverageText leverage={p.leverage} buy={p.side === 'long'} />
            </span>
            <span className='flex min-w-0 items-center gap-1.5'>
              <ExchangeTag
                exchange={exchange}
                simulated={simulated}
                className=''
              />
              <MarginModeBadge marginMode={p.marginMode} />
            </span>
          </span>
          <PositionSizeCell position={p} base={base} />
          <span>
            {fmtCellPrice(p.entryPrice, tick)}
            <br />
            <span className='text-muted-foreground'>
              {fmtCellPrice(view.markPrice, tick)}
            </span>
          </span>
          <span className='text-warning'>
            {p.liquidationPrice ? fmtCellPrice(p.liquidationPrice, tick) : '—'}
          </span>
          <span className='flex items-center gap-1'>
            {fmtCcyAmount(p.marginUsed, quote, 4)}
            {marginAction}
          </span>
          <span className={pnlTone}>
            {fmtSignedCcyAmount(pnl, quote)}
            {ratio !== undefined ? (
              <Hint
                className='ml-1 text-[10px] underline decoration-faint decoration-dotted underline-offset-4 opacity-80'
                text={ratioHint}
              >
                {fmtPct(ratio * 100)}
              </Hint>
            ) : null}
          </span>
          <RealizedPnlCell position={p} ccy={quote} tone={realizedTone} />
        </div>
        <span className='sticky right-0 z-20 -mr-3 flex flex-wrap items-center justify-end gap-x-2.5 gap-y-1 bg-card py-2.5 pr-3 pl-2 font-sans text-[11px] group-hover:bg-row-hover'>
          {actions}
        </span>
      </div>

      {note.dialog}

      {realizedOpen && realizedRows && (
        <RealizedPnlSheet
          breakdown={realizedRows}
          format={(v) => fmtCcyAmount(v, quote, { min: 4, max: 8 })}
          onClose={() => setRealizedOpen(false)}
        />
      )}

      {marginOpen && (
        <PerpMarginDialog
          position={p}
          exchange={exchange}
          tick={tick}
          onClose={() => setMarginOpen(false)}
        />
      )}

      {tpslOpen && (
        <PerpPositionTpslDialog
          position={p}
          exchange={exchange}
          tick={tick}
          onGoConditional={onGoConditional}
          onClose={() => setTpslOpen(false)}
        />
      )}

      {confirmOpen && (
        <PositionMarketConfirm
          position={p}
          exchange={exchange}
          simulated={simulated}
          tick={tick}
          mode={confirming}
          pending={close.isPending || reversing}
          onConfirm={() => {
            if (confirming === 'reverse') {
              onReverse({ onSuccess: () => setConfirmOpen(false) });
            } else {
              closeAll();
            }
          }}
          onBreakEven={(price) =>
            closeAllWith({ onSuccess: () => setConfirmOpen(false) }, price)
          }
          onClose={() => setConfirmOpen(false)}
        />
      )}
    </div>
  );
}

export function usePositionMarketClose(
  p: PerpPanelPosition,
  exchange: ExchangeId,
) {
  const close = useClosePerpPosition();
  const idem = usePerpIdempotencyKey([
    exchange,
    p.ref.symbol,
    p.side,
    p.marginMode ?? '',
    p.quantity,
  ]);
  const idemBreakEven = usePerpIdempotencyKey([
    exchange,
    p.ref.symbol,
    p.side,
    p.marginMode ?? '',
    p.quantity,
    'break-even',
  ]);
  const closeAll = (
    handlers: { onSuccess?: () => void; onError?: () => void } = {},
    limitPrice?: string,
  ): void => {
    const key = limitPrice === undefined ? idem : idemBreakEven;
    void close
      .mutateAsync({
        idempotencyKey: key.key,
        exchange,
        accountId: p.accountId,
        symbol: p.ref.symbol,
        positionSide: p.side,
        ...(p.marginMode ? { marginMode: p.marginMode } : {}),
        ...(limitPrice === undefined
          ? { execution: 'market' as const }
          : { execution: 'limit' as const, price: limitPrice }),
      })
      .then(
        () => {
          key.reset();
          handlers.onSuccess?.();
        },
        (e: unknown) => {
          if (isDeterministicPerpReject(e)) key.reset();
          handlers.onError?.();
        },
      );
  };
  return { close, closeAll };
}

export function reverseRequestOf(p: PerpPanelPosition, exchange: ExchangeId) {
  return {
    exchange,
    accountId: p.accountId,
    symbol: p.ref.symbol,
    positionSide: p.side,
    ...(p.marginMode ? { marginMode: p.marginMode } : {}),
  };
}

export function PositionMarketConfirm({
  position: p,
  exchange,
  simulated,
  tick,
  mode,
  pending,
  onConfirm,
  onBreakEven,
  onClose,
}: {
  position: PerpPanelPosition;
  exchange: ExchangeId;
  simulated: boolean | undefined;
  tick: string | undefined;
  mode: 'closeAll' | 'reverse';
  pending: boolean;
  onConfirm: () => void;
  onBreakEven?: (price: string) => void;
  onClose: () => void;
}) {
  const { base, quote } = parsePerpSymbol(p.ref.symbol);
  const view = usePositionPnlView(p, exchange);
  const reverse = mode === 'reverse';
  const priceDp = decimalsOf(tick);
  const breakEven =
    !reverse && onBreakEven
      ? breakEvenClosePrice(p, Number(tick) || 0, priceDp)
      : undefined;
  const breakEvenFillsNow =
    breakEven !== undefined &&
    limitCloseCrosses(p.side, breakEven, {
      price: Number(view.markPrice),
      fromBook: false,
    });
  const breakEvenHint =
    breakEven === undefined
      ? t('perp-close-break-even-unavailable')
      : breakEvenFillsNow
        ? t(
            p.side === 'long'
              ? 'perp-close-all-break-even-now-long'
              : 'perp-close-all-break-even-now-short',
            { v0: fmtPrice(breakEven, tick) },
          )
        : t('perp-close-all-break-even-rest', {
            v0: fmtPrice(breakEven, tick),
          });
  return (
    <ModalSheet
      onClose={() => {
        if (!pending) onClose();
      }}
      closable={!pending}
      className='md:w-100'
    >
      <div className='flex flex-col gap-3 p-4 pb-[max(1rem,env(safe-area-inset-bottom))] md:pb-4'>
        <div className='font-semibold text-sm'>
          {reverse
            ? t('perp-reverse-position')
            : t('perp-close-whole-position-market')}
        </div>
        <div className='text-[11px] text-muted-foreground'>
          {reverse
            ? t('perp-closes-current-position-against-book-then')
            : t('perp-closes-whole-position-against-book-right')}
        </div>
        <ConfirmDetail
          rows={positionDetailRows(p, exchange, simulated, base, quote, tick, {
            reverse,
            markPrice: view.markPrice,
            unrealizedPnl: view.unrealizedPnl,
          })}
        />
        <div className='flex gap-2.5'>
          <button
            type='button'
            onClick={onClose}
            disabled={pending}
            className='basis-24 rounded-lg border border-input py-2.5 text-muted-foreground text-sm disabled:opacity-60'
          >
            {t('perp-not-now')}
          </button>
          {!reverse && onBreakEven ? (
            <Tooltip tapToOpen={false}>
              <TooltipTrigger asChild>
                <span className='flex flex-1'>
                  <button
                    type='button'
                    disabled={pending || breakEven === undefined}
                    onClick={() => {
                      if (breakEven !== undefined)
                        onBreakEven(decStr(breakEven, priceDp || 8));
                    }}
                    className='flex-1 rounded-lg border border-destructive py-2.5 font-bold text-destructive text-sm hover:bg-destructive/10 disabled:opacity-60'
                  >
                    {t('perp-close-all-break-even')}
                  </button>
                </span>
              </TooltipTrigger>
              <TooltipContent className='max-w-64 leading-relaxed'>
                {breakEvenHint}
              </TooltipContent>
            </Tooltip>
          ) : null}
          <button
            type='button'
            disabled={pending}
            onClick={onConfirm}
            className='flex-1 rounded-lg bg-destructive py-2.5 font-bold text-destructive-foreground text-sm hover:brightness-110 disabled:opacity-60'
          >
            {reverse
              ? pending
                ? t('perp-reversing')
                : t('perp-reverse-confirm')
              : pending
                ? t('positions-closing')
                : t('perp-close-all-market')}
          </button>
        </div>
        {!reverse && onBreakEven ? (
          <div className='pointer-coarse:block hidden text-[11px] text-muted-foreground leading-snug'>
            {breakEvenHint}
          </div>
        ) : null}
      </div>
    </ModalSheet>
  );
}

function positionDetailRows(
  p: Position,
  exchange: ExchangeId,
  simulated: boolean | undefined,
  base: string,
  quote: string,
  tick: string | undefined,
  opts: {
    reverse: boolean;
    markPrice: string | undefined;
    unrealizedPnl: number;
  },
): [string, string][] {
  const dir = (side: 'long' | 'short') =>
    side === 'long' ? t('positions-long') : t('positions-short');
  const rows: [string, string][] = [
    [t('order-contract'), displaySymbol(p.ref.symbol)],
    [
      t('perp-exchange'),
      `${exchangeName(exchange)}${tradeEnvSuffix(simulated)}`,
    ],
    [
      t('perp-current-side'),
      `${dir(p.side)}${p.leverage ? ` ${p.leverage}x` : ''}${
        p.marginMode === 'isolated' ? t('perp-isolated') : t('perp-cross')
      }`,
    ],
    [t('perp-position-size'), `${fmtSize(p.quantity)} ${base}`],
    [t('positions-entry-price-short'), fmtPrice(p.entryPrice, tick)],
    [t('order-mark-price'), fmtPrice(opts.markPrice, tick)],
    [
      t('positions-unrealized-pnl'),
      fmtSignedCcyAmount(opts.unrealizedPnl, quote),
    ],
  ];
  if (opts.reverse) {
    rows.push([
      t('perp-after-reversing'),
      `${dir(p.side === 'long' ? 'short' : 'long')} ${fmtSize(p.quantity)} ${base}`,
    ]);
  }
  return rows;
}

const ORDER_COLS = 'md:grid-cols-[2fr_0.7fr_0.7fr_1fr_1fr_1fr_1.5fr_1.2fr]';

const PERP_ORDER_STATUS_TEXT: Record<string, string> = {
  filled: t('perp-filled-done'),
  canceled: t('order-canceled'),
  rejected: t('order-rejected'),
  expired: t('order-expired'),
  partiallyFilled: t('order-partially-filled'),
  open: t('perp-resting'),
  pending: t('perp-unconfirmed'),
};

function OrderRow({
  order,
  exchange,
  simulated,
  tick,
}: {
  order: ActivityOrder;
  exchange: ExchangeId;
  simulated: boolean | undefined;
  tick: string | undefined;
}) {
  const { base, quote } = parsePerpSymbol(order.ref.symbol);
  const buy = order.side === 'buy';
  const name = displaySymbol(order.ref.symbol);
  const noteEntry = (
    <TradeNoteEntry
      opensEditor
      notes={order.note ? [order.note] : undefined}
      target={{ kind: 'order', orderId: order.localOrderId }}
      subtitle={`${name} ${t('order-perp')}`}
      facts={[
        {
          label: t('trade-note-fact-order-price'),
          value: order.price
            ? withUnit(fmtCellPrice(order.price, tick), quote)
            : t('order-market'),
        },
        {
          label: t('trade-note-fact-order-qty'),
          value: withUnit(fmtCellSize(order.quantity), base),
        },
        {
          label: t('trade-note-fact-order-value'),
          value: withUnit(
            fmtOrderValue(order.price ?? order.avgFillPrice, order.quantity),
            quote,
          ),
        },
      ]}
      className='ml-1.5'
    />
  );
  const statusText = (
    <span className='text-muted-foreground'>
      {PERP_ORDER_STATUS_TEXT[order.status] ?? order.status}
    </span>
  );
  const avgFillLine =
    order.avgFillPrice &&
    Number(order.avgFillPrice) > 0 &&
    (order.price === undefined ||
      Number(order.avgFillPrice) !== Number(order.price))
      ? t('order-filled-price', { price: fmtPrice(order.avgFillPrice, tick) })
      : undefined;
  const historyTif = perpTifBadge(order.timeInForce);
  const sideTag = (
    <span className={cn('text-[10px]', buy ? 'text-up' : 'text-down')}>
      {buy ? t('order-buy') : t('order-sell')} ·{' '}
      {order.type === 'limit' ? t('order-limit') : t('order-market')}
      {historyTif ? ` · ${historyTif}` : ''}
      {order.reduceOnly ? t('perp-reduce-only') : ''}
    </span>
  );
  const provenance = (
    <>
      <OrderOriginTag origin={order.origin} />
      <ExecKindTag kind={order.kind} />
    </>
  );

  return (
    <div className='border-border/60 border-b last:border-0'>
      <div className='flex flex-col gap-2.5 p-3 md:hidden'>
        <div className='flex items-baseline justify-between'>
          <span className='flex items-baseline gap-1.5'>
            <span className='font-mono font-semibold text-[13px]'>
              <SymbolName name={name} />
              {noteEntry}
              <ExchangeTag exchange={exchange} simulated={simulated} />
              {provenance}
            </span>
            {sideTag}
          </span>
          <span className='flex flex-col items-end font-mono text-[13px]'>
            <span>
              {order.price ? fmtPrice(order.price, tick) : t('order-market')}
            </span>
            {avgFillLine ? (
              <span className='text-[10px] text-faint'>{avgFillLine}</span>
            ) : null}
          </span>
        </div>
        <div className='grid grid-cols-2 gap-2'>
          <Cell
            label={t('perp-size-base', { base })}
            value={fmtSize(order.quantity)}
          />
          <Cell
            label={t('perp-filled-done')}
            value={fmtSize(order.filledQuantity)}
          />
        </div>
        {order.perpTpsl?.length ? (
          <div>
            <OrderTpslNote legs={order.perpTpsl} tick={tick} />
          </div>
        ) : null}
        <div className={cn(CARD_ACTIONS, 'justify-between')}>
          {statusText}
          {order.filledTs ? (
            <span className='text-[11px] text-faint'>
              {fmtOrderTime(order.filledTs)}
            </span>
          ) : null}
        </div>
      </div>

      <div
        className={cn(
          'hidden items-center gap-2 px-3 py-2.5 font-mono text-xs hover:bg-secondary/40 md:grid',
          ORDER_COLS,
        )}
      >
        <span className='flex min-w-0 flex-col gap-0.5'>
          <span className='truncate font-semibold'>
            <SymbolName name={name} />
            {noteEntry}
            {order.reduceOnly ? (
              <span className='ml-1.5 font-normal text-[10px] text-faint'>
                {t('order-reduce-only')}
              </span>
            ) : null}
            {provenance}
            <OrderTpslNote legs={order.perpTpsl} tick={tick} />
          </span>
          <ExchangeTag
            exchange={exchange}
            simulated={simulated}
            className='self-start'
          />
        </span>
        <span className={cn('text-right', buy ? 'text-up' : 'text-down')}>
          {buy ? t('order-buy') : t('order-sell')}
        </span>
        <span className='text-right text-muted-foreground'>
          {order.type === 'limit' ? t('order-limit') : t('order-market')}
          {historyTif ? (
            <span className='block text-[10px] text-primary'>{historyTif}</span>
          ) : null}
        </span>
        <span className='text-right'>
          {order.price ? fmtPrice(order.price, tick) : t('order-market')}
          {avgFillLine ? (
            <span className='block text-[10px] text-faint'>{avgFillLine}</span>
          ) : null}
        </span>
        <span className='text-right'>
          {fmtSize(order.quantity)}
          <span className='ml-1 text-faint'>{base}</span>
        </span>
        <span className='text-right text-muted-foreground'>
          {fmtSize(order.filledQuantity)}
        </span>
        <span className='text-right text-[11px] text-muted-foreground'>
          {order.filledTs ? fmtOrderTime(order.filledTs) : '—'}
        </span>
        <span className='flex justify-end gap-2.5 font-sans text-[11px]'>
          {statusText}
        </span>
      </div>
    </div>
  );
}

const ACTIVE_ORDER_CONTENT_COLS =
  'grid-cols-[1.7fr_1.15fr_0.65fr_0.75fr_0.85fr_1.15fr_1.2fr_1.5fr_1.5fr_0.6fr_0.95fr]';

const ACTIVE_ORDER_ACTION_TRACK = currentLang() === 'zh' ? 120 : 162;
const ACTIVE_ORDER_OUTER_COLS =
  currentLang() === 'zh' ? 'grid-cols-[1fr_120px]' : 'grid-cols-[1fr_162px]';

const ACTIVE_ORDER_ACTION_W = ACTIVE_ORDER_ACTION_TRACK + 12;

function fmtOrderTime(ts: number): string {
  if (!ts) return '—';
  return fmtDateSecond(ts);
}

const CELL_MAX_DP = 4;

function truncCell(
  n: number,
  dp: number,
  fallbackDp: number,
): { value: number; dp: number } {
  const cut = truncTo(n, dp);
  if (cut !== 0 || n === 0) return { value: cut, dp };
  const wide = Math.max(dp, fallbackDp);
  return { value: truncTo(n, wide), dp: wide };
}

function FloorTag({
  leg,
  tick,
  className,
}: {
  leg: Parameters<typeof fixedLegFloorTip>[0];
  tick: string | undefined;
  className?: string;
}) {
  const tip = fixedLegFloorTip(leg, (v) => fmtPrice(v, tick));
  if (!tip) return null;
  return (
    <span
      className={cn(
        'ml-1 inline-flex items-center gap-0.5 text-muted-foreground',
        className,
      )}
    >
      {fixedLegFloorSuffix(leg)}
      <InfoTip text={tip} />
    </span>
  );
}

function fmtCellPrice(
  v: string | number | undefined,
  tick: string | undefined,
): string {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  const tickDp = priceDecimals(n, tick);
  const { value, dp } = truncCell(n, Math.min(CELL_MAX_DP, tickDp), tickDp);
  return value.toLocaleString('en-US', { maximumFractionDigits: dp });
}

function fmtCellSize(v: string | number | undefined): string {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  const { value, dp } = truncCell(n, CELL_MAX_DP, 8);
  return value.toLocaleString('en-US', { maximumFractionDigits: dp });
}

function fmtOrderValue(price: string | undefined, qty: string): string {
  const n = Number(price) * Number(qty);
  if (!Number.isFinite(n) || !(Number(price) > 0)) return '—';
  return fmtCellSize(n);
}

function withUnit(v: string, unit: string): string {
  return v === '—' ? v : `${v} ${unit}`;
}

function MarginField({
  price,
  quantity,
  leverage,
  reduceOnly,
  quote,
  align,
  span,
}: {
  price: string | undefined;
  quantity: string | undefined;
  leverage: number | undefined;
  reduceOnly: boolean | undefined;
  quote: string;
  align?: 'start' | 'end';
  span?: 2;
}) {
  const margin = orderMarginEstimate({ price, quantity, leverage, reduceOnly });
  const value =
    margin === undefined ? '—' : withUnit(fmtCellSize(margin), quote);
  const hint = reduceOnly
    ? t('perp-reduce-only-closing-order-does-not')
    : value === '—'
      ? t('perp-orders-leverage-price-unavailable-so-margin')
      : t('perp-estimated-order-value-leverage-fees-not');
  return (
    <CardField
      label={<Hint text={hint}>{t('perp-margin')}</Hint>}
      value={value}
      tone={value === '—' ? 'text-faint' : undefined}
      align={align}
      span={span}
    />
  );
}

function OrderIdCopy({ orderId }: { orderId: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  if (!orderId) return <span className='text-[10px] text-faint'>—</span>;

  const short =
    orderId.length > 9
      ? `${orderId.slice(0, 3)}...${orderId.slice(-3)}`
      : orderId;
  return (
    <span className='inline-flex items-center gap-1 text-[10px] text-faint'>
      <Hint
        text={orderId}
        className='underline decoration-dotted underline-offset-2'
      >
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

function tpslPairText(
  legs: ActivityOrder['perpTpsl'],
  field: 'triggerPrice' | 'orderPrice',
  tick: string | undefined,
): string {
  if (!legs?.length) return '—';
  const val = (leg: 'takeProfit' | 'stopLoss') => {
    const l = legs.find((x) => x.leg === leg);
    if (!l) return '—';
    const v = l[field];
    if (!v) return field === 'orderPrice' ? t('order-market') : '—';
    return fmtCellPrice(v, tick);
  };
  return t('perp-tp-tp-sl-sl', {
    tp: val('takeProfit'),
    sl: val('stopLoss'),
  });
}

function TpslPairCell({
  legs,
  field,
  tick,
  title,
}: {
  legs: ActivityOrder['perpTpsl'];
  field: 'triggerPrice' | 'orderPrice';
  tick: string | undefined;
  title?: string;
}) {
  const val = (leg: 'takeProfit' | 'stopLoss') => {
    const l = legs?.find((x) => x.leg === leg);
    if (!l) return '—';
    const v = l[field];
    if (!v) return field === 'orderPrice' ? t('order-market') : '—';
    return fmtCellPrice(v, tick);
  };
  return (
    <Hint className='min-w-0 truncate' text={title}>
      <span className='text-up'>{val('takeProfit')}</span>
      <span className='text-faint'>/</span>
      <span className='text-down'>{val('stopLoss')}</span>
    </Hint>
  );
}

function AmendIconButton({
  onAmend,
  actionable,
  unconfirmed,
  label,
}: {
  onAmend: () => void;
  actionable: boolean;
  unconfirmed: string | undefined;
  label: string;
}) {
  const button = (
    <button
      type='button'
      onClick={onAmend}
      disabled={!actionable}
      aria-label={label}
      className='tap-area shrink-0 text-faint hover:text-primary disabled:opacity-40'
    >
      <Pencil className='size-3' />
    </button>
  );

  if (unconfirmed) {
    return <DisabledHint text={unconfirmed}>{button}</DisabledHint>;
  }
  return (
    <Tooltip tapToOpen={false}>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

function ActiveOrderRow({
  order,
  exchange,
  simulated,
  tick,
  leverage,
  marginMode,
  onAmend,
  onTpsl,
}: {
  order: ActivityOrder;
  exchange: ExchangeId;
  simulated: boolean | undefined;
  tick: string | undefined;
  leverage?: number;
  marginMode?: 'cross' | 'isolated';
  onAmend: () => void;
  onTpsl: () => void;
}) {
  const { base, quote } = parsePerpSymbol(order.ref.symbol);
  const chartLit = useOrderHover(
    (h) => h.source === 'chart' && h.ids.includes(order.orderId),
  );
  const setHover = useOrderHover((h) => h.set);
  const clearHover = useOrderHover((h) => h.clear);
  const cancel = useCancelPerpOrder();
  const chase = useChasePerpOrder();
  const stopChase = useStopChasePerpOrder();
  const [confirming, setConfirming] = useState(false);
  const confirmCancel = useNeedsConfirm('cancel-order');
  const onCancel = () =>
    confirmCancel
      ? setConfirming(true)
      : submitPerpCancel(cancel, exchange, order);
  const [chaseConfirming, setChaseConfirming] = useState(false);
  const chaseReq = {
    exchange,
    accountId: order.accountId,
    symbol: order.ref.symbol,
    orderId: order.orderId,
  };
  const buy = order.side === 'buy';
  const sideCell = directionCell(tradeDirection(order.side, order.reduceOnly));
  const name = displaySymbol(order.ref.symbol);
  const noteTarget = { kind: 'order' as const, orderId: order.localOrderId };
  const notes = order.note ? [order.note] : undefined;
  const noteSubtitle = `${name} ${t('order-perp')}`;
  const noteFacts = [
    {
      label: t('trade-note-fact-order-price'),
      value: order.price
        ? withUnit(fmtCellPrice(order.price, tick), quote)
        : t('order-market'),
    },
    {
      label: t('trade-note-fact-order-qty'),
      value: withUnit(fmtCellSize(order.quantity), base),
    },
    {
      label: t('trade-note-fact-order-value'),
      value: withUnit(
        fmtOrderValue(order.price ?? order.avgFillPrice, order.quantity),
        quote,
      ),
    },
  ];
  const note = useTradeNoteAddAction(
    noteTarget,
    notes,
    noteSubtitle,
    noteFacts,
  );
  const actionable = order.hasExchangeId;
  const unconfirmed = actionable
    ? undefined
    : t('perp-orders-state-exchange-unconfirmed-please-try');
  const isLimit = order.type === 'limit';
  const tifBadge = perpTifBadge(order.timeInForce);
  const cardActions: CardAction[] = [
    ...(note.addAction ? [note.addAction] : []),
    ...(isLimit
      ? [
          {
            key: 'chase',
            label: order.chasing
              ? stopChase.isPending
                ? t('perp-stopping')
                : t('perp-stop-chasing')
              : t('perp-chase'),
            disabled: chase.isPending || stopChase.isPending,
            onSelect: () =>
              order.chasing
                ? stopChase.mutate(chaseReq)
                : setChaseConfirming(true),
          },
          ...(order.reduceOnly
            ? []
            : [{ key: 'tpsl', label: t('tpsl-tp-sl'), onSelect: onTpsl }]),
          { key: 'amend', label: t('option-amend'), onSelect: onAmend },
        ]
      : []),
    {
      key: 'cancel',
      label: t('order-cancel-order-action'),
      disabled: cancel.isPending,
      onSelect: onCancel,
    },
  ];

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: hover only highlights the matching order line on the candlestick chart (#951), a purely visual cue carrying no action; the row's actions remain their own buttons
    <div
      onMouseEnter={() => setHover([order.orderId], 'table')}
      onMouseLeave={() => clearHover('table')}
      className={cn(
        'border-border/60 border-b transition-colors last:border-0',
        chartLit && 'bg-primary/10',
      )}
    >
      <OrderCard
        name={
          <>
            <SymbolName
              name={name}
              pick={{ exchange, symbol: order.ref.symbol }}
            />
            <TradeNoteEntry
              opensEditor
              notes={notes}
              target={noteTarget}
              subtitle={noteSubtitle}
              facts={noteFacts}
              className='ml-2'
            />
          </>
        }
        meta={fmtOrderTime(order.exchangeCreatedTs ?? order.createdTs)}
        chips={
          <>
            <DirectionChip dir={tradeDirection(order.side, order.reduceOnly)} />
            <CardChip tone='accent'>
              {isLimit ? t('order-limit') : t('order-market')}
            </CardChip>
            <MarginModeChip marginMode={marginMode} />
            <LeverageChip leverage={leverage} />
            <ExchangeTag
              exchange={exchange}
              simulated={simulated}
              className={CHIP_SIZE}
            />
            {order.chasing ? (
              <CardChip
                tone='accent'
                hint={t('perp-order-price-following-top-book-automatically')}
              >
                {t('perp-chasing')}
              </CardChip>
            ) : null}
            {tifBadge ? <CardChip tone='accent'>{tifBadge}</CardChip> : null}
            {order.ttlMinutes ? (
              <CardChip hint={ttlHintText(order.ttlMinutes)}>
                <TtlRemaining
                  createdTs={order.createdTs}
                  ttlMinutes={order.ttlMinutes}
                />
              </CardChip>
            ) : null}
            <OrderTpslNote
              legs={order.perpTpsl}
              tick={tick}
              showValues={false}
              chipClassName={CHIP_SIZE}
            />
          </>
        }
        actions={<CardActionItems actions={cardActions} hint={unconfirmed} />}
      >
        <CardFields>
          <CardField
            label={t('tpsl-order-price')}
            value={
              order.price ? fmtCellPrice(order.price, tick) : t('order-market')
            }
          />
          <CardField
            label={t('perp-order-size-base', { base })}
            value={fmtCellSize(order.quantity)}
            align='end'
          />
          <CardField
            label={t('perp-filled-size-base', { base })}
            value={fmtCellSize(order.filledQuantity)}
          />
          <MarginField
            price={order.price ?? order.avgFillPrice}
            quantity={order.quantity}
            leverage={leverage}
            reduceOnly={order.reduceOnly}
            quote={quote}
            align='end'
          />
          {order.perpTpsl?.length ? (
            <>
              <CardField
                label={t('perp-tp-sl-trigger-price')}
                value={
                  <TpslPairCell
                    legs={order.perpTpsl}
                    field='triggerPrice'
                    tick={tick}
                  />
                }
              />
              <CardField
                label={t('perp-tp-sl-order-price')}
                value={
                  <TpslPairCell
                    legs={order.perpTpsl}
                    field='orderPrice'
                    tick={tick}
                  />
                }
                align='end'
              />
            </>
          ) : null}
        </CardFields>
      </OrderCard>

      <div
        className={cn(
          'group hidden items-stretch gap-2 px-3 py-2.5 font-mono text-xs md:grid',
          ACTIVE_ORDER_OUTER_COLS,
        )}
      >
        <div
          className={cn(
            'grid items-center gap-2 group-hover:bg-secondary/40',
            ACTIVE_ORDER_CONTENT_COLS,
          )}
        >
          <span className='flex min-w-0 flex-col gap-0.5'>
            <span className='flex min-w-0 items-center font-semibold'>
              <span className='truncate'>
                <SymbolName
                  name={name}
                  pick={{ exchange, symbol: order.ref.symbol }}
                />
              </span>
              <TradeNoteEntry
                opensEditor
                notes={notes}
                target={noteTarget}
                subtitle={noteSubtitle}
                facts={noteFacts}
                addable
                className='ml-1.5'
              />
              <LeverageText leverage={leverage} buy={buy} />
              <OrderTpslNote
                legs={order.perpTpsl}
                tick={tick}
                showValues={false}
              />
            </span>
            <span className='flex min-w-0 items-center gap-1.5'>
              <ExchangeTag
                exchange={exchange}
                simulated={simulated}
                className=''
              />
              <MarginModeBadge marginMode={marginMode} />
            </span>
          </span>
          <span className='text-[11px] text-muted-foreground'>
            {fmtOrderTime(order.exchangeCreatedTs ?? order.createdTs)}
          </span>
          <span className={sideCell.className}>{sideCell.label}</span>
          <span className='flex flex-col items-start gap-0.5 text-muted-foreground'>
            <span>
              {order.type === 'limit' ? t('order-limit') : t('order-market')}
            </span>
            {tifBadge || order.ttlMinutes ? (
              <span className='flex flex-wrap items-center gap-1'>
                {tifBadge ? (
                  <Hint
                    className='whitespace-nowrap rounded bg-primary/12 px-1 font-sans text-[10px] text-primary'
                    text={t('perp-advanced-limit-time-force-v0', {
                      v0: tifBadge,
                    })}
                  >
                    {tifBadge}
                  </Hint>
                ) : null}
                {order.ttlMinutes ? (
                  <Hint
                    className='whitespace-nowrap rounded bg-secondary px-1 font-sans text-[10px]'
                    text={ttlHintText(order.ttlMinutes)}
                  >
                    <TtlRemaining
                      createdTs={order.createdTs}
                      ttlMinutes={order.ttlMinutes}
                    />
                  </Hint>
                ) : null}
              </span>
            ) : null}
          </span>
          <span className='flex flex-col items-start gap-0.5'>
            <span className='flex items-center gap-1.5'>
              <span>
                {order.price
                  ? fmtCellPrice(order.price, tick)
                  : t('order-market')}
              </span>
              {order.type === 'limit' ? (
                <AmendIconButton
                  onAmend={onAmend}
                  actionable={actionable}
                  unconfirmed={unconfirmed}
                  label={t('perp-edit-order-price')}
                />
              ) : null}
            </span>
            {order.chasing ? (
              <Hint
                className='whitespace-nowrap rounded bg-primary/15 px-1 font-sans text-[10px] text-primary'
                text={t('perp-order-price-following-top-book-automatically')}
              >
                {t('perp-chasing')}
              </Hint>
            ) : null}
          </span>
          <span>
            <span className='text-[10px] text-faint'>
              {fmtCellSize(order.filledQuantity)} {base}
            </span>
            <span className='flex items-center gap-1.5'>
              <span>
                {fmtCellSize(order.quantity)} {base}
              </span>
              {order.type === 'limit' ? (
                <AmendIconButton
                  onAmend={onAmend}
                  actionable={actionable}
                  unconfirmed={unconfirmed}
                  label={t('perp-edit-order-size')}
                />
              ) : null}
            </span>
          </span>
          <span>
            <span className='text-[10px] text-faint'>
              {withUnit(
                fmtOrderValue(order.avgFillPrice, order.filledQuantity),
                'USDT',
              )}
            </span>
            <br />
            {withUnit(fmtOrderValue(order.price, order.quantity), 'USDT')}
          </span>
          <span className='flex items-center gap-1.5'>
            <TpslPairCell
              legs={order.perpTpsl}
              field='triggerPrice'
              tick={tick}
              title={tpslPairText(order.perpTpsl, 'triggerPrice', tick)}
            />
            {order.type === 'limit' && !order.reduceOnly ? (
              <AmendIconButton
                onAmend={onTpsl}
                actionable={actionable}
                unconfirmed={unconfirmed}
                label={t('tpsl-edit-tp-sl')}
              />
            ) : null}
          </span>
          <span className='flex items-center gap-1.5'>
            <TpslPairCell
              legs={order.perpTpsl}
              field='orderPrice'
              tick={tick}
              title={tpslPairText(order.perpTpsl, 'orderPrice', tick)}
            />
            {order.type === 'limit' && !order.reduceOnly ? (
              <AmendIconButton
                onAmend={onTpsl}
                actionable={actionable}
                unconfirmed={unconfirmed}
                label={t('tpsl-edit-tp-sl')}
              />
            ) : null}
          </span>
          <span className={order.reduceOnly ? 'text-foreground' : 'text-faint'}>
            {order.reduceOnly ? t('order-yes') : t('order-no')}
          </span>
          <span>
            <span className='font-sans text-muted-foreground'>
              {PERP_ORDER_STATUS_TEXT[order.status] ?? order.status}
            </span>
            <br />
            <OrderIdCopy orderId={order.orderId} />
          </span>
        </div>
        <span className='sticky right-0 z-20 -mr-3 flex items-center justify-end gap-2.5 bg-card py-2.5 pr-3 pl-2 font-sans text-[11px] group-hover:bg-row-hover'>
          {order.type === 'limit' ? (
            <DisabledHint text={unconfirmed}>
              <button
                type='button'
                onClick={onAmend}
                disabled={!actionable}
                className='text-primary hover:brightness-110 disabled:opacity-40'
              >
                {t('option-amend')}
              </button>
            </DisabledHint>
          ) : null}
          {order.type === 'limit' ? (
            <DisabledHint text={unconfirmed}>
              <button
                type='button'
                disabled={chase.isPending || stopChase.isPending || !actionable}
                onClick={() =>
                  order.chasing
                    ? stopChase.mutate(chaseReq)
                    : setChaseConfirming(true)
                }
                className='text-primary hover:brightness-110 disabled:opacity-40'
              >
                {order.chasing
                  ? stopChase.isPending
                    ? t('perp-stopping')
                    : t('perp-stop-chasing')
                  : t('perp-chase')}
              </button>
            </DisabledHint>
          ) : null}
          <DisabledHint text={unconfirmed}>
            <button
              type='button'
              disabled={cancel.isPending || !actionable}
              onClick={onCancel}
              className='text-destructive hover:brightness-110 disabled:opacity-40'
            >
              {t('order-cancel-order-action')}
            </button>
          </DisabledHint>
        </span>
      </div>

      {note.dialog}
      {chaseConfirming && (
        <ModalSheet
          onClose={() => {
            if (!chase.isPending) setChaseConfirming(false);
          }}
          closable={!chase.isPending}
          className='md:w-100'
        >
          <div className='flex flex-col gap-3 p-4 pb-[max(1rem,env(safe-area-inset-bottom))] md:pb-4'>
            <div className='font-semibold text-sm'>
              {t('perp-confirm-chase')}
            </div>
            <div className='text-[11px] text-muted-foreground'>
              {t('perp-chase-order-book-price-once-confirmed')}
            </div>
            <ConfirmDetail
              rows={cancelDetailRows(order, exchange, simulated, base, tick)}
            />
            <div className='flex gap-2.5'>
              <button
                type='button'
                onClick={() => setChaseConfirming(false)}
                disabled={chase.isPending}
                className='basis-24 rounded-lg border border-input py-2.5 text-muted-foreground text-sm disabled:opacity-60'
              >
                {t('order-cancel')}
              </button>
              <button
                type='button'
                disabled={chase.isPending}
                onClick={() => {
                  chase.mutate(chaseReq, {
                    onSuccess: () => setChaseConfirming(false),
                  });
                }}
                className='flex-1 rounded-lg bg-primary py-2.5 font-bold text-primary-foreground text-sm hover:brightness-110 disabled:opacity-60'
              >
                {chase.isPending
                  ? t('perp-chasing-ellipsis')
                  : t('perp-chase-order')}
              </button>
            </div>
          </div>
        </ModalSheet>
      )}

      {confirming && (
        <CancelOrderConfirmDialog
          order={order}
          exchange={exchange}
          simulated={simulated}
          base={base}
          tick={tick}
          cancel={cancel}
          onClose={() => setConfirming(false)}
        />
      )}
    </div>
  );
}

export function CancelOrderConfirmDialog({
  order,
  exchange,
  simulated,
  base,
  tick,
  cancel,
  onClose,
  onSubmitted,
  onFailed,
}: {
  order: ActivityOrder;
  exchange: ExchangeId;
  simulated: boolean | undefined;
  base: string;
  tick: string | undefined;
  cancel: ReturnType<typeof useCancelPerpOrder>;
  onClose: () => void;
  onSubmitted?: () => void;
  onFailed?: () => void;
}) {
  return (
    <ModalSheet
      onClose={() => {
        if (!cancel.isPending) onClose();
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
        <ConfirmDetail
          rows={cancelDetailRows(order, exchange, simulated, base, tick)}
        />
        <div className='flex gap-2.5'>
          <button
            type='button'
            onClick={onClose}
            disabled={cancel.isPending}
            className='basis-24 rounded-lg border border-input py-2.5 text-muted-foreground text-sm disabled:opacity-60'
          >
            {t('order-keep-order')}
          </button>
          <button
            type='button'
            disabled={cancel.isPending}
            onClick={() => {
              onSubmitted?.();
              submitPerpCancel(cancel, exchange, order, {
                onSuccess: onClose,
                onError: () => onFailed?.(),
              });
            }}
            className='flex-1 rounded-lg bg-destructive py-2.5 font-bold text-destructive-foreground text-sm hover:brightness-110 disabled:opacity-60'
          >
            {cancel.isPending ? t('order-canceling') : t('order-cancel-order')}
          </button>
        </div>
      </div>
    </ModalSheet>
  );
}

export function submitPerpCancel(
  cancel: ReturnType<typeof useCancelPerpOrder>,
  exchange: ExchangeId,
  order: Pick<ActivityOrder, 'accountId' | 'ref' | 'orderId'>,
  cb: { onSuccess?: () => void; onError?: () => void } = {},
): void {
  void cancel
    .mutateAsync({
      exchange,
      accountId: order.accountId,
      symbol: order.ref.symbol,
      orderId: order.orderId,
    })
    .then(
      () => cb.onSuccess?.(),
      () => cb.onError?.(),
    );
}

function cancelDetailRows(
  o: ActivityOrder,
  exchange: ExchangeId,
  simulated: boolean | undefined,
  base: string,
  tick: string | undefined,
): [string, string][] {
  const rows: [string, string][] = [
    [t('order-contract'), displaySymbol(o.ref.symbol)],
    [
      t('perp-exchange'),
      `${exchangeName(exchange)}${tradeEnvSuffix(simulated)}`,
    ],
    [
      t('order-side'),
      `${o.side === 'buy' ? t('order-buy') : t('order-sell')} · ${
        o.type === 'limit' ? t('order-limit') : t('order-market')
      }${o.reduceOnly ? t('perp-reduce-only') : ''}`,
    ],
    [
      t('order-order-price'),
      o.price ? fmtPrice(o.price, tick) : t('order-market'),
    ],
    [t('perp-order-size-col'), `${fmtSize(o.quantity)} ${base}`],
  ];
  if (Number(o.filledQuantity) > 0) {
    rows.push([t('perp-filled-done'), `${fmtSize(o.filledQuantity)} ${base}`]);
  }
  return rows;
}

const FILL_COLS = 'md:grid-cols-[2fr_0.7fr_1fr_1fr_1fr_1.3fr]';

function FillRow({
  fill: f,
  exchange,
  simulated,
  tick,
}: {
  fill: ActivityFill;
  exchange: ExchangeId;
  simulated: boolean | undefined;
  tick: string | undefined;
}) {
  const { base } = parsePerpSymbol(f.ref.symbol);
  const buy = f.side === 'buy';
  const name = displaySymbol(f.ref.symbol);
  const fee = `${fmtSize(f.fee)} ${f.feeCurrency}`;
  const when = fmtDateSecond(f.ts);

  return (
    <div className='border-border/60 border-b last:border-0'>
      <div className='flex flex-col gap-2.5 p-3 md:hidden'>
        <div className='flex items-baseline justify-between'>
          <span className='flex items-baseline gap-1.5'>
            <span className='font-mono font-semibold text-[13px]'>
              <SymbolName name={name} />
              <ExchangeTag exchange={exchange} simulated={simulated} />
              <ExternalFillTag source={f.source} />
              <ExecKindTag kind={f.kind} />
            </span>
            <span className={cn('text-[10px]', buy ? 'text-up' : 'text-down')}>
              {buy ? t('order-buy') : t('order-sell')} ·{' '}
              {f.liquidity === 'maker' ? 'Maker' : 'Taker'}
            </span>
          </span>
          <span className='font-mono text-[13px]'>
            {fmtPrice(f.price, tick)}
          </span>
        </div>
        <div className='grid grid-cols-2 gap-2'>
          <Cell
            label={t('perp-size-base', { base })}
            value={fmtSize(f.quantity)}
          />
          <Cell label={t('order-fee')} value={fee} />
        </div>
        <span className='text-[11px] text-faint'>{when}</span>
      </div>

      <div
        className={cn(
          'hidden items-center gap-2 px-3 py-2.5 font-mono text-xs hover:bg-secondary/40 md:grid',
          FILL_COLS,
        )}
      >
        <span className='flex min-w-0 flex-col gap-0.5'>
          <span className='truncate font-semibold'>
            <SymbolName name={name} />
            <ExternalFillTag source={f.source} />
            <ExecKindTag kind={f.kind} />
          </span>
          <ExchangeTag
            exchange={exchange}
            simulated={simulated}
            className='self-start'
          />
        </span>
        <span className={cn('text-right', buy ? 'text-up' : 'text-down')}>
          {buy ? t('order-buy') : t('order-sell')}
        </span>
        <span className='text-right'>{fmtPrice(f.price, tick)}</span>
        <span className='text-right'>
          {fmtSize(f.quantity)}
          <span className='ml-1 text-faint'>{base}</span>
        </span>
        <span className='text-right text-muted-foreground'>{fee}</span>
        <span className='text-right text-[11px] text-faint'>{when}</span>
      </div>
    </div>
  );
}

const PLAN_ORDER_COLS =
  'md:grid-cols-[1.7fr_1.15fr_0.7fr_1.45fr_1fr_1.05fr_1.05fr_1.25fr_0.95fr]';

const PLAN_ORDER_ACTION_TRACK = currentLang() === 'zh' ? 110 : 130;
const PLAN_ORDER_OUTER_COLS =
  currentLang() === 'zh'
    ? 'md:grid-cols-[1fr_110px]'
    : 'md:grid-cols-[1fr_130px]';

const PLAN_ORDER_ACTION_W = PLAN_ORDER_ACTION_TRACK + 12;

const TPSL_ACTION_TRACK = currentLang() === 'zh' ? 110 : 184;
const TPSL_OUTER_COLS =
  currentLang() === 'zh'
    ? 'md:grid-cols-[1fr_110px]'
    : 'md:grid-cols-[1fr_184px]';
const TPSL_ACTION_W = TPSL_ACTION_TRACK + 12;

const PLAN_ORDER_MIN_W = 'md:min-w-[1240px]';

const TPSL_COLS =
  'md:grid-cols-[1.45fr_1.05fr_0.6fr_0.95fr_1.95fr_1.05fr_0.85fr_0.9fr_0.9fr]';

const TPSL_MIN_W = 'md:min-w-[1440px]';

const TRAIL_COLS =
  'md:grid-cols-[1.5fr_1.1fr_0.6fr_0.85fr_0.95fr_1.5fr_0.9fr_0.6fr_1.3fr_0.8fr]';

const TRAIL_MIN_W = 'md:min-w-[1420px]';

function TriggerTableShell({
  sub,
  empty,
  children,
}: {
  sub: OrderSubTab;
  empty: boolean;
  children: ReactNode;
}) {
  if (sub === 'plain') return <>{children}</>;
  return (
    <ScrollXHints
      actionWidth={sub === 'tpsl' ? TPSL_ACTION_W : PLAN_ORDER_ACTION_W}
      empty={empty}
    >
      <div
        className={
          sub === 'plan'
            ? PLAN_ORDER_MIN_W
            : sub === 'tpsl'
              ? TPSL_MIN_W
              : TRAIL_MIN_W
        }
      >
        {children}
      </div>
    </ScrollXHints>
  );
}

function legOf(
  kind: ConditionalOrderView['kind'],
): 'takeProfit' | 'stopLoss' | undefined {
  return kind === 'tp' ? 'takeProfit' : kind === 'sl' ? 'stopLoss' : undefined;
}

function legShort(leg: 'takeProfit' | 'stopLoss'): string {
  return leg === 'takeProfit' ? t('perp-leg-tp') : t('perp-leg-sl');
}
function legColor(leg: 'takeProfit' | 'stopLoss'): string {
  return leg === 'takeProfit' ? 'text-up' : 'text-down';
}

function condExecutionNode(
  execution: ConditionalOrderView['execution'],
  quote: string,
): ReactNode {
  if (!execution) return <span className='text-faint'>—</span>;
  if (execution.type === 'market')
    return <span className='text-muted-foreground'>{t('order-market')}</span>;
  const offset =
    execution.limitOffsetPct !== undefined
      ? t('perp-max-slippage-v0', { v0: execution.limitOffsetPct })
      : execution.limitOffsetAbs !== undefined
        ? t('perp-max-slippage-v0-v1', {
            v0: execution.limitOffsetAbs,
            v1: quote,
          })
        : undefined;
  return (
    <span className='text-muted-foreground'>
      {t('order-limit')}
      {offset ? <span className='ml-1 text-faint'>({offset})</span> : null}
    </span>
  );
}

function TpslLegCell({
  lines,
  tint = false,
}: {
  lines: {
    key: string;
    leg?: 'takeProfit' | 'stopLoss';
    value: ReactNode;
    empty?: boolean;
  }[];
  tint?: boolean;
}) {
  if (lines.length === 0) return <span className='text-faint'>—</span>;
  if (lines.every((l) => l.empty)) return <span className='text-faint'>—</span>;
  return (
    <span className='flex min-w-0 flex-col gap-0.5 leading-tight'>
      {lines.map((l) => (
        <span
          key={l.key}
          className='flex min-w-0 items-baseline gap-1 whitespace-nowrap'
        >
          {l.leg ? (
            <span className={cn('shrink-0 text-[10px]', legColor(l.leg))}>
              {legShort(l.leg)}
            </span>
          ) : null}
          <span
            className={cn(
              'min-w-0 truncate',
              tint && l.leg ? legColor(l.leg) : undefined,
            )}
          >
            {l.value}
          </span>
        </span>
      ))}
    </span>
  );
}

function triggerConditionNode(
  up: boolean | undefined,
  price: string | undefined,
  tick: string | undefined,
  source: string,
): ReactNode {
  if (!price) return <span className='text-faint'>—</span>;
  return (
    <>
      {up === undefined ? null : (
        <span className='mr-1 text-muted-foreground'>{up ? '≥' : '≤'}</span>
      )}
      {fmtCellPrice(price, tick)}
      {source ? (
        <span className='text-muted-foreground'>({source})</span>
      ) : null}
    </>
  );
}

function TpslScopeCell({
  whole,
  kind,
}: {
  whole: boolean | undefined;
  kind: string;
}) {
  return (
    <span className='flex min-w-0 flex-col gap-0.5 leading-tight'>
      <span className='truncate'>
        {whole === undefined
          ? '—'
          : whole
            ? t('perp-coverage-whole')
            : t('perp-coverage-partial')}
      </span>
      <span className='truncate text-[10px] text-muted-foreground'>{kind}</span>
    </span>
  );
}

function triggerSourceShort(source: PerpPlanOrder['triggerSource']): string {
  return source === 'mark'
    ? t('perp-mark')
    : source === 'index'
      ? t('perp-index')
      : t('perp-last');
}

function triggerSourceLabel(source: PerpPlanOrder['triggerSource']): string {
  return source === 'mark'
    ? t('order-mark-price')
    : source === 'index'
      ? t('perp-index-price')
      : t('perp-last-price');
}

function legSourceNames(l: { trigger?: { source?: string } | undefined }): {
  label: string;
  short: string;
} {
  const src = l.trigger?.source as ConditionalTriggerSource | undefined;
  if (!isPerpTriggerSource(src)) return { label: '—', short: '—' };
  return { label: triggerSourceLabel(src), short: triggerSourceShort(src) };
}

function planOrderValueBasis(o: PerpPlanOrder): string {
  return o.execution === 'limit' && o.price ? o.price : o.triggerPrice;
}

function directionCell(dir: TradeDirection | undefined): {
  label: string;
  className: string;
  tone: ChipTone;
} {
  switch (dir) {
    case 'openLong':
      return { label: t('perp-open-long'), className: 'text-up', tone: 'up' };
    case 'openShort':
      return {
        label: t('perp-open-short'),
        className: 'text-down',
        tone: 'down',
      };
    case 'closeLong':
      return {
        label: t('perp-close-long'),
        className: 'text-down',
        tone: 'down',
      };
    case 'closeShort':
      return { label: t('perp-close-short'), className: 'text-up', tone: 'up' };
    case 'buy':
      return { label: t('order-buy'), className: 'text-up', tone: 'up' };
    case 'sell':
      return { label: t('order-sell'), className: 'text-down', tone: 'down' };
    default:
      return { label: '—', className: 'text-faint', tone: 'neutral' };
  }
}

const PLAN_CANCEL_TAKES_TPSL = t('perp-attached-tp-sl-not-yet-effect');
const PLAN_AMEND_BLOCKED_BY_PLATFORM_TPSL = t(
  'perp-orders-hoko-side-tp-sl-cannot',
);

function PlanOrderRow({
  order: o,
  exchange,
  simulated,
  tick,
}: {
  order: PerpPlanOrder & {
    accountId: string;
    planRequestId?: string | undefined;
    note?: TradeNoteRecord | undefined;
  };
  exchange: ExchangeId;
  simulated: boolean | undefined;
  tick: string | undefined;
}) {
  const { base, quote } = parsePerpSymbol(o.symbol);
  const cancel = useCancelPerpPlanOrder();
  const [amending, setAmending] = useState(false);
  const [tpslEditing, setTpslEditing] = useState(false);
  const dir = tradeDirection(o.side, o.reduceOnly);
  const { label: sideLabel, className: sideColor } = directionCell(dir);
  const buy = o.side === undefined ? undefined : o.side === 'buy';
  const name = displaySymbol(o.symbol);
  const noteTarget = o.planRequestId
    ? { kind: 'plan' as const, planRequestId: o.planRequestId }
    : undefined;
  const notes = o.note ? [o.note] : undefined;
  const noteSubtitle = `${name} ${t('order-perp')}`;
  const noteFacts = [
    {
      label: t('trade-note-fact-trigger-price'),
      value: withUnit(fmtCellPrice(o.triggerPrice, tick), quote),
    },
    {
      label: t('trade-note-fact-order-price'),
      value:
        o.execution === 'market'
          ? t('order-market')
          : withUnit(fmtCellPrice(o.price ?? '0', tick), quote),
    },
    {
      label: t('trade-note-fact-order-qty'),
      value: withUnit(fmtCellSize(o.quantity), base),
    },
    {
      label: t('trade-note-fact-order-value'),
      value: withUnit(fmtOrderValue(planOrderValueBasis(o), o.quantity), quote),
    },
  ];
  const note = useTradeNoteAddAction(
    noteTarget,
    notes,
    noteSubtitle,
    noteFacts,
  );
  const tpslNote =
    o.tpTriggerPrice || o.slTriggerPrice
      ? t('perp-tp-tp-sl-sl', {
          tp: o.tpTriggerPrice ? fmtPrice(o.tpTriggerPrice, tick) : '—',
          sl: o.slTriggerPrice ? fmtPrice(o.slTriggerPrice, tick) : '—',
        })
      : undefined;
  const missingHint = o.tpslMissing?.length
    ? t('perp-v0-requested-when-order-placed-but-does', {
        v0: o.tpslMissing
          .map((l) =>
            l === 'takeProfit' ? t('perp-take-profit') : t('perp-stop-loss'),
          )
          .join(joinSep()),
      })
    : undefined;
  const missingLabel =
    o.tpslMissing?.length === 2
      ? t('perp-protection-not-placed')
      : t('perp-some-protection-not-placed');
  const missingTag = missingHint ? (
    <Hint
      className='ml-1.5 rounded-sm bg-destructive/15 px-1 py-px font-normal text-[10px] text-destructive'
      text={missingHint}
    >
      {missingLabel}
    </Hint>
  ) : null;
  const missingChip = missingHint ? (
    <CardChip tone='danger' hint={missingHint}>
      {missingLabel}
    </CardChip>
  ) : null;
  const platformLegs =
    o.tpsl?.carrier === 'platform' ? o.tpsl.attached : undefined;
  const platformTps = platformLegs?.filter((l) => l.leg === 'takeProfit') ?? [];
  const platformSl = platformLegs?.find((l) => l.leg === 'stopLoss');
  const amendBlocked = platformLegs
    ? PLAN_AMEND_BLOCKED_BY_PLATFORM_TPSL
    : undefined;
  const cancelBtn = (
    <>
      <DisabledHint text={amendBlocked}>
        <button
          type='button'
          disabled={cancel.isPending || amendBlocked !== undefined}
          onClick={() => setAmending(true)}
          className='text-primary hover:brightness-110 disabled:opacity-40'
        >
          {t('option-amend')}
        </button>
      </DisabledHint>
      <ActionHint text={platformLegs ? PLAN_CANCEL_TAKES_TPSL : undefined}>
        <button
          type='button'
          disabled={cancel.isPending}
          onClick={() =>
            cancel.mutate({
              exchange,
              accountId: o.accountId,
              symbol: o.symbol,
              planOrderId: o.planOrderId,
            })
          }
          className='text-destructive hover:brightness-110 disabled:opacity-40'
        >
          {t('positions-cancel')}
        </button>
      </ActionHint>
    </>
  );
  const pausedHint = t('perp-exchange-has-paused-trigger-order-so');
  const hasAttachedTpsl =
    o.tpTriggerPrice !== undefined ||
    o.slTriggerPrice !== undefined ||
    (platformLegs?.length ?? 0) > 0;
  const tpText = platformLegs
    ? platformTps.length
      ? fmtCellPrice(platformTps[0]?.triggerPrice ?? '0', tick) +
        (platformTps.length > 1
          ? t('perp-n-steps', { n: platformTps.length })
          : '')
      : '—'
    : o.tpTriggerPrice
      ? fmtCellPrice(o.tpTriggerPrice, tick)
      : '—';
  const slText = platformLegs
    ? platformSl
      ? fmtCellPrice(platformSl.triggerPrice, tick)
      : '—'
    : o.slTriggerPrice
      ? fmtCellPrice(o.slTriggerPrice, tick)
      : '—';
  const tpslPair = (
    <span className='min-w-0 truncate'>
      <Hint text={tpslNote}>
        <span className='text-up'>{tpText}</span>
        <span className='text-faint'>/</span>
        <span className='text-down'>{slText}</span>
      </Hint>
      {platformLegs ? (
        <Hint
          className='ml-1.5 rounded-sm bg-secondary px-1 py-px font-normal text-[10px] text-muted-foreground'
          text={t('perp-tp-sl-carried-hoko-placed-only')}
        >
          {t('perp-hoko')}
        </Hint>
      ) : null}
    </span>
  );
  const tpslUnreadable = planTpslUnreadable(exchange) && !hasAttachedTpsl;
  const tpslCell = tpslUnreadable ? (
    <Hint
      className='min-w-0 underline decoration-warning/70 decoration-dotted underline-offset-2'
      text={t('perp-bitget-does-not-yet-support-managing')}
    >
      {tpslPair}
    </Hint>
  ) : (
    tpslPair
  );

  const tpslAmendIcon = platformLegs ? (
    <Hint
      className='ml-1 font-normal text-[10px] text-faint underline decoration-dotted underline-offset-2'
      text={t('perp-tp-sl-carried-hoko-edited-tp')}
    >
      {t('perp-edit')}
    </Hint>
  ) : canAmendPlanAttachedTpsl(exchange) ? (
    <AmendIconButton
      onAmend={() => setTpslEditing(true)}
      actionable
      unconfirmed={undefined}
      label={hasAttachedTpsl ? t('tpsl-edit-tp-sl') : t('perp-add-tp-sl')}
    />
  ) : null;
  const statusCell = o.paused ? (
    <Hint className='block text-warning' text={pausedHint}>
      {t('misc-paused')}
    </Hint>
  ) : (
    <span className='text-muted-foreground'>{t('perp-waiting')}</span>
  );

  return (
    <div className='border-border/60 border-b last:border-0'>
      <OrderCard
        name={
          <>
            <SymbolName name={name} pick={{ exchange, symbol: o.symbol }} />
            <TradeNoteEntry
              opensEditor
              notes={notes}
              target={noteTarget}
              subtitle={noteSubtitle}
              facts={noteFacts}
              className='ml-2'
            />
          </>
        }
        meta={fmtOrderTime(o.createdTs ?? 0)}
        chips={
          <>
            <CardChip tone='accent'>{t('order-trigger-order')}</CardChip>
            <DirectionChip dir={dir} />
            {o.reduceOnly && dir === undefined ? (
              <CardChip>{t('order-reduce-only')}</CardChip>
            ) : null}
            <MarginModeChip marginMode={o.marginMode} />
            <LeverageChip leverage={o.leverage} />
            <ExchangeTag
              exchange={exchange}
              simulated={simulated}
              className={CHIP_SIZE}
            />
            {o.paused ? (
              <CardChip tone='warning' hint={pausedHint}>
                {t('misc-paused')}
              </CardChip>
            ) : null}
            {missingChip}
          </>
        }
        actions={
          <>
            {note.addAction ? (
              <CardButton onClick={note.addAction.onSelect}>
                {note.addAction.label}
              </CardButton>
            ) : null}
            <CardButton
              onClick={() => setAmending(true)}
              disabled={cancel.isPending}
              hint={amendBlocked}
            >
              {t('option-amend')}
            </CardButton>
            <CardButton
              onClick={() =>
                cancel.mutate({
                  exchange,
                  accountId: o.accountId,
                  symbol: o.symbol,
                  planOrderId: o.planOrderId,
                })
              }
              disabled={cancel.isPending}
              hint={platformLegs ? PLAN_CANCEL_TAKES_TPSL : undefined}
            >
              {t('positions-cancel')}
            </CardButton>
          </>
        }
      >
        <CardFields>
          <CardField
            label={t('perp-trigger-price')}
            value={
              <>
                {triggerSourceShort(o.triggerSource)}{' '}
                {fmtCellPrice(o.triggerPrice, tick)}
              </>
            }
          />
          <CardField
            label={t('perp-order-price-after-trigger')}
            value={
              o.execution === 'market'
                ? t('order-market')
                : fmtCellPrice(o.price ?? '0', tick)
            }
            align='end'
          />
          <CardField
            label={t('perp-order-size-base', { base })}
            value={fmtCellSize(o.quantity)}
          />
          <CardField
            label={t('perp-order-value')}
            value={withUnit(
              fmtOrderValue(planOrderValueBasis(o), o.quantity),
              quote,
            )}
            align='end'
          />
          <MarginField
            price={planOrderValueBasis(o)}
            quantity={o.quantity}
            leverage={o.leverage}
            reduceOnly={o.reduceOnly}
            quote={quote}
            span={2}
          />
          {hasAttachedTpsl || tpslAmendIcon || tpslUnreadable ? (
            <CardField
              span={2}
              label={t('perp-tp-sl-trigger-price')}
              value={
                <span className='flex items-center gap-1.5'>
                  {tpslCell}
                  {tpslAmendIcon}
                </span>
              }
            />
          ) : null}
        </CardFields>
      </OrderCard>

      <div
        className={cn(
          'group hidden items-stretch gap-2 px-3 py-2.5 font-mono text-xs md:grid',
          PLAN_ORDER_OUTER_COLS,
        )}
      >
        <div
          className={cn(
            'grid items-center gap-2 group-hover:bg-secondary/40',
            PLAN_ORDER_COLS,
          )}
        >
          <span className='flex min-w-0 flex-col gap-0.5'>
            <span className='flex min-w-0 items-center font-semibold'>
              <span className='truncate'>
                <SymbolName name={name} pick={{ exchange, symbol: o.symbol }} />
              </span>
              <TradeNoteEntry
                opensEditor
                notes={notes}
                target={noteTarget}
                subtitle={noteSubtitle}
                facts={noteFacts}
                addable
                className='ml-1.5'
              />
              <LeverageText leverage={o.leverage} buy={buy} />
              {o.reduceOnly && dir === undefined ? (
                <span className='ml-1.5 font-normal text-[10px] text-faint'>
                  {t('order-reduce-only')}
                </span>
              ) : null}
              {missingTag}
            </span>
            <span className='flex min-w-0 items-center gap-1.5'>
              <ExchangeTag
                exchange={exchange}
                simulated={simulated}
                className=''
              />
              <MarginModeBadge marginMode={o.marginMode} />
            </span>
          </span>
          <span className='text-[11px] text-muted-foreground'>
            {fmtOrderTime(o.createdTs ?? 0)}
          </span>
          <span className={sideColor}>{sideLabel}</span>
          <span className='truncate'>
            {fmtCellPrice(o.triggerPrice, tick)}
            <span className='ml-1 text-faint'>{quote}</span>
            <span className='ml-1 text-muted-foreground'>
              ({triggerSourceShort(o.triggerSource)})
            </span>
          </span>
          <span>
            {o.execution === 'market'
              ? t('order-market')
              : fmtCellPrice(o.price ?? '0', tick)}
          </span>
          <span>
            {fmtCellSize(o.quantity)}
            <span className='ml-1 text-faint'>{base}</span>
          </span>
          <span>
            {withUnit(fmtOrderValue(planOrderValueBasis(o), o.quantity), quote)}
          </span>
          <span className='flex items-center gap-1.5'>
            {tpslCell}
            {tpslAmendIcon}
          </span>
          <span>
            <span className='font-sans text-[11px]'>{statusCell}</span>
            <OrderIdCopy orderId={o.planOrderId} />
          </span>
        </div>
        <span className='sticky right-0 z-20 -mr-3 flex items-center justify-end gap-2.5 bg-card py-2.5 pr-3 pl-2 font-sans text-[11px] group-hover:bg-row-hover'>
          {cancelBtn}
        </span>
      </div>

      {note.dialog}
      {amending && (
        <AmendPlanOrderDialog
          order={o}
          exchange={exchange}
          onClose={() => setAmending(false)}
        />
      )}
      {tpslEditing && (
        <AmendPlanTpslDialog
          order={o}
          exchange={exchange}
          onClose={() => setTpslEditing(false)}
        />
      )}
    </div>
  );
}

function PlatformCondRow({
  item: o,
  tick,
  layout = 'trail',
}: {
  item: ConditionalOrderView;
  tick: string | undefined;
  layout?: 'plan' | 'trail';
}) {
  const cancel = useCancelTriggerOrder();
  const [amending, setAmending] = useState(false);
  const { base, quote } = parsePerpSymbol(o.symbol);
  const name = displaySymbol(o.symbol);
  const kindLabel =
    o.kind === 'tp'
      ? t('perp-take-profit')
      : o.kind === 'sl'
        ? t('perp-stop-loss')
        : o.kind;
  const leg = legOf(o.kind);
  const { label: dirLabel, className: dirColor } = directionCell(
    closeDirectionOf(o.positionSide),
  );
  const kindTag = (
    <span className='ml-1.5 font-normal text-[10px] text-faint'>
      {kindLabel}
      {o.trailing ? t('positions-trailing') : ''}
    </span>
  );
  const { label: sourceLabel, short: sourceShort } = legSourceNames(o);
  const floor = o.effectiveTriggerPrice
    ? Number(o.effectiveTriggerPrice)
    : undefined;
  const trailFloor = trailingFloorOf(o);
  const floorTag = (kind: 'breakeven' | 'hardStop' | undefined): string =>
    kind === 'hardStop' ? t('perp-hard-stop') : t('perp-break-even');
  const fixedPriceLabel = o.trigger?.price
    ? `${fmtPrice(o.trigger.price, tick)}${fixedLegFloorSuffix(o)}`
    : '—';
  const floorTip = fixedLegFloorTip(o, (v) => fmtPrice(v, tick));
  const cellPx = (v: string | undefined) => fmtCellPrice(v, tick);
  const cardPx = (v: string | undefined) => (v ? fmtPrice(v, tick) : '—');
  const callbackOf = (fmt: (v: string | undefined) => string): string =>
    !o.trailing
      ? '—'
      : o.trailing.callbackPct !== undefined
        ? `${o.trailing.callbackPct}%`
        : withUnit(fmt(o.trailing.callbackAbs), quote);
  const callbackLabel = callbackOf(cardPx);
  const trailLine = trailingLineOf(o, trailFloor);
  const standingFloor = o.trailing ? trailFloor?.px : floor;
  const protectiveLine =
    trailLine?.price ??
    (standingFloor !== undefined ? String(standingFloor) : undefined);
  const protectiveIsFloor = trailLine
    ? trailLine.floorWins
    : standingFloor !== undefined;
  const trailingNote = o.trailing
    ? (() => {
        const cb = t('perp-v0-retracement', { v0: callbackLabel });
        const floorNote = trailFloor
          ? trailFloor.kind === 'hardStop'
            ? t('perp-hard-stop-v0', {
                v0: fmtPrice(String(trailFloor.px), tick),
              })
            : t('perp-break-even-floor-v0', {
                v0: fmtPrice(String(trailFloor.px), tick),
              })
          : '';
        if (!trailLine) {
          return t('perp-cb-activates-v1-floornote', {
            cb,
            v1: fmtPrice(o.trailing.activationPrice, tick),
            floorNote,
          });
        }
        return t('perp-cb-extreme-v1-v2-v3', {
          cb,
          v1: fmtPrice(o.trailingExtreme ?? '0', tick),
          v2: fmtPrice(trailLine.price, tick),
          v3: trailLine.floorWins
            ? trailFloor?.kind === 'hardStop'
              ? t('perp-hard-stop-paren')
              : t('perp-break-even-level')
            : '',
        });
      })()
    : undefined;
  const triggerPriceNode = (
    fmt: (v: string | undefined) => string,
  ): ReactNode => {
    const px = o.trailing ? o.trailing.activationPrice : o.trigger?.price;
    if (!px) return <span className='text-faint'>—</span>;
    return (
      <>
        {fmt(px)}
        <span className='ml-1 text-muted-foreground'>({sourceShort})</span>
      </>
    );
  };
  const statusLabel =
    o.status === 'pending'
      ? t('perp-pending-activation')
      : o.status === 'triggered'
        ? t('perp-executing')
        : o.trailing && !o.trailingExtreme
          ? t('perp-waiting-activate')
          : t('tpsl-monitoring');
  const qtySize = (() => {
    if (!o.baseQty) return undefined;
    const q = platformLegQty(o, 0);
    return Number.isFinite(q) && q > 0 ? String(q) : undefined;
  })();
  const qtyLabel = qtySize
    ? fmtSize(qtySize)
    : o.quantity
      ? `${o.quantity}%`
      : '—';
  const qtyNode = qtySize ? (
    <>
      {fmtCellSize(qtySize)}
      <span className='ml-1 text-faint'>{base}</span>
    </>
  ) : (
    qtyLabel
  );
  const reduceOnlyLabel = leg ? t('order-yes') : '—';
  const tpslValue = (fmt: (v: string | undefined) => string): ReactNode => (
    <Hint className='min-w-0 truncate' text={trailingNote}>
      {leg ? (
        <span className={cn('mr-1 text-[10px]', legColor(leg))}>
          {legShort(leg)}
        </span>
      ) : null}
      <span className={leg ? legColor(leg) : undefined}>
        {protectiveLine ? fmt(protectiveLine) : '—'}
      </span>
      {protectiveLine && protectiveIsFloor ? (
        <span className='ml-1 text-[10px] text-muted-foreground'>
          {floorTag(o.trailing ? trailFloor?.kind : 'breakeven')}
        </span>
      ) : null}
    </Hint>
  );
  const tpslAmendIcon =
    o.status !== 'triggered' ? (
      <AmendIconButton
        onAmend={() => setAmending(true)}
        actionable
        unconfirmed={undefined}
        label={t('tpsl-edit-tp-sl')}
      />
    ) : null;
  const actions = (
    <>
      {o.status !== 'triggered' && (
        <button
          type='button'
          disabled={cancel.isPending}
          onClick={() => setAmending(true)}
          className='text-primary hover:brightness-110 disabled:opacity-40'
        >
          {t('option-amend')}
        </button>
      )}
      {o.status !== 'triggered' && (
        <button
          type='button'
          disabled={cancel.isPending}
          onClick={() => cancel.cancelPlatformSide(o.id)}
          className='text-destructive hover:brightness-110 disabled:opacity-40'
        >
          {t('order-cancel-order-action')}
        </button>
      )}
    </>
  );
  const platformHint = t('perp-monitored-fired-hoko-engine-conditional-order');
  const platformTag = (
    <Hint
      className='ml-1.5 rounded-sm bg-secondary px-1 py-px font-normal text-[10px] text-muted-foreground'
      text={platformHint}
    >
      {t('perp-hoko-monitored')}
    </Hint>
  );
  return (
    <div className='border-border/60 border-b last:border-0'>
      <OrderCard
        name={
          <SymbolName
            name={name}
            pick={{ exchange: o.exchange, symbol: o.symbol }}
          />
        }
        meta={fmtOrderTime(o.createdAt)}
        chips={
          <>
            <CardChip tone='accent'>
              {kindLabel}
              {o.trailing ? t('positions-trailing') : ''}
            </CardChip>
            <DirectionChip dir={closeDirectionOf(o.positionSide)} />
            <CardChip hint={platformHint}>{t('perp-hoko-monitored')}</CardChip>
            <ExchangeTag
              exchange={o.exchange}
              simulated={o.simulated}
              className={CHIP_SIZE}
            />
          </>
        }
        actions={
          o.status !== 'triggered' ? (
            <>
              <CardButton
                onClick={() => setAmending(true)}
                disabled={cancel.isPending}
              >
                {t('option-amend')}
              </CardButton>
              <CardButton
                onClick={() => cancel.cancelPlatformSide(o.id)}
                disabled={cancel.isPending}
              >
                {t('order-cancel-order-action')}
              </CardButton>
            </>
          ) : undefined
        }
      >
        <CardFields>
          {o.trailing ? (
            <>
              <CardField label={t('perp-trail-offset')} value={callbackLabel} />
              <CardField
                label={t('perp-trigger-price')}
                value={triggerPriceNode(cardPx)}
                align='end'
              />
              <CardField
                label={t('tpsl-order-price')}
                value={condExecutionNode(
                  o.execution,
                  parsePerpSymbol(o.symbol).quote,
                )}
              />
              <CardField
                label={t('order-quantity')}
                value={qtySize ? `${qtyLabel} ${base}` : qtyLabel}
                align='end'
              />
              <CardField
                label={t('order-reduce-only')}
                value={reduceOnlyLabel}
              />
              <CardField
                label={t('perp-peak')}
                value={o.trailingExtreme ? cardPx(o.trailingExtreme) : '—'}
                align='end'
              />
              <CardField
                label={t('tpsl-tp-sl')}
                span={2}
                value={
                  <span className='flex min-w-0 items-center gap-1.5'>
                    {tpslValue(cardPx)}
                    {tpslAmendIcon}
                  </span>
                }
              />
            </>
          ) : (
            <>
              <CardField
                label={t('positions-trigger-price')}
                value={
                  o.trigger?.price ? (
                    <>
                      {`${sourceShort} ${fixedPriceLabel}`}
                      {floorTip ? (
                        <InfoTip text={floorTip} className='ml-0.5' />
                      ) : null}
                    </>
                  ) : (
                    '—'
                  )
                }
              />
              <CardField
                label={t('perp-ratio-size')}
                value={qtyLabel}
                align='end'
              />
            </>
          )}
        </CardFields>
      </OrderCard>

      <div
        className={cn(
          'group hidden items-stretch gap-2 px-3 py-2.5 font-mono text-xs',
          layout === 'trail' && 'md:grid',
          PLAN_ORDER_OUTER_COLS,
        )}
      >
        <div
          className={cn(
            'grid items-center gap-2 group-hover:bg-secondary/40',
            TRAIL_COLS,
          )}
        >
          <span className='flex min-w-0 flex-col gap-0.5'>
            <span className='flex min-w-0 items-center font-semibold'>
              <span className='truncate'>
                <SymbolName
                  name={name}
                  pick={{ exchange: o.exchange, symbol: o.symbol }}
                />
              </span>
              {platformTag}
            </span>
            <ExchangeTag
              exchange={o.exchange}
              simulated={o.simulated}
              className='self-start'
            />
          </span>
          <span className='text-[11px] text-muted-foreground'>
            {fmtOrderTime(o.createdAt)}
          </span>
          <span className={dirColor}>{dirLabel}</span>
          <span className='truncate'>{callbackOf(cellPx)}</span>
          <span className='truncate'>
            {condExecutionNode(o.execution, parsePerpSymbol(o.symbol).quote)}
          </span>
          <Hint className='truncate' text={trailingNote}>
            {triggerPriceNode(cellPx)}
          </Hint>
          <span className='truncate'>{qtyNode}</span>
          <span className={leg ? 'text-foreground' : 'text-faint'}>
            {reduceOnlyLabel}
          </span>
          <span className='flex min-w-0 items-center gap-1.5'>
            {tpslValue(cellPx)}
            {tpslAmendIcon}
          </span>
          <span className='font-sans text-[11px] text-muted-foreground'>
            {statusLabel}
          </span>
        </div>
        <span className='sticky right-0 z-20 -mr-3 flex items-center justify-end gap-2.5 bg-card py-2.5 pr-3 pl-2 font-sans text-[11px] group-hover:bg-row-hover'>
          {actions}
        </span>
      </div>

      <div
        className={cn(
          'group hidden items-stretch gap-2 px-3 py-2.5 font-mono text-xs',
          layout === 'plan' && 'md:grid',
          PLAN_ORDER_OUTER_COLS,
        )}
      >
        <div
          className={cn(
            'grid items-center gap-2 group-hover:bg-secondary/40',
            PLAN_ORDER_COLS,
          )}
        >
          <span className='flex min-w-0 flex-col gap-0.5'>
            <span className='truncate font-semibold'>
              <SymbolName
                name={name}
                pick={{ exchange: o.exchange, symbol: o.symbol }}
              />
              {kindTag}
              {platformTag}
            </span>
            <ExchangeTag
              exchange={o.exchange}
              simulated={o.simulated}
              className='self-start'
            />
          </span>
          <span className='text-[11px] text-muted-foreground'>
            {fmtOrderTime(o.createdAt)}
          </span>
          <span className={dirColor}>{dirLabel}</span>
          <Hint className='truncate' text={trailingNote}>
            {o.trailing ? (trailingNote ?? '—') : fixedPriceLabel}
            <span className='ml-1 text-muted-foreground'>({sourceLabel})</span>
          </Hint>
          {!o.trailing && floorTip ? <InfoTip text={floorTip} /> : null}
          <span className='text-faint'>—</span>
          <span>{qtyLabel}</span>
          <span className='text-faint'>—</span>
          <span className='text-faint'>—</span>
          <span className='font-sans text-[11px] text-muted-foreground'>
            {statusLabel}
          </span>
        </div>
        <span className='sticky right-0 z-20 -mr-3 flex items-center justify-end gap-2.5 bg-card py-2.5 pr-3 pl-2 font-sans text-[11px] group-hover:bg-row-hover'>
          {actions}
        </span>
      </div>

      {amending && (
        <AmendConditionalDialog
          item={o}
          revision={o.revision}
          onClose={() => setAmending(false)}
        />
      )}
    </div>
  );
}

type PlanTpslLeg = PerpPlanOrder & { simulated?: boolean; accountId: string };

function PlanTpslGroupRow({
  legs,
  exchange,
  tick,
  rowAmend,
}: {
  legs: PlanTpslLeg[];
  exchange: ExchangeId;
  tick: string | undefined;
  rowAmend: RowAmend | undefined;
}) {
  const head = legs[0] as PlanTpslLeg;
  const { base, quote } = parsePerpSymbol(head.symbol);
  const cancelOne = useCancelPerpPlanOrder();
  const cancelGroup = useCancelPerpPlanOrderGroup();
  const pending = cancelOne.isPending || cancelGroup.isPending;
  const [amending, setAmending] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const name = displaySymbol(head.symbol);
  const dir = tradeDirection(head.side, head.reduceOnly);
  const { label: dirLabel, className: dirColor } = directionCell(dir);
  const buy = head.side === undefined ? undefined : head.side === 'buy';
  const createdTs = legs.find((l) => l.createdTs)?.createdTs;
  const legOfPlan = (o: PerpPlanOrder) => planLegOf(o);
  const labelOf = (o: PerpPlanOrder, i: number) => {
    const leg = legOfPlan(o);
    return leg ? legShort(leg) : `#${i + 1}`;
  };
  const upOf = (o: PerpPlanOrder) =>
    o.triggerDirection === 'risesTo'
      ? true
      : o.triggerDirection === 'fallsTo'
        ? false
        : undefined;

  const triggerLines = legs.map((l) => ({
    key: l.planOrderId,
    leg: legOfPlan(l),
    value: triggerConditionNode(
      upOf(l),
      l.triggerPrice,
      tick,
      triggerSourceShort(l.triggerSource),
    ),
  }));
  const priceLines = legs.map((l) => ({
    key: l.planOrderId,
    leg: legOfPlan(l),
    value:
      l.execution === 'limit' && l.price ? (
        <>
          {fmtCellPrice(l.price, tick)}
          <span className='ml-1 text-faint'>{quote}</span>
        </>
      ) : (
        <span className='text-muted-foreground'>{t('order-market')}</span>
      ),
  }));
  const sameQty = legs.every((l) => l.quantity === head.quantity);
  const qtyCell = sameQty ? (
    <span className='truncate'>
      {fmtCellSize(head.quantity)}
      <span className='ml-1 text-faint'>{base}</span>
    </span>
  ) : (
    <TpslLegCell
      lines={legs.map((l) => ({
        key: l.planOrderId,
        leg: legOfPlan(l),
        value: (
          <>
            {fmtCellSize(l.quantity)}
            <span className='ml-1 text-faint'>{base}</span>
          </>
        ),
      }))}
    />
  );
  const valueLines = legs.map((l) => ({
    key: l.planOrderId,
    leg: legOfPlan(l),
    value: withUnit(fmtOrderValue(planOrderValueBasis(l), l.quantity), quote),
  }));
  const pausedHint = t('perp-exchange-has-paused-trigger-order-so');
  const statusOf = (l: PerpPlanOrder) =>
    l.paused ? (
      <Hint className='text-warning' text={pausedHint}>
        {t('misc-paused')}
      </Hint>
    ) : (
      <span className='text-muted-foreground'>{t('perp-waiting')}</span>
    );
  const sameStatus = legs.every(
    (l) => Boolean(l.paused) === Boolean(head.paused),
  );
  const statusCell = sameStatus ? (
    <span className='font-sans text-[11px]'>{statusOf(head)}</span>
  ) : (
    <TpslLegCell
      lines={legs.map((l) => ({
        key: l.planOrderId,
        leg: legOfPlan(l),
        value: <span className='font-sans text-[11px]'>{statusOf(l)}</span>,
      }))}
    />
  );
  const pausedTag = legs.some((l) => l.paused) ? (
    <Hint
      className='ml-1.5 rounded-sm bg-warning/15 px-1 py-px font-normal text-[10px] text-warning'
      text={pausedHint}
    >
      {t('misc-paused')}
    </Hint>
  ) : null;
  const amendIcon = (
    <AmendIconButton
      onAmend={() => setAmending(true)}
      actionable
      unconfirmed={undefined}
      label={t('tpsl-edit-tp-sl')}
    />
  );
  const actions = (
    <>
      <button
        type='button'
        disabled={pending}
        onClick={() => setAmending(true)}
        className='text-primary hover:brightness-110 disabled:opacity-40'
      >
        {t('option-amend')}
      </button>
      <button
        type='button'
        disabled={pending}
        onClick={() =>
          legs.length > 1
            ? setConfirming(true)
            : cancelOne.mutate({
                exchange,
                accountId: head.accountId,
                symbol: head.symbol,
                planOrderId: head.planOrderId,
              })
        }
        className='text-destructive hover:brightness-110 disabled:opacity-40'
      >
        {t('positions-cancel')}
      </button>
    </>
  );
  return (
    <div className='border-border/60 border-b last:border-0'>
      <OrderCard
        name={
          <SymbolName name={name} pick={{ exchange, symbol: head.symbol }} />
        }
        meta={fmtOrderTime(createdTs ?? 0)}
        chips={
          <>
            <CardChip tone='accent'>{t('tpsl-tp-sl')}</CardChip>
            <DirectionChip dir={dir} />
            {head.reduceOnly && dir === undefined ? (
              <CardChip>{t('order-reduce-only')}</CardChip>
            ) : null}
            <MarginModeChip marginMode={head.marginMode} />
            <LeverageChip leverage={head.leverage} />
            <CardChip>{t('order-trigger-order')}</CardChip>
            <ExchangeTag
              exchange={exchange}
              simulated={head.simulated}
              className={CHIP_SIZE}
            />
            {legs.some((l) => l.paused) ? (
              <CardChip tone='warning' hint={pausedHint}>
                {t('misc-paused')}
              </CardChip>
            ) : null}
          </>
        }
        actions={
          <>
            <CardButton onClick={() => setAmending(true)} disabled={pending}>
              {t('option-amend')}
            </CardButton>
            <CardButton
              onClick={() =>
                legs.length > 1
                  ? setConfirming(true)
                  : cancelOne.mutate({
                      exchange,
                      accountId: head.accountId,
                      symbol: head.symbol,
                      planOrderId: head.planOrderId,
                    })
              }
              disabled={pending}
            >
              {t('positions-cancel')}
            </CardButton>
          </>
        }
      >
        <CardFields cols={3}>
          {legs.map((l, i) => {
            const leg = legOfPlan(l);
            return (
              <Fragment key={l.planOrderId}>
                <CardField
                  label={legFieldLabel(leg, 'trigger', i)}
                  value={
                    <>
                      {triggerSourceShort(l.triggerSource)}{' '}
                      {fmtCellPrice(l.triggerPrice, tick)}
                    </>
                  }
                />
                <CardField
                  label={legFieldLabel(leg, 'price', i)}
                  value={priceLines[i]?.value}
                />
                {sameQty && i > 0 ? (
                  <span />
                ) : (
                  <CardField
                    label={t('perp-order-size-base', { base })}
                    value={fmtCellSize(l.quantity)}
                    align='end'
                  />
                )}
              </Fragment>
            );
          })}
        </CardFields>
      </OrderCard>

      <div
        className={cn(
          'group hidden items-stretch gap-2 px-3 py-2.5 font-mono text-xs md:grid',
          TPSL_OUTER_COLS,
        )}
      >
        <div
          className={cn(
            'grid items-center gap-2 group-hover:bg-secondary/40',
            TPSL_COLS,
          )}
        >
          <span className='flex min-w-0 flex-col gap-0.5'>
            <span className='flex min-w-0 items-center font-semibold'>
              <span className='truncate'>
                <SymbolName
                  name={name}
                  pick={{ exchange, symbol: head.symbol }}
                />
              </span>
              <LeverageText leverage={head.leverage} buy={buy} />
              {head.reduceOnly && dir === undefined ? (
                <span className='ml-1.5 font-normal text-[10px] text-faint'>
                  {t('order-reduce-only')}
                </span>
              ) : null}
              {pausedTag}
            </span>
            <span className='flex min-w-0 items-center gap-1.5'>
              <ExchangeTag
                exchange={exchange}
                simulated={head.simulated}
                className=''
              />
              <MarginModeBadge marginMode={head.marginMode} />
            </span>
          </span>
          <span className='text-[11px] text-muted-foreground'>
            {fmtOrderTime(createdTs ?? 0)}
          </span>
          <span className={dirColor}>{dirLabel}</span>
          <TpslScopeCell whole={false} kind={t('order-trigger-order')} />
          <span className='flex min-w-0 items-center gap-1.5'>
            <TpslLegCell lines={triggerLines} tint />
            {amendIcon}
          </span>
          <span className='flex min-w-0 items-center gap-1.5'>
            <TpslLegCell lines={priceLines} tint />
            {amendIcon}
          </span>
          <span className='min-w-0'>{qtyCell}</span>
          <span className='min-w-0'>
            <TpslLegCell lines={valueLines} />
          </span>
          <span className='min-w-0'>{statusCell}</span>
        </div>
        <span className='sticky right-0 z-20 -mr-3 flex items-center justify-end gap-2.5 bg-card py-2.5 pr-3 pl-2 font-sans text-[11px] group-hover:bg-row-hover'>
          {actions}
        </span>
      </div>

      {amending &&
        (rowAmend ? (
          <PerpRowTpslAmendDialog
            position={rowAmend.position}
            exchange={exchange}
            tick={tick}
            targets={rowAmend.targets}
            onClose={() => setAmending(false)}
          />
        ) : (
          <AmendPlanTpslGroupDialog
            legs={legs}
            exchange={exchange}
            tick={tick}
            onClose={() => setAmending(false)}
          />
        ))}
      {confirming && (
        <ModalSheet
          onClose={() => {
            if (!pending) setConfirming(false);
          }}
          closable={!pending}
          className='md:w-100'
        >
          <div className='flex flex-col gap-3 p-4 pb-[max(1rem,env(safe-area-inset-bottom))] md:pb-4'>
            <div className='font-semibold text-sm'>
              {t('perp-cancel-these-n-protective-legs', { n: legs.length })}
            </div>
            <div className='text-[11px] text-muted-foreground'>
              {t('tpsl-they-one-set-reduce-only-trigger')}
            </div>
            <ConfirmDetail
              rows={legs.map(
                (l, i) =>
                  [
                    labelOf(l, i),
                    `${triggerSourceShort(l.triggerSource)} ${fmtPrice(l.triggerPrice, tick)} · ${fmtSize(l.quantity)} ${base}`,
                  ] as [string, string],
              )}
            />
            <div className='flex gap-2.5'>
              <button
                type='button'
                onClick={() => setConfirming(false)}
                disabled={pending}
                className='basis-24 rounded-lg border border-input py-2.5 text-muted-foreground text-sm disabled:opacity-60'
              >
                {t('positions-keep')}
              </button>
              <button
                type='button'
                disabled={pending}
                onClick={() =>
                  cancelGroup.mutate(
                    legs.map((l) => ({
                      exchange,
                      accountId: l.accountId,
                      symbol: l.symbol,
                      planOrderId: l.planOrderId,
                    })),
                    { onSuccess: () => setConfirming(false) },
                  )
                }
                className='flex-1 rounded-lg bg-destructive py-2.5 font-bold text-destructive-foreground text-sm hover:brightness-110 disabled:opacity-60'
              >
                {pending ? t('positions-canceling') : t('tpsl-cancel')}
              </button>
            </div>
          </div>
        </ModalSheet>
      )}
    </div>
  );
}

function PlatformCondGroupRow({
  legs,
  positionQty,
  tick,
  rowAmendOf,
}: {
  legs: ConditionalOrderView[];
  positionQty: number;
  tick: string | undefined;
  rowAmendOf: (legs: ConditionalOrderView[]) => RowAmend | undefined;
}) {
  const cancel = useCancelTriggerOrder();
  const [amending, setAmending] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const head = legs[0] as ConditionalOrderView;
  const userLegs = legs.filter((l) => !isBreakevenBackstop(l));
  const lineLeg = (l: ConditionalOrderView) =>
    isBreakevenBackstop(l) ? undefined : legOf(l.kind);
  const { quote } = parsePerpSymbol(head.symbol);
  const name = displaySymbol(head.symbol);
  const { label: dirLabel, className: dirColor } = directionCell(
    closeDirectionOf(head.positionSide),
  );
  const sourceShort = (l: ConditionalOrderView) => legSourceNames(l).short;
  const whole = userLegs.some((l) => l.baseQty)
    ? false
    : userLegs.some((l) => l.quantity === undefined)
      ? undefined
      : userLegs.every((l) => Number(l.quantity) >= 100);
  const kindLabel =
    userLegs.filter((l) => l.kind === 'tp').length > 1
      ? t('tpsl-staged-tp-sl')
      : userLegs.some((l) => l.trailing)
        ? t('tpsl-trailing-tp-sl')
        : t('tpsl-tp-sl');
  const sizeOf = (l: ConditionalOrderView): number | undefined => {
    if (!l.baseQty) return undefined;
    const q = platformLegQty(l, positionQty);
    return Number.isFinite(q) && q > 0 ? q : undefined;
  };
  const qtyOf = (l: ConditionalOrderView) => {
    if (isBreakevenBackstop(l)) return t('tpsl-breakeven-backstop-remaining');
    const q = sizeOf(l);
    if (q !== undefined) return fmtCellSize(String(q));
    return l.quantity ? `${l.quantity}%` : '—';
  };
  const statusOf = (l: ConditionalOrderView) =>
    l.status === 'pending'
      ? l.planRequestId
        ? t('perp-waiting-trigger')
        : t('perp-pending-activation')
      : l.status === 'triggered'
        ? t('perp-executing')
        : l.trailing && !l.trailingExtreme
          ? t('perp-waiting-activate')
          : t('tpsl-monitoring');
  const planNote = head.planOrder ? (
    <span className='flex min-w-0 items-center gap-1 text-[10px] text-muted-foreground'>
      {t('perp-trigger-order')}
      {triggerConditionNode(
        head.planOrder.triggerDirection === 'risesTo'
          ? true
          : head.planOrder.triggerDirection === 'fallsTo'
            ? false
            : undefined,
        head.planOrder.triggerPrice,
        tick,
        '',
      )}
      {head.planOrder.side
        ? head.planOrder.side === 'buy'
          ? t('order-buy')
          : t('order-sell')
        : null}
    </span>
  ) : null;
  const execOf = (l: ConditionalOrderView): ReactNode =>
    condExecutionNode(l.execution, parsePerpSymbol(l.symbol).quote);
  const trailingNote = (l: ConditionalOrderView): string | undefined => {
    if (!l.trailing) return undefined;
    const pct = l.trailing.callbackPct;
    const cb =
      pct !== undefined
        ? t('perp-pct-retracement', { pct })
        : t('perp-v0-retracement', {
            v0: fmtPrice(l.trailing.callbackAbs ?? '0', tick),
          });
    if (!l.trailingExtreme) {
      return t('perp-cb-activates-v1-floornote', {
        cb,
        v1: fmtPrice(l.trailing.activationPrice, tick),
        floorNote: l.trailing.hardStopPrice
          ? t('perp-hard-stop-v0', {
              v0: fmtPrice(l.trailing.hardStopPrice, tick),
            })
          : '',
      });
    }
    return t('perp-cb-peak-v1', {
      cb,
      v1: fmtPrice(l.trailingExtreme, tick),
    });
  };
  const backstopPriceText = (l: ConditionalOrderView) => {
    const armed = backstopArmedPrice(l.trigger?.price);
    return armed === undefined ? undefined : fmtPrice(armed, tick);
  };
  const platformHint = t('perp-monitored-fired-hoko-engine-conditional-order');
  const platformTag = (
    <Hint
      className='ml-1.5 rounded-sm bg-secondary px-1 py-px font-normal text-[10px] text-muted-foreground'
      text={platformHint}
    >
      {t('perp-hoko-monitored')}
    </Hint>
  );
  const actionable = legs.filter((l) => l.status !== 'triggered');
  const amendable = actionable.filter((l) => !isBreakevenBackstop(l));
  const amendRow = amending ? rowAmendOf(amendable) : undefined;
  const actions = (
    <>
      {amendable.length > 0 && (
        <button
          type='button'
          disabled={cancel.isPending}
          onClick={() => setAmending(true)}
          className='text-primary hover:brightness-110 disabled:opacity-40'
        >
          {t('option-amend')}
        </button>
      )}
      {actionable.length > 0 && (
        <button
          type='button'
          disabled={cancel.isPending}
          onClick={() =>
            actionable.length > 1
              ? setConfirming(true)
              : cancel.cancelPlatformSide(actionable[0]?.id ?? '')
          }
          className='text-destructive hover:brightness-110 disabled:opacity-40'
        >
          {t('positions-cancel')}
        </button>
      )}
    </>
  );
  const triggerLines = legs.map((l) => ({
    key: l.id,
    leg: lineLeg(l),
    value: isBreakevenBackstop(l) ? (
      <BackstopInline armedPriceText={backstopPriceText(l)} />
    ) : l.trailing ? (
      <Hint className='truncate' text={trailingNote(l)}>
        {trailingNote(l) ?? '—'}
      </Hint>
    ) : (
      <>
        {triggerConditionNode(
          l.trigger?.direction === 'risesTo'
            ? true
            : l.trigger?.direction === 'fallsTo'
              ? false
              : legTriggerUp(legOf(l.kind) ?? 'stopLoss', l.positionSide),
          l.trigger?.price,
          tick,
          sourceShort(l),
        )}
        <FloorTag leg={l} tick={tick} />
      </>
    ),
  }));

  return (
    <div className='border-border/60 border-b last:border-0'>
      <OrderCard
        name={
          <SymbolName
            name={name}
            pick={{ exchange: head.exchange, symbol: head.symbol }}
          />
        }
        meta={fmtOrderTime(head.createdAt)}
        chips={
          <>
            <CardChip tone='accent'>{kindLabel}</CardChip>
            <DirectionChip dir={closeDirectionOf(head.positionSide)} />
            {whole === undefined ? null : (
              <CardChip>
                {whole ? t('perp-whole-position') : t('perp-partial-position')}
              </CardChip>
            )}
            <CardChip hint={platformHint}>{t('perp-hoko-monitored')}</CardChip>
            <ExchangeTag
              exchange={head.exchange}
              simulated={head.simulated}
              className={CHIP_SIZE}
            />
          </>
        }
        actions={
          actionable.length > 0 ? (
            <>
              {amendable.length > 0 ? (
                <CardButton
                  onClick={() => setAmending(true)}
                  disabled={cancel.isPending}
                >
                  {t('option-amend')}
                </CardButton>
              ) : null}
              <CardButton
                onClick={() =>
                  actionable.length > 1
                    ? setConfirming(true)
                    : cancel.cancelPlatformSide(actionable[0]?.id ?? '')
                }
                disabled={cancel.isPending}
              >
                {t('positions-cancel')}
              </CardButton>
            </>
          ) : undefined
        }
      >
        <CardFields cols={3}>
          {legs.map((l, i) => {
            const leg = legOf(l.kind);
            return (
              <Fragment key={l.id}>
                {isBreakevenBackstop(l) ? (
                  <CardField
                    span={2}
                    label={<BackstopName />}
                    value={backstopStateText(backstopPriceText(l))}
                  />
                ) : l.trailing ? (
                  <CardField
                    span={2}
                    label={legFieldLabel(leg, 'trigger', i)}
                    value={trailingNote(l) ?? '—'}
                  />
                ) : (
                  <>
                    <CardField
                      label={legFieldLabel(leg, 'trigger', i)}
                      value={
                        l.trigger?.price ? (
                          <>
                            {sourceShort(l)}{' '}
                            {fmtCellPrice(l.trigger.price, tick)}
                            <FloorTag
                              leg={l}
                              tick={tick}
                              className='font-normal'
                            />
                          </>
                        ) : (
                          '—'
                        )
                      }
                    />
                    <CardField
                      label={legFieldLabel(leg, 'price', i)}
                      value={execOf(l)}
                    />
                  </>
                )}
                <CardField
                  label={t('perp-ratio-size')}
                  value={qtyOf(l)}
                  align='end'
                />
              </Fragment>
            );
          })}
        </CardFields>
      </OrderCard>

      <div
        className={cn(
          'group hidden items-stretch gap-2 px-3 py-2.5 font-mono text-xs md:grid',
          TPSL_OUTER_COLS,
        )}
      >
        <div
          className={cn(
            'grid items-center gap-2 group-hover:bg-secondary/40',
            TPSL_COLS,
          )}
        >
          <span className='flex min-w-0 flex-col gap-0.5'>
            <span className='flex min-w-0 items-center font-semibold'>
              <span className='truncate'>
                <SymbolName
                  name={name}
                  pick={{ exchange: head.exchange, symbol: head.symbol }}
                />
              </span>
              {platformTag}
            </span>
            <ExchangeTag
              exchange={head.exchange}
              simulated={head.simulated}
              className='self-start'
            />
            {planNote}
          </span>
          <span className='text-[11px] text-muted-foreground'>
            {fmtOrderTime(head.createdAt)}
          </span>
          <span className={dirColor}>{dirLabel}</span>
          <TpslScopeCell whole={whole} kind={kindLabel} />
          <span className='flex min-w-0 items-center gap-1.5'>
            <TpslLegCell lines={triggerLines} tint />
            {amendable.length > 0 ? (
              <AmendIconButton
                onAmend={() => setAmending(true)}
                actionable
                unconfirmed={undefined}
                label={t('tpsl-edit-tp-sl')}
              />
            ) : null}
          </span>
          <span className='flex min-w-0 items-center gap-1.5'>
            <TpslLegCell
              lines={legs.map((l) => ({
                key: l.id,
                leg: lineLeg(l),
                ...(l.execution ? {} : { empty: true }),
                value: execOf(l),
              }))}
              tint
            />
          </span>
          <span className='min-w-0'>
            <TpslLegCell
              lines={legs.map((l) => ({
                key: l.id,
                leg: lineLeg(l),
                value: qtyOf(l),
              }))}
            />
          </span>
          <span className='min-w-0'>
            <TpslLegCell
              lines={legs.map((l) => ({
                key: l.id,
                leg: lineLeg(l),
                ...(sizeOf(l) !== undefined &&
                l.trigger?.price &&
                !isBreakevenBackstop(l)
                  ? {}
                  : { empty: true }),
                value:
                  sizeOf(l) !== undefined &&
                  l.trigger?.price &&
                  !isBreakevenBackstop(l) ? (
                    withUnit(
                      fmtOrderValue(l.trigger.price, String(sizeOf(l))),
                      quote,
                    )
                  ) : (
                    <span className='text-faint'>—</span>
                  ),
              }))}
            />
          </span>
          <span className='min-w-0'>
            {legs.every((l) => statusOf(l) === statusOf(head)) ? (
              <span className='font-sans text-[11px] text-muted-foreground'>
                {statusOf(head)}
              </span>
            ) : (
              <TpslLegCell
                lines={legs.map((l) => ({
                  key: l.id,
                  leg: lineLeg(l),
                  value: (
                    <span className='font-sans text-[11px] text-muted-foreground'>
                      {statusOf(l)}
                    </span>
                  ),
                }))}
              />
            )}
          </span>
        </div>
        <span className='sticky right-0 z-20 -mr-3 flex items-center justify-end gap-2.5 bg-card py-2.5 pr-3 pl-2 font-sans text-[11px] group-hover:bg-row-hover'>
          {actions}
        </span>
      </div>

      {amending &&
        (amendRow ? (
          <PerpRowTpslAmendDialog
            position={amendRow.position}
            exchange={head.exchange}
            tick={tick}
            targets={amendRow.targets}
            onClose={() => setAmending(false)}
          />
        ) : (
          <AmendConditionalDialog
            items={amendable}
            onClose={() => setAmending(false)}
          />
        ))}
      {confirming && (
        <ModalSheet
          onClose={() => {
            if (!cancel.isPending) setConfirming(false);
          }}
          closable={!cancel.isPending}
          className='md:w-100'
        >
          <div className='flex flex-col gap-3 p-4 pb-[max(1rem,env(safe-area-inset-bottom))] md:pb-4'>
            <div className='font-semibold text-sm'>
              {t('perp-cancel-these-n-protective-legs', {
                n: actionable.length,
              })}
            </div>
            <div className='text-[11px] text-muted-foreground'>
              {t('perp-they-placed-together-one-order-canceling')}
            </div>
            <ConfirmDetail
              rows={actionable.map(
                (l) =>
                  [
                    isBreakevenBackstop(l)
                      ? t('tpsl-breakeven-backstop')
                      : legOf(l.kind)
                        ? legShort(legOf(l.kind) as 'takeProfit')
                        : l.kind,
                    isBreakevenBackstop(l)
                      ? backstopStateText(backstopPriceText(l))
                      : l.trailing
                        ? (trailingNote(l) ?? '—')
                        : `${sourceShort(l)} ${fmtPrice(l.trigger?.price ?? '0', tick)} · ${qtyOf(l)}`,
                  ] as [string, string],
              )}
            />
            <div className='flex gap-2.5'>
              <button
                type='button'
                onClick={() => setConfirming(false)}
                disabled={cancel.isPending}
                className='basis-24 rounded-lg border border-input py-2.5 text-muted-foreground text-sm disabled:opacity-60'
              >
                {t('positions-keep')}
              </button>
              <button
                type='button'
                disabled={cancel.isPending}
                onClick={() =>
                  cancel.cancelPlatformGroup(
                    actionable.map((l) => l.id),
                    { onSuccess: () => setConfirming(false) },
                  )
                }
                className='flex-1 rounded-lg bg-destructive py-2.5 font-bold text-destructive-foreground text-sm hover:brightness-110 disabled:opacity-60'
              >
                {cancel.isPending ? t('positions-canceling') : t('tpsl-cancel')}
              </button>
            </div>
          </div>
        </ModalSheet>
      )}
    </div>
  );
}

function ExchangeTpslRow({
  position: p,
  exchange,
  legs,
  tick,
}: {
  position: PerpPanelPosition;
  exchange: ExchangeId;
  legs: PerpPanelTpslLeg[];
  tick: string | undefined;
}) {
  const { base, quote } = parsePerpSymbol(p.ref.symbol);
  const cancel = useCancelPerpPositionTpsl();
  const [amending, setAmending] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const name = displaySymbol(p.ref.symbol);
  const first = legs[0] as PerpPanelTpslLeg;
  const orderId = first.orderId;
  const { label: dirLabel, className: dirColor } = directionCell(
    closeDirectionOf(p.side),
  );
  const quantity = legs.find((l) => l.quantity)?.quantity;
  const whole = quantity === undefined;
  const createdTs = legs.find((l) => l.createdTs)?.createdTs;
  const paused = legs.some((l) => l.paused);
  const legLabels = legs.map((l) => legShort(l.leg)).join(joinSep());
  const cancelBlocked = !canCancelAttachedPositionTpsl(exchange);

  const triggerLines = legs.map((l) => ({
    key: l.leg,
    leg: l.leg,
    value: triggerConditionNode(
      legTriggerUp(l.leg, p.side),
      l.triggerPrice,
      tick,
      triggerSourceShort(l.source),
    ),
  }));
  const priceLines = legs.map((l) => ({
    key: l.leg,
    leg: l.leg,
    value:
      l.execution === 'limit' && l.orderPrice ? (
        <>
          {fmtCellPrice(l.orderPrice, tick)}
          <span className='ml-1 text-faint'>{quote}</span>
        </>
      ) : (
        <span className='text-muted-foreground'>{t('order-market')}</span>
      ),
  }));
  const valueLines =
    quantity === undefined
      ? []
      : legs.map((l) => ({
          key: l.leg,
          leg: l.leg,
          value: withUnit(fmtOrderValue(l.triggerPrice, quantity), quote),
        }));
  const qtyCell = whole ? (
    <span className='text-muted-foreground'>{t('perp-whole-position')}</span>
  ) : (
    <>
      {fmtCellSize(quantity)}
      <span className='ml-1 text-faint'>{base}</span>
    </>
  );
  const valueCell = whole ? (
    <span className='text-muted-foreground'>{t('perp-whole-position')}</span>
  ) : (
    <TpslLegCell lines={valueLines} />
  );
  const pausedHint = t('perp-exchange-has-paused-protective-order-not');
  const exchangeHint = t('tpsl-protection-order-submitted-main-order-placed');
  const cancelBlockedHint = cancelBlocked
    ? t('tpsl-v0-does-not-allow-canceling-protection', {
        v0: exchangeName(exchange),
      })
    : undefined;
  const statusCell = paused ? (
    <Hint className='block text-warning' text={pausedHint}>
      {t('misc-paused')}
    </Hint>
  ) : (
    <span className='text-muted-foreground'>{t('perp-waiting')}</span>
  );
  const exchangeTag = (
    <Hint
      className='ml-1.5 rounded-sm bg-secondary px-1 py-px font-normal text-[10px] text-muted-foreground'
      text={exchangeHint}
    >
      {t('perp-exchange')}
    </Hint>
  );
  const pausedTag = paused ? (
    <Hint
      className='ml-1.5 rounded-sm bg-warning/15 px-1 py-px font-normal text-[10px] text-warning'
      text={pausedHint}
    >
      {t('misc-paused')}
    </Hint>
  ) : null;
  const amendIcon = (
    <AmendIconButton
      onAmend={() => setAmending(true)}
      actionable
      unconfirmed={undefined}
      label={t('tpsl-edit-tp-sl')}
    />
  );
  const actions = (
    <>
      <button
        type='button'
        disabled={cancel.isPending}
        onClick={() => setAmending(true)}
        className='text-primary hover:brightness-110 disabled:opacity-40'
      >
        {t('option-amend')}
      </button>
      {cancelBlockedHint ? (
        <Hint className='text-faint' text={cancelBlockedHint}>
          {t('tpsl-cannot-canceled-alone')}
        </Hint>
      ) : (
        <button
          type='button'
          disabled={cancel.isPending}
          onClick={() => setConfirming(true)}
          className='text-destructive hover:brightness-110 disabled:opacity-40'
        >
          {t('positions-cancel')}
        </button>
      )}
    </>
  );
  return (
    <div className='border-border/60 border-b last:border-0'>
      <OrderCard
        name={
          <SymbolName name={name} pick={{ exchange, symbol: p.ref.symbol }} />
        }
        meta={fmtOrderTime(createdTs ?? 0)}
        chips={
          <>
            <CardChip tone='accent'>{t('tpsl-tp-sl')}</CardChip>
            <DirectionChip dir={closeDirectionOf(p.side)} />
            <CardChip>
              {whole ? t('perp-whole-position') : t('perp-partial-position')}
            </CardChip>
            <MarginModeChip marginMode={p.marginMode} />
            <LeverageChip leverage={p.leverage} />
            <CardChip hint={exchangeHint}>{t('perp-exchange')}</CardChip>
            <ExchangeTag
              exchange={exchange}
              simulated={p.simulated}
              className={CHIP_SIZE}
            />
            {paused ? (
              <CardChip tone='warning' hint={pausedHint}>
                {t('misc-paused')}
              </CardChip>
            ) : null}
          </>
        }
        actions={
          <>
            <CardButton
              onClick={() => setAmending(true)}
              disabled={cancel.isPending}
            >
              {t('option-amend')}
            </CardButton>
            <CardButton
              onClick={() => setConfirming(true)}
              disabled={cancel.isPending}
              hint={cancelBlockedHint}
            >
              {t('positions-cancel')}
            </CardButton>
          </>
        }
      >
        <CardFields cols={3}>
          {legs.map((l, i) => (
            <Fragment key={l.leg}>
              <CardField
                label={legFieldLabel(l.leg, 'trigger', i)}
                value={
                  <>
                    {triggerSourceShort(l.source)}{' '}
                    {fmtCellPrice(l.triggerPrice, tick)}
                  </>
                }
              />
              <CardField
                label={legFieldLabel(l.leg, 'price', i)}
                value={priceLines[i]?.value}
              />
              {i > 0 ? (
                <span />
              ) : (
                <CardField
                  label={t('perp-order-size-base', { base })}
                  value={
                    whole ? t('perp-whole-position') : fmtCellSize(quantity)
                  }
                  align='end'
                />
              )}
            </Fragment>
          ))}
        </CardFields>
      </OrderCard>

      <div
        className={cn(
          'group hidden items-stretch gap-2 px-3 py-2.5 font-mono text-xs md:grid',
          TPSL_OUTER_COLS,
        )}
      >
        <div
          className={cn(
            'grid items-center gap-2 group-hover:bg-secondary/40',
            TPSL_COLS,
          )}
        >
          <span className='flex min-w-0 flex-col gap-0.5'>
            <span className='flex min-w-0 items-center font-semibold'>
              <span className='truncate'>
                <SymbolName
                  name={name}
                  pick={{ exchange, symbol: p.ref.symbol }}
                />
              </span>
              {exchangeTag}
              {pausedTag}
            </span>
            <span className='flex min-w-0 items-center gap-1.5'>
              <ExchangeTag
                exchange={exchange}
                simulated={p.simulated}
                className=''
              />
              <MarginModeBadge marginMode={p.marginMode} />
            </span>
          </span>
          <span className='text-[11px] text-muted-foreground'>
            {fmtOrderTime(createdTs ?? 0)}
          </span>
          <span className={dirColor}>{dirLabel}</span>
          <TpslScopeCell whole={whole} kind={t('tpsl-tp-sl')} />
          <span className='flex min-w-0 items-center gap-1.5'>
            <TpslLegCell lines={triggerLines} tint />
            {amendIcon}
          </span>
          <span className='flex min-w-0 items-center gap-1.5'>
            <TpslLegCell lines={priceLines} tint />
            {amendIcon}
          </span>
          <span className='truncate'>{qtyCell}</span>
          <span className='min-w-0 truncate'>{valueCell}</span>
          <span className='font-sans text-[11px]'>{statusCell}</span>
        </div>
        <span className='sticky right-0 z-20 -mr-3 flex items-center justify-end gap-2.5 bg-card py-2.5 pr-3 pl-2 font-sans text-[11px] group-hover:bg-row-hover'>
          {actions}
        </span>
      </div>

      {amending && (
        <PerpRowTpslAmendDialog
          position={p}
          exchange={exchange}
          tick={tick}
          targets={exchangeRowAmend(p, legs).targets}
          onClose={() => setAmending(false)}
        />
      )}
      {confirming && (
        <ModalSheet
          onClose={() => {
            if (!cancel.isPending) setConfirming(false);
          }}
          closable={!cancel.isPending}
          className='md:w-100'
        >
          <div className='flex flex-col gap-3 p-4 pb-[max(1rem,env(safe-area-inset-bottom))] md:pb-4'>
            <div className='font-semibold text-sm'>
              {t('perp-cancel-v0-order', { v0: legLabels })}
            </div>
            <div className='text-[11px] text-muted-foreground'>
              {legs.length > 1
                ? t('perp-both-legs-sit-one-exchange-order')
                : t('tpsl-canceling-takes-protection-off-immediately-leaving')}
            </div>
            <ConfirmDetail
              rows={[
                [t('order-contract'), name],
                [
                  t('perp-exchange'),
                  `${exchangeName(exchange)}${tradeEnvSuffix(p.simulated)}`,
                ],
                ...legs.map(
                  (l) =>
                    [
                      t('perp-v0-trigger-price', { v0: legShort(l.leg) }),
                      `${triggerSourceShort(l.source)} ${fmtPrice(l.triggerPrice, tick)}`,
                    ] as [string, string],
                ),
                [
                  t('perp-order-size-col'),
                  quantity
                    ? `${fmtSize(quantity)} ${base}`
                    : t('perp-whole-position'),
                ],
              ]}
            />
            <div className='flex gap-2.5'>
              <button
                type='button'
                onClick={() => setConfirming(false)}
                disabled={cancel.isPending}
                className='basis-24 rounded-lg border border-input py-2.5 text-muted-foreground text-sm disabled:opacity-60'
              >
                {t('positions-keep')}
              </button>
              <button
                type='button'
                disabled={cancel.isPending}
                onClick={() =>
                  cancel.mutate(
                    {
                      exchange,
                      accountId: p.accountId,
                      symbol: p.ref.symbol,
                      orderId,
                    },
                    { onSuccess: () => setConfirming(false) },
                  )
                }
                className='flex-1 rounded-lg bg-destructive py-2.5 font-bold text-destructive-foreground text-sm hover:brightness-110 disabled:opacity-60'
              >
                {cancel.isPending ? t('positions-canceling') : t('tpsl-cancel')}
              </button>
            </div>
          </div>
        </ModalSheet>
      )}
    </div>
  );
}

type PanelTab = 'orders' | 'positions' | 'orderHistory' | 'fillHistory';

export function PerpPositionsPanel({
  onPickInstrument,
  initialTab,
}: {
  onPickInstrument?: (exchange: ExchangeId, symbol: string) => void;
  initialTab?: PanelTab;
} = {}) {
  const [tab, setTab] = useState<PanelTab>(initialTab ?? 'orders');
  const [sub, setSub] = useState<OrderSubTab>('plain');
  const [closing, setClosing] = useState<Row<PerpPanelPosition> | null>(null);
  const [amending, setAmending] = useState<Row<ActivityOrder> | null>(null);
  const [tpslEditing, setTpslEditing] = useState<Row<ActivityOrder> | null>(
    null,
  );
  const [fillAttribution, setFillAttribution] =
    useState<FillAttribution>('hoko');

  const { positions, orders, planOrders, orderHistory, fillHistory } =
    usePerpActivity({
      fillAttribution,
      positionsFast: tab === 'positions',
    });
  useAccountPositionsStream(tab === 'positions');
  const platformTriggers = useActivityTriggerOrders('perp');
  const platformRows = platformTriggers.data?.platformSide ?? [];
  const exchangeBy = {
    plan: planOrders.rows.filter((r) => planOrderSubTab(r.item) === 'plan'),
    tpsl: planOrders.rows.filter((r) => planOrderSubTab(r.item) === 'tpsl'),
    trail: [] as typeof planOrders.rows,
  };
  const platformBy = {
    plan: platformRows.filter((o) => platformOrderSubTab(o) === 'plan'),
    tpsl: platformRows.filter((o) => platformOrderSubTab(o) === 'tpsl'),
    trail: platformRows.filter((o) => platformOrderSubTab(o) === 'trail'),
  };
  const platformTpslGroups = groupPlatformCondByOrder(platformBy.tpsl);
  const planTpslGroups = groupPlanTpslByOco(exchangeBy.tpsl);
  const positionItems = positions.rows.map((r) => r.item);
  const tpslOrders = positions.rows.flatMap(({ exchange, item: p }) =>
    groupPositionTpslByOrder(p.tpsl ?? []).map(({ orderId, legs }) => ({
      key: `pos:${exchange}:${p.ref.symbol}:${p.side}:${orderId}`,
      exchange,
      position: p,
      legs,
    })),
  );
  const tpslTotal =
    planTpslGroups.length + platformTpslGroups.length + tpslOrders.length;
  const triggerRows =
    sub === 'plain'
      ? 0
      : sub === 'tpsl'
        ? tpslTotal
        : exchangeBy[sub].length + platformBy[sub].length;
  const triggerEmpty =
    (planOrders.isPending && platformTriggers.isPending) || triggerRows === 0;
  const reverse = useReversePerpPosition();
  const visibleSymbols =
    tab === 'positions'
      ? positions.rows.map(({ exchange, item }) => ({
          exchange,
          symbol: item.ref.symbol,
        }))
      : tab === 'orders' && sub !== 'plain'
        ? [
            ...exchangeBy[sub].map(({ exchange, item }) => ({
              exchange,
              symbol: item.symbol,
            })),
            ...platformBy[sub].map((o) => ({
              exchange: o.exchange,
              symbol: o.symbol,
            })),
            ...(sub === 'tpsl'
              ? tpslOrders.map(({ exchange, position }) => ({
                  exchange,
                  symbol: position.ref.symbol,
                }))
              : []),
          ]
        : tab === 'fillHistory'
          ? fillHistory.rows.map(({ exchange, item }) => ({
              exchange,
              symbol: item.ref.symbol,
            }))
          : (tab === 'orders' ? orders : orderHistory).rows.map(
              ({ exchange, item }) => ({ exchange, symbol: item.ref.symbol }),
            );
  const tickOf = usePerpTickSizes(visibleSymbols);

  const subTabs: { key: OrderSubTab; label: string }[] = [
    {
      key: 'plain',
      label: t('perp-limit-market-length', { length: orders.rows.length }),
    },
    {
      key: 'plan',
      label: t('perp-trigger-orders-length', {
        length: exchangeBy.plan.length + platformBy.plan.length,
      }),
    },
    {
      key: 'tpsl',
      label: t('perp-tp-sl-length', { length: tpslTotal }),
    },
    {
      key: 'trail',
      label: t('perp-trailing-orders-length', {
        length: platformBy.trail.length,
      }),
    },
  ];
  const tabs = [
    {
      key: 'orders' as const,
      label: t('perp-open-orders-length', {
        length:
          orders.rows.length +
          planOrders.rows.length +
          platformBy.plan.length +
          platformTpslGroups.length +
          platformBy.trail.length +
          tpslOrders.length,
      }),
    },
    {
      key: 'positions' as const,
      label: t('perp-positions-length', { length: positions.rows.length }),
    },
    { key: 'orderHistory' as const, label: t('positions-order-history') },
    { key: 'fillHistory' as const, label: t('positions-trade-history') },
  ];

  const active =
    tab === 'positions'
      ? positions
      : tab === 'orderHistory'
        ? orderHistory
        : tab === 'fillHistory'
          ? fillHistory
          : sub === 'plain'
            ? orders
            : planOrders;

  const { sync, exhausted: syncExhausted } = usePerpAutoSync(active.stale);

  return (
    <PickInstrumentContext.Provider value={onPickInstrument}>
      <div className='overflow-hidden rounded-lg border border-input bg-card'>
        <div className='flex items-center gap-3 border-input border-b px-3'>
          <TabScrollX
            className='min-w-0 flex-1'
            trackClassName='flex items-center gap-4'
          >
            {tabs.map((item) => (
              <button
                key={item.key}
                type='button'
                onClick={() => setTab(item.key)}
                className={cn(
                  'tap-h shrink-0 whitespace-nowrap border-b-2 py-2.5 text-[13px] transition-colors',
                  tab === item.key
                    ? 'border-primary font-semibold text-foreground'
                    : 'border-transparent text-muted-foreground hover:text-foreground',
                )}
              >
                {item.label}
              </button>
            ))}
          </TabScrollX>
          <span className='flex shrink-0 items-center gap-2 text-[11px] text-faint'>
            <SyncCountdown
              className='max-sm:hidden'
              syncedAt={active.syncedAt}
              syncing={sync.isPending}
            />
            <button
              type='button'
              onClick={() => sync.mutate()}
              disabled={sync.isPending}
              className='tap-h text-primary hover:brightness-110 disabled:opacity-40'
            >
              {sync.isPending ? t('perp-syncing') : t('perp-sync')}
            </button>
          </span>
        </div>

        <StaleBar
          show={syncExhausted}
          syncedAt={active.syncedAt}
          onSync={() => sync.mutate()}
          syncing={sync.isPending}
        />

        {tab === 'orders' && (
          <TabScrollX
            className='border-input border-b px-3 py-2'
            trackClassName='flex gap-1 text-[11px]'
          >
            {subTabs.map((item) => (
              <button
                key={item.key}
                type='button'
                onClick={() => setSub(item.key)}
                className={cn(
                  'pointer-coarse:min-h-7 shrink-0 whitespace-nowrap rounded-md px-2.5 py-1 transition-colors',
                  sub === item.key
                    ? 'bg-secondary font-semibold text-foreground'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {item.label}
              </button>
            ))}
          </TabScrollX>
        )}

        {tab === 'orders' && sub === 'plain' ? (
          <>
            <ErrorBars errors={orders.errors} />
            <ScrollXHints
              actionWidth={ACTIVE_ORDER_ACTION_W}
              empty={orders.isPending || orders.rows.length === 0}
            >
              <div className='md:min-w-[1580px]'>
                <div
                  data-scroll-header
                  className={cn(
                    'hidden gap-2 border-input border-b px-3 py-2 text-[11px] text-faint md:grid',
                    ACTIVE_ORDER_OUTER_COLS,
                  )}
                >
                  <div
                    className={cn(
                      'grid items-center gap-2',
                      ACTIVE_ORDER_CONTENT_COLS,
                    )}
                  >
                    <span>{t('misc-instrument')}</span>
                    <span>{t('option-placed')}</span>
                    <span>{t('option-side')}</span>
                    <span>{t('order-order-type')}</span>
                    <span>{t('order-order-price')}</span>
                    <span>{t('perp-filled-size-order-size')}</span>
                    <span>{t('perp-filled-value-order-value')}</span>
                    <span>{t('perp-tp-sl-trigger-price')}</span>
                    <span>{t('perp-tp-sl-order-price')}</span>
                    <span>{t('order-reduce-only')}</span>
                    <span>{t('option-status-id')}</span>
                  </div>
                  <ActionHeader
                    sticky={!orders.isPending && orders.rows.length > 0}
                  />
                </div>
                {orders.isPending ? (
                  <Empty text={t('shell-loading')} />
                ) : orders.rows.length === 0 ? (
                  <Empty
                    text={emptyText(
                      t('positions-no-orders-flight'),
                      orders.errors,
                    )}
                  />
                ) : (
                  orders.rows.map(({ exchange, item: o }) => {
                    const badge = orderLeverageBadge(
                      o,
                      matchOrderPosition(o, exchange, positions.rows),
                    );
                    return (
                      <ActiveOrderRow
                        key={o.localOrderId}
                        order={o}
                        exchange={exchange}
                        simulated={o.simulated}
                        tick={tickOf(exchange, o.ref.symbol)}
                        {...badge}
                        onAmend={() => setAmending({ exchange, item: o })}
                        onTpsl={() => setTpslEditing({ exchange, item: o })}
                      />
                    );
                  })
                )}
              </div>
            </ScrollXHints>
            <LoadMore
              hasMore={orders.hasMore}
              loading={orders.isLoadingMore}
              onLoad={orders.loadMore}
            />
          </>
        ) : tab === 'orders' && sub !== 'plain' ? (
          <>
            <ErrorBars errors={planOrders.errors} />
            {platformTriggers.data?.truncated && (
              <div className='border-warning/30 border-b bg-warning/8 px-3 py-2 text-[11px] text-warning'>
                {t('positions-too-many-conditional-orders-list-showing')}
              </div>
            )}
            <TriggerTableShell sub={sub} empty={triggerEmpty}>
              {sub === 'plan' ? (
                <div
                  data-scroll-header
                  className={cn(
                    'hidden gap-2 border-input border-b px-3 py-2 text-[11px] text-faint md:grid',
                    PLAN_ORDER_OUTER_COLS,
                  )}
                >
                  <div
                    className={cn('grid items-center gap-2', PLAN_ORDER_COLS)}
                  >
                    <span>{t('misc-instrument')}</span>
                    <span>{t('option-placed')}</span>
                    <span>{t('option-side')}</span>
                    <span>{t('perp-trigger-price')}</span>
                    <span>{t('perp-order-price-after-trigger')}</span>
                    <span>{t('perp-order-size-col')}</span>
                    <span>{t('perp-order-value')}</span>
                    <span>{t('perp-tp-sl-trigger-price')}</span>
                    <span>{t('option-status-id')}</span>
                  </div>
                  <ActionHeader sticky={!triggerEmpty} />
                </div>
              ) : sub === 'tpsl' ? (
                <div
                  data-scroll-header
                  className={cn(
                    'hidden gap-2 border-input border-b px-3 py-2 text-[11px] text-faint md:grid',
                    TPSL_OUTER_COLS,
                  )}
                >
                  <div className={cn('grid items-center gap-2', TPSL_COLS)}>
                    <span>{t('misc-instrument')}</span>
                    <span>{t('option-placed')}</span>
                    <span>{t('perp-order-side')}</span>
                    <span>{t('order-order-type')}</span>
                    <span>{t('option-trigger')}</span>
                    <span>{t('tpsl-order-price')}</span>
                    <span>{t('perp-order-size-col')}</span>
                    <span>{t('perp-order-value')}</span>
                    <span>{t('perp-status')}</span>
                  </div>
                  <ActionHeader sticky={!triggerEmpty} />
                </div>
              ) : (
                <div
                  data-scroll-header
                  className={cn(
                    'hidden gap-2 border-input border-b px-3 py-2 text-[11px] text-faint md:grid',
                    PLAN_ORDER_OUTER_COLS,
                  )}
                >
                  <div className={cn('grid items-center gap-2', TRAIL_COLS)}>
                    <span>{t('misc-instrument')}</span>
                    <span>{t('option-placed')}</span>
                    <span>{t('perp-order-side')}</span>
                    <span>{t('perp-trail-offset')}</span>
                    <span>{t('tpsl-order-price')}</span>
                    <span>{t('perp-trigger-price')}</span>
                    <span>{t('order-quantity')}</span>
                    <span>{t('order-reduce-only')}</span>
                    <span>{t('tpsl-tp-sl')}</span>
                    <span>{t('order-status')}</span>
                  </div>
                  <ActionHeader sticky={!triggerEmpty} />
                </div>
              )}
              {planOrders.isPending && platformTriggers.isPending ? (
                <Empty text={t('shell-loading')} />
              ) : triggerRows === 0 ? (
                <Empty
                  text={emptyText(
                    sub === 'plan'
                      ? t('perp-no-trigger-orders')
                      : sub === 'tpsl'
                        ? t('perp-no-tp-sl-orders')
                        : t('perp-no-trailing-orders'),
                    planOrders.errors,
                  )}
                />
              ) : (
                <>
                  {sub === 'tpsl'
                    ? planTpslGroups.map((g) => (
                        <PlanTpslGroupRow
                          key={`pl-${g.key}`}
                          legs={g.legs}
                          rowAmend={planRowAmend(positionItems, g.legs)}
                          exchange={g.exchange}
                          tick={tickOf(
                            g.exchange,
                            (g.legs[0] as PerpPlanOrder).symbol,
                          )}
                        />
                      ))
                    : exchangeBy[sub].map(({ exchange, item: o }) => (
                        <PlanOrderRow
                          key={`${exchange}-${o.planOrderId}`}
                          order={o}
                          exchange={exchange}
                          simulated={o.simulated}
                          tick={tickOf(exchange, o.symbol)}
                        />
                      ))}
                  {sub === 'tpsl'
                    ? platformTpslGroups.map((g) => (
                        <PlatformCondGroupRow
                          key={`pf-${g.key}`}
                          legs={g.legs}
                          positionQty={platformLegsPositionQty(
                            positionItems,
                            g.legs,
                          )}
                          rowAmendOf={(legs) =>
                            platformRowAmend(positionItems, legs)
                          }
                          tick={tickOf(
                            (g.legs[0] as ConditionalOrderView).exchange,
                            (g.legs[0] as ConditionalOrderView).symbol,
                          )}
                        />
                      ))
                    : platformBy[sub].map((o) => (
                        <PlatformCondRow
                          key={`pf-${o.id}`}
                          item={o}
                          tick={tickOf(o.exchange, o.symbol)}
                          layout={sub === 'plan' ? 'plan' : 'trail'}
                        />
                      ))}
                  {sub === 'tpsl' &&
                    tpslOrders.map((row) => (
                      <ExchangeTpslRow
                        key={row.key}
                        position={row.position}
                        exchange={row.exchange}
                        legs={row.legs}
                        tick={tickOf(row.exchange, row.position.ref.symbol)}
                      />
                    ))}
                </>
              )}
            </TriggerTableShell>
            <LoadMore
              hasMore={planOrders.hasMore}
              loading={planOrders.isLoadingMore}
              onLoad={planOrders.loadMore}
            />
          </>
        ) : tab === 'positions' ? (
          <>
            <ErrorBars errors={positions.errors} />
            <ScrollXHints
              actionWidth={POSITION_ACTION_W}
              empty={positions.isPending || positions.rows.length === 0}
            >
              <div className={POSITION_MIN_W}>
                <div
                  data-scroll-header
                  className={cn(
                    'hidden gap-2 border-input border-b px-3 py-2 text-[11px] text-faint md:grid',
                    POSITION_OUTER_COLS,
                  )}
                >
                  <div
                    className={cn(
                      'grid items-center gap-2',
                      POSITION_CONTENT_COLS,
                    )}
                  >
                    <span>{t('misc-instrument')}</span>
                    <span>{t('positions-position-size')}</span>
                    <span>
                      <LabelHint text={ENTRY_PRICE_HINT}>
                        {t('perp-avg-entry-price')}
                      </LabelHint>
                      {' | '}
                      <LabelHint text={MARK_PRICE_HINT}>
                        {t('perp-mark-price-merged-header')}
                      </LabelHint>
                    </span>
                    <span>
                      <LabelHint text={LIQ_PRICE_HINT}>
                        {t('perp-estimated-liquidation-price')}
                      </LabelHint>
                    </span>
                    <span>
                      <LabelHint text={MARGIN_HINT}>
                        {t('perp-margin')}
                      </LabelHint>
                    </span>
                    <span>{t('perp-unrealized-pnl-roe')}</span>
                    <span>{t('positions-realized-pnl')}</span>
                  </div>
                  <ActionHeader
                    sticky={!positions.isPending && positions.rows.length > 0}
                  />
                </div>
                {positions.isPending ? (
                  <Empty text={t('shell-loading')} />
                ) : positions.rows.length === 0 ? (
                  <Empty
                    text={emptyText(
                      t('perp-no-open-perp-positions'),
                      positions.errors,
                    )}
                  />
                ) : (
                  positions.rows.map(({ exchange, item: p }) => (
                    <PositionRow
                      key={positionRowKey(exchange, p)}
                      position={p}
                      exchange={exchange}
                      simulated={p.simulated}
                      tick={tickOf(exchange, p.ref.symbol)}
                      onClose={() => setClosing({ exchange, item: p })}
                      onReverse={({ onSuccess }) =>
                        reverse.mutate(reverseRequestOf(p, exchange), {
                          onSuccess,
                        })
                      }
                      reversing={
                        reverse.isPending &&
                        reverse.variables?.exchange === exchange &&
                        reverse.variables?.symbol === p.ref.symbol
                      }
                      stale={positions.stale}
                      onGoConditional={() => {
                        setTab('orders');
                        setSub('tpsl');
                      }}
                    />
                  ))
                )}
              </div>
            </ScrollXHints>
          </>
        ) : tab === 'orderHistory' ? (
          <>
            <ErrorBars errors={orderHistory.errors} />
            <PageSizeBar
              left={<OrderHistoryScopeNote />}
              pageSize={orderHistory.rows.length > 0}
            />
            <div
              className={cn(
                'hidden gap-2 border-input border-b px-3 py-2 text-[11px] text-faint md:grid',
                ORDER_COLS,
              )}
            >
              <span>{t('misc-instrument')}</span>
              <span className='text-right'>{t('order-side')}</span>
              <span className='text-right'>{t('positions-type')}</span>
              <span className='text-right'>{t('order-order-price')}</span>
              <span className='text-right'>{t('order-quantity')}</span>
              <span className='text-right'>{t('perp-filled-done')}</span>
              <span className='text-right'>{t('order-filled-at')}</span>
              <span className='text-right'>{t('order-status')}</span>
            </div>
            {orderHistory.isPending ? (
              <Empty text={t('shell-loading')} />
            ) : orderHistory.rows.length === 0 ? (
              <Empty
                text={emptyText(
                  t('positions-no-order-history'),
                  orderHistory.errors,
                )}
              />
            ) : (
              orderHistory.rows.map(({ exchange, item: o }) => (
                <OrderRow
                  key={o.localOrderId}
                  order={o}
                  exchange={exchange}
                  simulated={o.simulated}
                  tick={tickOf(exchange, o.ref.symbol)}
                />
              ))
            )}
            <LoadMore
              hasMore={orderHistory.hasMore}
              loading={orderHistory.isLoadingMore}
              onLoad={orderHistory.loadMore}
            />
          </>
        ) : (
          <>
            <ErrorBars errors={fillHistory.errors} />
            <PageSizeBar
              left={
                <FillAttributionToggle
                  value={fillAttribution}
                  onChange={setFillAttribution}
                />
              }
              pageSize={fillHistory.rows.length > 0}
            />
            <div
              className={cn(
                'hidden gap-2 border-input border-b px-3 py-2 text-[11px] text-faint md:grid',
                FILL_COLS,
              )}
            >
              <span>{t('misc-instrument')}</span>
              <span className='text-right'>{t('order-side')}</span>
              <span className='text-right'>{t('order-fill-price')}</span>
              <span className='text-right'>{t('order-quantity')}</span>
              <span className='text-right'>{t('order-fee')}</span>
              <span className='text-right'>{t('perp-time')}</span>
            </div>
            {fillHistory.isPending ? (
              <Empty text={t('shell-loading')} />
            ) : fillHistory.rows.length === 0 ? (
              <Empty
                text={emptyText(
                  t('positions-no-trade-history'),
                  fillHistory.errors,
                )}
              />
            ) : (
              fillHistory.rows.map(({ exchange, item: f }) => (
                <FillRow
                  key={`${exchange}-${f.fillId}`}
                  fill={f}
                  exchange={exchange}
                  simulated={f.simulated}
                  tick={tickOf(exchange, f.ref.symbol)}
                />
              ))
            )}
            <LoadMore
              hasMore={fillHistory.hasMore}
              loading={fillHistory.isLoadingMore}
              onLoad={fillHistory.loadMore}
            />
          </>
        )}

        {closing ? (
          <ClosePerpPositionDialog
            position={closing.item}
            exchange={closing.exchange}
            simulated={closing.item.simulated}
            onClose={() => setClosing(null)}
          />
        ) : null}
        {amending ? (
          <AmendOrderDialog
            order={amending.item}
            exchange={amending.exchange}
            onClose={() => setAmending(null)}
          />
        ) : null}
        {tpslEditing ? (
          <PerpOrderTpslDialog
            order={
              orders.rows.find(
                (r) => r.item.localOrderId === tpslEditing.item.localOrderId,
              )?.item ?? tpslEditing.item
            }
            exchange={tpslEditing.exchange}
            tick={tickOf(tpslEditing.exchange, tpslEditing.item.ref.symbol)}
            leverage={
              orderLeverageBadge(
                tpslEditing.item,
                matchOrderPosition(
                  tpslEditing.item,
                  tpslEditing.exchange,
                  positions.rows,
                ),
              ).leverage
            }
            onClose={() => setTpslEditing(null)}
          />
        ) : null}
      </div>
    </PickInstrumentContext.Provider>
  );
}
