import type {
  ExchangeId,
  OrderBook,
  PerpMarginMode,
  PerpPlanTriggerSource,
  PerpTimeInForce,
  Position,
} from '@hoko/schemas';
import {
  displaySymbol,
  estimatePerpRisk,
  PERP_MAX_TTL_MINUTES,
} from '@hoko/schemas';
import {
  cn,
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@hoko/ui';
import { Info, SlidersHorizontal } from 'lucide-react';
import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { toast } from 'react-toastify';
import { ConfirmDetail } from '@/components/confirm-detail';
import { DisabledHint, HoverHint } from '@/components/hint';
import { ModalSheet } from '@/components/modal-sheet';
import { breadcrumbState } from '@/components/page-breadcrumb';
import { AccountModeGate } from '@/components/perp-account-mode-gate';
import {
  PerpLeverageDialog,
  type PerpLeverageSides,
} from '@/components/perp-leverage-dialog';
import {
  PerpTradeSettingsButton,
  PerpTradeSettingsDialog,
} from '@/components/perp-trade-settings';
import { PlanOrderNoticeDialog } from '@/components/plan-order-notice-dialog';
import { InfoTip, Row } from '@/components/stat-row';
import {
  type PerpAdhocState,
  PerpAdhocTpslDialog,
} from '@/components/tpsl/perp-adhoc-tpsl-dialog';
import { TemplateSelectBody } from '@/components/tpsl/template-select-body';
import { TpslTemplateDetailSheet } from '@/components/tpsl-template-detail';
import {
  orderNoteConfirmRow,
  TradeNoteOrderEntry,
  useOrderNoteDraft,
} from '@/components/trade-note/order-entry';
import { useDebounced } from '@/hooks/use-debounced';
import { t } from '@/i18n';
import { tNodes } from '@/i18n/trans';
import { useNeedsConfirm } from '@/lib/confirm-prefs';
import { useExchangeAccounts } from '@/lib/exchange-accounts';
import { exchangeName } from '@/lib/exchanges';
import { floorToStep, snapToStep } from '@/lib/grid';
import { useLossFeeRate } from '@/lib/loss-fee-rate';
import {
  PERP_BBO_REFS,
  type PerpBboRef,
  resolveBboPrice,
} from '@/lib/perp-bbo';
import {
  decStr,
  fmtCcyAmount,
  fmtSignedUsd,
  fmtSize,
  parsePerpSymbol,
  planTriggerPriceStr,
} from '@/lib/perp-format';
import {
  lossLegsBlockText,
  lossMoveText,
  lossSideOutline,
  lossTpslRows,
  orderStopPlan,
} from '@/lib/perp-loss-sizing';
import {
  perpAvailableMargin,
  perpMaxOpenQty,
  planMaxOpen,
} from '@/lib/perp-max-open';
import {
  perpOrderBaseQty,
  perpOrderQty,
  perpOrderQtyDiffersBySide,
  perpOrderQtyShared,
  perpOrderQtyTruncated,
  sharedPerpLeverage,
} from '@/lib/perp-order-qty';
import {
  isDeterministicPerpReject,
  PERP_PLAN_PLATFORM_TPSL_HINT,
  perpPlanLossLegsCarrier,
  perpPlanTemplateCarrier,
  perpPlanTriggerSourceLabel,
  perpReadErrorText,
  perpTemplateUnusableReason,
  useClosePerpPosition,
  usePerpAccount,
  usePerpIdempotencyKey,
  usePerpInstrument,
  usePerpLeverageInfo,
  usePerpMaxOpen,
  usePerpPositions,
  usePlacePerpOrder,
  usePlacePerpPlanOrder,
} from '@/lib/perp-orders';
import { toastPerpPlaced } from '@/lib/perp-place-toast';
import {
  perpPreviewAnchor,
  perpTpslPreviewAnchor,
} from '@/lib/perp-preview-anchor';
import {
  availablePerpQtyUnits,
  fromPerpBaseQty,
  isPerpMoneyUnit,
  isTradFiUnderlying,
  type PerpQtyUnit,
  perpCloseQtyForPercent,
  perpQtyInputRe,
  perpQtyUnitDecimals,
  perpQtyUnitHint,
  perpQtyUnitLabel,
  perpQtyUnitValue,
  toPerpBaseQty,
} from '@/lib/perp-qty-unit';
import { positionRowKey } from '@/lib/position-row-key';
import { decimalsOf, fmtPrice } from '@/lib/price-format';
import { confirmTpslRows, describeTemplate } from '@/lib/tpsl-summary';
import {
  perpSubLotStages,
  TEMPLATE_ADHOC_ID,
  TEMPLATE_MANAGE_ID,
  useCreatePerpAdhocTemplate,
  useTpslTemplates,
} from '@/lib/tpsl-templates';
import { useTradeAccountId } from '@/lib/trade-account';
import { tradeEnvSuffix } from '@/lib/trade-env-label';
import { useDraftRisk } from '@/lib/trade-prefs';
import { TTL_INPUT_RE, type TtlUnit, ttlToMinutes } from '@/lib/ttl';
import { usePublishQuickTradeForm } from '@/lib/vela/quick-trade-bridge';
import { tradeNoteDraftKey } from '@/stores/trade-note-drafts';

function ReadError({
  code,
  exchange,
}: {
  code: string;
  exchange: ExchangeId | undefined;
}) {
  if (code !== 'no_exchange_account' || exchange === undefined)
    return <>{perpReadErrorText(code)}</>;
  return (
    <>
      {tNodes('perp-please-v0-continue', {
        v0: (
          <Link
            to={`/api-binding?exchange=${encodeURIComponent(exchangeName(exchange))}`}
            className='underline underline-offset-2 hover:brightness-115'
          >
            {t('shell-connect-exchange-api')}
          </Link>
        ),
      })}
    </>
  );
}

function TradePermissionGate({
  exchange,
}: {
  exchange: ExchangeId | undefined;
}) {
  return (
    <div className='mx-2 mt-2 flex flex-col gap-1.5 rounded-md border border-warning/40 bg-warning/8 p-2.5'>
      <div className='text-[11px] text-warning leading-snug'>
        {t('perp-connected-api-key-has-no-trade')}
      </div>
      <div className='text-[10px] text-muted-foreground leading-snug'>
        {tNodes('perp-turn-trade-permission-key-exchange-come', {
          v0: (
            <Link
              to='/'
              className='underline underline-offset-2 hover:brightness-115'
            >
              {t('shell-dashboard')}
            </Link>
          ),
          v1:
            exchange === undefined ? (
              t('exchange-reconnect-action')
            ) : (
              <Link
                to={`/api-binding?exchange=${encodeURIComponent(exchangeName(exchange))}`}
                className='underline underline-offset-2 hover:brightness-115'
              >
                {t('exchange-reconnect-action')}
              </Link>
            ),
        })}
      </div>
    </div>
  );
}

const DEFAULT_LEVERAGE = 10;
const QTY_PERCENTS = [25, 50, 75, 100];

type OrderKind = 'limit' | 'market' | 'advanced' | 'plan';

const ORDER_KINDS: { value: OrderKind; label: string; hint: string }[] = [
  {
    value: 'limit',
    label: t('perp-limit-order'),
    hint: t('perp-order-which-executed-when-price-reaches'),
  },
  {
    value: 'market',
    label: t('perp-market-order'),
    hint: t('perp-after-placing-order-through-flash-open'),
  },
  {
    value: 'advanced',
    label: t('order-advanced-limit'),
    hint: t('perp-set-rules-limit-orders-three-advanced'),
  },
  {
    value: 'plan',
    label: t('order-trigger-order'),
    hint: t('perp-trigger-orders-activated-when-market-price'),
  },
];

const TIF_OPTIONS: {
  value: Exclude<PerpTimeInForce, 'gtc'>;
  label: string;
  hint: string;
}[] = [
  {
    value: 'postOnly',
    label: t('perp-post-only'),
    hint: t('perp-ensures-limit-order-not-match-pre'),
  },
  {
    value: 'ioc',
    label: t('perp-immediate-cancel-ioc'),
    hint: t('perp-ioc-immediate-cancel-orders-which-all'),
  },
  {
    value: 'fok',
    label: t('perp-fill-kill-fok'),
    hint: t('perp-fok-fill-kill-orders-must-executed'),
  },
];

function InlineInfo({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false);
  const [clipped, setClipped] = useState(false);
  const measure = useCallback((el: HTMLParagraphElement | null) => {
    if (el) setClipped(el.scrollHeight - el.clientHeight > 1);
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the dependency is text itself; its value isn't read
  useEffect(() => setExpanded(false), [text]);
  if (!text) return null;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* biome-ignore lint/a11y/useSemanticElements: the outside is already a <button> (Radix trigger); a second can't nest */}
        {/* biome-ignore lint/a11y/useKeyWithClickEvents: the keyboard path is the dropdown itself, see above */}
        <span
          role='button'
          tabIndex={-1}
          aria-label={t('order-about-field')}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          className='-my-1.5 shrink-0 cursor-help px-0.5 py-1.5 text-faint hover:text-foreground'
        >
          <Info size={12} />
        </span>
      </TooltipTrigger>
      <TooltipContent
        side='bottom'
        align='start'
        className='pointer-events-auto max-w-72 leading-relaxed'
      >
        <p ref={measure} className={cn(!expanded && 'line-clamp-3')}>
          {text}
        </p>
        {clipped && !expanded ? (
          <button
            type='button'
            onPointerDown={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setExpanded(true);
            }}
            onClick={() => setExpanded(true)}
            className='mt-1 text-primary hover:underline'
          >
            {t('perp-read-more')}
          </button>
        ) : null}
      </TooltipContent>
    </Tooltip>
  );
}

const PLAN_INDEX_TRIGGER_EXCHANGES: ExchangeId[] = ['okx', 'bitget'];

type PerpPriceMode = 'last' | 'bbo';

const BBO_REF_LABEL: Record<PerpBboRef, string> = {
  opponent1: t('perp-counterparty-1'),
  opponent5: t('perp-counterparty-5'),
  queue1: t('perp-queue-1'),
  queue5: t('perp-queue-5'),
};

const PRICE_MODE_HINT: Record<PerpPriceMode, string> = {
  last: t('perp-box-prefilled-last-traded-price-keeps'),
  bbo: t('perp-bbo-best-bid-offer-fills-limit'),
};

const NO_ACCOUNT_REASON = t('perp-no-tradable-account-connected');

const NO_TRADE_PERMISSION_REASON = t('perp-api-key-has-no-trade-permission');

function Field({
  label,
  value,
  onChange,
  unit,
  placeholder,
  action,
  prefix,
  suffix,
  control,
  hint,
  error,
  inputRef,
  inputClassName,
  cursorToEndOnFocus,
  inputTip,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  unit?: string;
  placeholder?: string;
  error?: string;
  hint?: React.ReactNode;
  action?: React.ReactNode;
  prefix?: React.ReactNode;
  suffix?: string;
  control?: React.ReactNode;
  inputRef?: React.Ref<HTMLInputElement>;
  inputClassName?: string;
  cursorToEndOnFocus?: boolean;
  inputTip?: React.ReactNode;
}) {
  const id = useId();
  const box = (
    <input
      id={id}
      ref={inputRef}
      inputMode='decimal'
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onFocus={
        cursorToEndOnFocus
          ? (e) => {
              const el = e.currentTarget;
              requestAnimationFrame(() => {
                const len = el.value.length;
                el.setSelectionRange(len, len);
              });
            }
          : undefined
      }
      placeholder={placeholder}
      aria-label={label}
      aria-invalid={error ? true : undefined}
      className={cn(
        'w-full min-w-0 bg-transparent font-mono text-[13px] outline-none placeholder:text-faint',
        inputClassName,
      )}
    />
  );
  const input = <HoverHint text={inputTip}>{box}</HoverHint>;
  const message = error ? (
    <div className='text-[10px] text-destructive leading-snug'>{error}</div>
  ) : hint ? (
    <div className='text-[10px] text-faint leading-snug'>{hint}</div>
  ) : null;
  const frame = error
    ? 'border-destructive'
    : 'border-input focus-within:border-primary';
  const row = (
    <>
      {prefix}
      {control ?? input}
      {suffix ? (
        <span className='shrink-0 text-[11px] text-muted-foreground'>
          {suffix}
        </span>
      ) : null}
      {action}
    </>
  );

  if (prefix !== undefined || suffix !== undefined || control !== undefined) {
    return (
      <div className='flex flex-col gap-1'>
        <div
          className={cn(
            'flex items-center gap-1.5 rounded-md border bg-background px-2.5 py-1.5',
            frame,
          )}
        >
          {row}
        </div>
        {message}
      </div>
    );
  }

  return (
    <div className='flex flex-col gap-1'>
      <label
        htmlFor={id}
        className={cn(
          'block rounded-md border bg-background px-2.5 py-1.5',
          frame,
        )}
      >
        <span className='flex items-center justify-between text-[10px] text-faint'>
          <span>{label}</span>
          {unit ? <span>{unit}</span> : null}
        </span>
        <span className='flex items-center gap-1'>
          {input}
          {action}
        </span>
      </label>
      {message}
    </div>
  );
}

function ClosePane({
  exchange,
  symbol,
  base,
  markPrice,
  blockedReason,
}: {
  exchange: ExchangeId | undefined;
  symbol: string;
  base: string;
  markPrice: number;
  blockedReason?: string;
}) {
  const positionsQ = usePerpPositions(exchange);
  const held = (positionsQ.data?.positions ?? []).filter(
    (p) => p.ref.symbol === symbol,
  );

  if (positionsQ.isPending) {
    return (
      <div className='px-3 py-8 text-center text-muted-foreground text-xs'>
        {t('perp-loading-positions')}
      </div>
    );
  }
  if (positionsQ.data?.error) {
    return (
      <div className='px-3 py-8 text-center text-warning text-xs'>
        <ReadError code={positionsQ.data.error} exchange={exchange} />
      </div>
    );
  }
  if (held.length === 0) {
    return (
      <div className='px-3 py-8 text-center text-muted-foreground text-xs'>
        {tNodes('perp-no-open-base-perp-position', { base })}
      </div>
    );
  }
  return (
    <div className='flex flex-col gap-3 p-3'>
      {held.map((p) => (
        <ClosePositionForm
          key={positionRowKey(exchange ?? '', p)}
          position={p}
          exchange={exchange as ExchangeId}
          base={base}
          markPrice={markPrice}
          blockedReason={blockedReason}
        />
      ))}
    </div>
  );
}

function ClosePositionForm({
  position: p,
  exchange,
  base,
  markPrice,
  blockedReason,
}: {
  position: Position & { accountId: string };
  exchange: ExchangeId;
  base: string;
  markPrice: number;
  blockedReason?: string;
}) {
  const close = useClosePerpPosition();
  const { quote } = parsePerpSymbol(p.ref.symbol);
  const instQ = usePerpInstrument(exchange, p.ref.symbol);
  const tickSize = Number(instQ.data?.tickSize) || 0;
  const lotSize = Number(instQ.data?.lotSize) || 0;
  const priceDp = decimalsOf(instQ.data?.tickSize);
  const qtyDp = perpQtyUnitDecimals('base', { lotSize, contractMultiplier: 0 });
  const closeQtyRe = perpQtyInputRe(qtyDp);

  const heldQty = Number(p.quantity);
  const [type, setType] = useState<'market' | 'limit'>('market');
  const [price, setPrice] = useState('');
  const [qty, setQty] = useState('');

  const qtyRaw = qty.trim();
  const qtyValid = qtyRaw === '' || Number(qtyRaw) > 0;
  const qtyNum = qtyRaw === '' ? heldQty : Number(qtyRaw);
  const long = p.side === 'long';
  const idem = usePerpIdempotencyKey([
    exchange,
    p.ref.symbol,
    p.side,
    p.marginMode ?? '',
    p.quantity,
    type,
    price,
    qtyRaw,
  ]);
  const pnl = Number(p.unrealizedPnlUsd ?? p.unrealizedPnl);
  const refPrice = Number(p.markPrice) > 0 ? Number(p.markPrice) : markPrice;
  const priceMissing = type === 'limit' && !(Number(price) > 0);

  const submit = () => {
    if (!qtyValid) {
      toast.error(t('perp-invalid-close-size-leave-empty-close'));
      return;
    }
    if (type === 'limit' && !(Number(price) > 0)) {
      toast.error(t('perp-enter-order-price-limit-close'));
      return;
    }
    const q = lotSize > 0 ? floorToStep(qtyNum, lotSize, qtyDp) : qtyNum;
    if (!(q > 0)) {
      toast.error(t('perp-invalid-close-size'));
      return;
    }
    close.mutate(
      {
        idempotencyKey: idem.key,
        exchange,
        accountId: p.accountId,
        symbol: p.ref.symbol,
        positionSide: p.side,
        ...(p.marginMode ? { marginMode: p.marginMode } : {}),
        execution: type,
        ...(q >= heldQty ? {} : { quantity: decStr(q, qtyDp) }),
        ...(type === 'limit'
          ? {
              price: decStr(
                tickSize > 0
                  ? snapToStep(Number(price), tickSize, priceDp)
                  : Number(price),
                priceDp || 8,
              ),
            }
          : {}),
      },
      {
        onSuccess: () => {
          idem.reset();
          setQty('');
        },
        onError: (e) => {
          if (isDeterministicPerpReject(e)) idem.reset();
        },
      },
    );
  };

  return (
    <div className='flex flex-col gap-2 rounded-md border border-input p-2.5'>
      <div className='flex items-baseline justify-between text-xs'>
        <span className='flex items-baseline gap-1.5'>
          <span className={cn('font-semibold', long ? 'text-up' : 'text-down')}>
            {long ? t('perp-long') : t('perp-short')}
          </span>
          <span className='font-mono'>
            {fmtSize(heldQty)} {base}
          </span>
        </span>
        <span
          className={cn(
            'font-mono text-[11px]',
            pnl >= 0 ? 'text-up' : 'text-down',
          )}
        >
          {fmtSignedUsd(pnl)}
        </span>
      </div>

      <div className='flex rounded-md border border-input bg-background p-0.5 text-[11px]'>
        {(['market', 'limit'] as const).map((ty) => (
          <button
            key={ty}
            type='button'
            onClick={() => setType(ty)}
            className={cn(
              'flex-1 rounded px-2 py-1',
              type === ty
                ? 'bg-secondary font-semibold text-foreground'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {ty === 'market' ? t('order-market') : t('order-limit')}
          </button>
        ))}
      </div>

      {type === 'limit' ? (
        <Field
          label={t('perp-price')}
          value={price}
          onChange={setPrice}
          unit={quote}
          placeholder={fmtPrice(refPrice, instQ.data?.tickSize)}
        />
      ) : null}
      <Field
        label={t('order-quantity')}
        value={qty}
        onChange={(v) => {
          if (closeQtyRe.test(v)) setQty(v);
        }}
        unit={base}
        placeholder={fmtSize(heldQty)}
      />
      <div className='grid grid-cols-4 gap-1'>
        {QTY_PERCENTS.map((pct) => (
          <button
            key={pct}
            type='button'
            onClick={() =>
              setQty(perpCloseQtyForPercent(heldQty, pct, lotSize))
            }
            className='pointer-coarse:min-h-7 rounded border border-input py-0.75 text-[10px] text-muted-foreground hover:border-primary hover:text-primary'
          >
            {pct}%
          </button>
        ))}
      </div>

      <DisabledHint text={blockedReason} className='flex flex-col'>
        <button
          type='button'
          onClick={submit}
          disabled={
            Boolean(blockedReason) ||
            close.isPending ||
            !qtyValid ||
            priceMissing
          }
          className={cn(
            'disabled:disabled-skin rounded-md py-2 font-bold text-white text-xs transition-[filter] hover:brightness-110',
            long ? 'bg-down' : 'bg-up',
          )}
        >
          {close.isPending
            ? t('auth-submitting')
            : long
              ? t('perp-close-long')
              : t('perp-close-short')}
        </button>
      </DisabledHint>
    </div>
  );
}

export function PerpOrderPanel({
  exchange,
  symbol,
  base,
  lastPrice,
  markPrice,
  book,
  pricePick,
  qtyUnit,
  onQtyUnitChange,
  padBottom = 0,
}: {
  exchange: ExchangeId | undefined;
  symbol: string;
  base: string;
  lastPrice: number;
  markPrice: number;
  book?: OrderBook;
  pricePick?: {
    price: string;
    seq: number;
    follow?: boolean;
  };
  qtyUnit: PerpQtyUnit;
  onQtyUnitChange: (unit: PerpQtyUnit) => void;
  padBottom?: number;
}) {
  const [mode, setMode] = useState<'open' | 'close'>('open');
  const [tpslDetailOpen, setTpslDetailOpen] = useState(false);
  const [adhocOpen, setAdhocOpen] = useState(false);
  const [adhoc, setAdhoc] = useState<PerpAdhocState | null>(null);
  const [leverageOpen, setLeverageOpen] = useState(false);
  const [planNoticeOpen, setPlanNoticeOpen] = useState(false);
  const [marginMode, setMarginMode] = useState<PerpMarginMode>('isolated');
  const [leverage, setLeverage] = useState<PerpLeverageSides>({
    long: DEFAULT_LEVERAGE,
    short: DEFAULT_LEVERAGE,
  });
  const [leverageTouched, setLeverageTouched] = useState(false);
  const [kind, setKind] = useState<OrderKind>('limit');
  const [price, setPrice] = useState('');
  const [priceMode, setPriceMode] = useState<PerpPriceMode>('last');
  const [bboRef, setBboRef] = useState<PerpBboRef>('opponent1');
  const [priceTouched, setPriceTouched] = useState(false);
  const [qty, setQty] = useState('');
  const [tif, setTif] = useState<Exclude<PerpTimeInForce, 'gtc'>>('postOnly');
  const [ttlInput, setTtlInput] = useState('');
  const [ttlUnit, setTtlUnit] = useState<TtlUnit>('min');
  const ttlInputRef = useRef<HTMLInputElement>(null);
  const [triggerPrice, setTriggerPrice] = useState('');
  const [triggerSource, setTriggerSource] =
    useState<PerpPlanTriggerSource>('mark');
  const [planExecution, setPlanExecution] = useState<'market' | 'limit'>(
    'market',
  );
  const [templateChoice, setTemplateChoice] = useState<string | null>(null);
  const [previewSide, setPreviewSide] = useState<'buy' | 'sell'>('buy');
  const [reduceOnly, setReduceOnly] = useState(false);
  const navigate = useNavigate();
  const { quote } = parsePerpSymbol(symbol);
  const accountQ = usePerpAccount(exchange);
  const tradeAccountId = useTradeAccountId(exchange);
  const noteDraft = useOrderNoteDraft(
    exchange === undefined
      ? undefined
      : tradeNoteDraftKey('perp', tradeAccountId ?? exchange, symbol),
  );
  const instQ = usePerpInstrument(exchange, symbol);
  const leverageQ = usePerpLeverageInfo(exchange, symbol, marginMode);
  const positionsQ = usePerpPositions(exchange);
  const templatesQ = useTpslTemplates();
  const place = usePlacePerpOrder();
  const placePlan = usePlacePerpPlanOrder();
  const lossUnit = qtyUnit === 'loss';
  const {
    costPct: stopPct,
    rewardRisk,
    lossAmount: defaultLoss,
  } = useDraftRisk();
  const lossFeeRate = useLossFeeRate(exchange, symbol);
  const createStop = useCreatePerpAdhocTemplate();
  const [stopBuilding, setStopBuilding] = useState<'buy' | 'sell'>();
  const [stopPctSettingsOpen, setStopPctSettingsOpen] = useState(false);

  const needsPrice =
    kind === 'limit' ||
    kind === 'advanced' ||
    (kind === 'plan' && planExecution === 'limit');
  const supportsBbo = kind === 'limit' || kind === 'advanced';
  const usesTtl =
    kind === 'limit' || (kind === 'advanced' && tif === 'postOnly');
  const ttlMinutes = usesTtl ? ttlToMinutes(ttlInput, ttlUnit) : undefined;
  const ttlHint =
    ttlMinutes === undefined
      ? t('perp-leave-blank-no-expiry-order-rests')
      : t('perp-whatever-still-unfilled-expiry-cancelled-automatically');
  const bboMode = supportsBbo && priceMode === 'bbo';

  const inst = instQ.data;
  const tickSize = Number(inst?.tickSize) > 0 ? Number(inst?.tickSize) : 0;
  const lotSize = Number(inst?.lotSize) > 0 ? Number(inst?.lotSize) : 0;
  const minSize =
    Number(inst?.minTradeSize) > 0 ? Number(inst?.minTradeSize) : 0;
  const maxLeverage = inst?.perp?.maxLeverage ?? 0;
  const priceDp = decimalsOf(inst?.tickSize);
  const qtyDp = decimalsOf(inst?.lotSize);

  // biome-ignore lint/correctness/useExhaustiveDependencies: symbol is the "reset trigger", not a value that's read
  useEffect(() => {
    setPrice('');
    setPriceTouched(false);
    setQty('');
    setTriggerPrice('');
    setTtlInput('');
    setLeverageTouched(false);
  }, [symbol]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: symbol is a "fill again" trigger, not a value being read
  useEffect(() => {
    if (!lossUnit || !(defaultLoss > 0)) return;
    setQty((q) => (q === '' ? String(defaultLoss) : q));
  }, [lossUnit, defaultLoss, symbol]);
  const clearQty = () =>
    setQty(lossUnit && defaultLoss > 0 ? String(defaultLoss) : '');

  useEffect(() => {
    setLeverage((l) => {
      if (maxLeverage <= 0) return l;
      if (l.long <= maxLeverage && l.short <= maxLeverage) return l;
      return {
        long: Math.min(l.long, maxLeverage),
        short: Math.min(l.short, maxLeverage),
      };
    });
  }, [maxLeverage]);

  const exchangeLong = leverageQ.data?.long;
  const exchangeShort = leverageQ.data?.short;
  useEffect(() => {
    if (exchangeLong === undefined && exchangeShort === undefined) return;
    setLeverage((l) =>
      leverageTouched
        ? l
        : { long: exchangeLong ?? l.long, short: exchangeShort ?? l.short },
    );
  }, [exchangeLong, exchangeShort, leverageTouched]);

  const canReduceOnly =
    leverageQ.data?.reduceOnlySupported === true &&
    !(kind === 'plan' && leverageQ.data?.planReduceOnlySupported === false);
  const reducing = canReduceOnly && reduceOnly;
  useEffect(() => {
    if (!canReduceOnly) setReduceOnly(false);
  }, [canReduceOnly]);

  useEffect(() => {
    if (exchange === undefined) return;
    if (PLAN_INDEX_TRIGGER_EXCHANGES.includes(exchange)) return;
    setTriggerSource((sourceNow) =>
      sourceNow === 'index' ? 'mark' : sourceNow,
    );
  }, [exchange]);

  useEffect(() => {
    if (priceTouched || !needsPrice || !(lastPrice > 0)) return;
    setPrice(
      decStr(
        tickSize > 0 ? snapToStep(lastPrice, tickSize, priceDp) : lastPrice,
        priceDp || 8,
      ),
    );
  }, [priceTouched, needsPrice, lastPrice, tickSize, priceDp]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: only seq changes count; refill even when the price string is the same
  useEffect(() => {
    if (pricePick === undefined) return;
    setMode('open');
    if (kind === 'plan') {
      setTriggerPrice(pricePick.price);
      return;
    }
    setKind('limit');
    setPriceMode('last');
    if (pricePick.follow) {
      setPriceTouched(false);
      return;
    }
    setPriceTouched(true);
    setPrice(pricePick.price);
  }, [pricePick?.seq]);

  const perpTemplates = useMemo(
    () => (templatesQ.data ?? []).filter((tpl) => tpl.scope === 'perp'),
    [templatesQ.data],
  );
  const choosableTemplates = useMemo(
    () => (adhoc ? [...perpTemplates, adhoc.template] : perpTemplates),
    [perpTemplates, adhoc],
  );
  const defaultTemplate = perpTemplates.find(
    (tpl) => tpl.isDefault && !perpTemplateUnusableReason(tpl),
  );
  const unusableDefault = perpTemplates.find(
    (tpl) => tpl.isDefault && perpTemplateUnusableReason(tpl),
  );
  const openTemplateId =
    templateChoice !== null &&
    (templateChoice === 'none' ||
      choosableTemplates.some((tpl) => tpl.id === templateChoice))
      ? templateChoice
      : (defaultTemplate?.id ?? 'none');
  const templateId = lossUnit ? 'none' : reducing ? 'none' : openTemplateId;
  const openTemplatesUnready =
    templateChoice !== 'none' && (templatesQ.isPending || templatesQ.isError);
  const templatesUnready = !reducing && !lossUnit && openTemplatesUnready;

  const bboPriceFor = (side: 'buy' | 'sell') =>
    bboMode ? (resolveBboPrice(book, side, bboRef) ?? 0) : 0;
  const bboBuy = bboPriceFor('buy');
  const bboSell = bboPriceFor('sell');
  const bboHint =
    bboMode && bboBuy > 0 && bboSell > 0
      ? t('perp-place-long-v0-short-v1-quote', {
          v0: fmtPrice(bboBuy, inst?.tickSize),
          v1: fmtPrice(bboSell, inst?.tickSize),
          quote,
        })
      : undefined;

  const { price: effectivePrice } = perpPreviewAnchor({
    plan: kind === 'plan',
    planLimit: planExecution === 'limit',
    bboMode,
    needsPrice,
    price: Number(price),
    triggerPrice: Number(triggerPrice),
    bboBuy,
    bboSell,
    lastPrice,
  });
  const tpslAnchorFor = (side: 'buy' | 'sell') =>
    perpTpslPreviewAnchor({
      side,
      plan: kind === 'plan',
      planLimit: planExecution === 'limit',
      bboMode,
      needsPrice,
      price: Number(price),
      triggerPrice: Number(triggerPrice),
      bboBuy,
      bboSell,
      lastPrice,
      markPrice,
    });
  const lossAnchor = {
    buy: tpslAnchorFor('buy').price,
    sell: tpslAnchorFor('sell').price,
  };

  const available = perpAvailableMargin(accountQ.data, marginMode);
  const hasAccount = accountQ.data?.accountId !== undefined;
  const accountError = accountQ.data?.error;
  const noTradePermission = accountError === 'trade_permission_missing';
  const eligibility = accountQ.data?.eligibility;
  const modeBlocked = eligibility !== undefined && !eligibility.eligible;

  const levFor = (side: 'buy' | 'sell') =>
    side === 'buy' ? leverage.long : leverage.short;
  const sharedLeverage = sharedPerpLeverage(leverage);

  const positionsUnready =
    positionsQ.isPending ||
    positionsQ.isError ||
    positionsQ.data?.error !== undefined;
  const heldHere = (positionsQ.data?.positions ?? []).filter(
    (p) => p.ref.symbol === symbol,
  );
  const reducibleFor = (side: 'buy' | 'sell'): number | undefined => {
    if (positionsUnready) return undefined;
    const want = side === 'buy' ? 'short' : 'long';
    return heldHere
      .filter((p) => p.side === want)
      .reduce((sum, p) => sum + Number(p.quantity), 0);
  };

  const leverageSynced =
    !leverageQ.isPending &&
    (leverageTouched ||
      ((exchangeLong === undefined || leverage.long === exchangeLong) &&
        (exchangeShort === undefined || leverage.short === exchangeShort)));
  const limitPx =
    needsPrice && kind !== 'plan' && !bboMode && priceTouched
      ? price.trim()
      : '';
  const debouncedLimitPx = useDebounced(limitPx, 400);
  const maxOpenQ = usePerpMaxOpen(
    exchange !== undefined &&
      hasAccount &&
      !reducing &&
      symbol !== '' &&
      leverageSynced
      ? {
          exchange,
          ...(tradeAccountId ? { accountId: tradeAccountId } : {}),
          symbol,
          marginMode,
          ...(Number(debouncedLimitPx) > 0
            ? { orderType: 'limit' as const, price: debouncedLimitPx }
            : { orderType: 'market' as const }),
          longLeverage: leverage.long,
          shortLeverage: leverage.short,
        }
      : undefined,
    limitPx,
  );
  const exchangeMax =
    kind === 'plan'
      ? planMaxOpen(maxOpenQ.data ?? {}, lastPrice, effectivePrice)
      : maxOpenQ.data;
  const marketExecution =
    kind === 'market' || (kind === 'plan' && planExecution === 'market');
  const maxOpenLocalArgs = (lev: number, side: 'buy' | 'sell') => ({
    available,
    price: effectivePrice,
    leverage: lev,
    side,
    marketOrder: marketExecution,
    ...(kind !== 'plan' ? { markPrice } : {}),
    lotSize,
    qtyDp,
  });
  const maxQtyFor = (side: 'buy' | 'sell') =>
    perpMaxOpenQty(exchangeMax, maxOpenLocalArgs(levFor(side), side));
  const maxQty = reducing
    ? Math.max(reducibleFor('buy') ?? 0, reducibleFor('sell') ?? 0)
    : Math.min(maxQtyFor('buy'), maxQtyFor('sell'));

  const contractMultiplier =
    Number(inst?.contractMultiplier) > 0 ? Number(inst?.contractMultiplier) : 0;
  const tradFi = isTradFiUnderlying({ assetClass: inst?.assetClass, base });
  const unitOpts = { lotSize, contractMultiplier };
  const unitCtx = {
    price: effectivePrice,
    leverage: sharedLeverage,
    contractMultiplier,
    stopPct,
    lossPrice: Math.min(lossAnchor.buy, lossAnchor.sell),
    ...(lossFeeRate !== undefined ? { feeRate: lossFeeRate } : {}),
  };
  const qtyUnits = useMemo(
    () => availablePerpQtyUnits({ exchange, contractMultiplier, tradFi }),
    [exchange, contractMultiplier, tradFi],
  );

  useEffect(() => {
    if (!qtyUnits.includes(qtyUnit)) onQtyUnitChange('base');
  }, [qtyUnits, qtyUnit, onQtyUnitChange]);

  const qtyInput = Number(qty);
  const qtyParams = {
    value: qtyInput,
    unit: qtyUnit,
    price: effectivePrice,
    contractMultiplier,
    leverage,
    lotSize,
    qtyDp,
    stopPct,
    lossPrice: lossAnchor,
    ...(lossFeeRate !== undefined ? { feeRate: lossFeeRate } : {}),
  };
  const baseQtyFor = (side: 'buy' | 'sell') =>
    perpOrderBaseQty(qtyParams, side);
  const orderQtyFor = (side: 'buy' | 'sell') => perpOrderQty(qtyParams, side);
  const sharedOrderQty = perpOrderQtyShared(qtyParams);
  const qtyPerSide = perpOrderQtyDiffersBySide(qtyParams);
  const riskFor = (side: 'buy' | 'sell') =>
    estimatePerpRisk({
      price: effectivePrice,
      quantity: orderQtyFor(side),
      leverage: levFor(side),
      side,
    });

  const lossOutlineFor = (side: 'buy' | 'sell') =>
    lossSideOutline({
      side,
      price: lossAnchor[side],
      leverage: levFor(side),
      stopPct,
      rewardRisk,
    });
  const lossStopText = (side: 'buy' | 'sell'): string | undefined => {
    const o = lossOutlineFor(side);
    if (
      o.stop === undefined ||
      o.movePct === undefined ||
      o.tp === undefined ||
      o.tpMovePct === undefined
    )
      return undefined;
    return t(
      side === 'buy'
        ? 'perp-loss-long-v0-v1-v2-v3'
        : 'perp-loss-short-v0-v1-v2-v3',
      {
        v0: fmtPrice(o.stop, inst?.tickSize),
        v1: lossMoveText(o.movePct),
        v2: fmtPrice(o.tp, inst?.tickSize),
        v3: lossMoveText(o.tpMovePct),
      },
    );
  };
  const lossSideBlock = (side: 'buy' | 'sell'): string | undefined =>
    !(lossAnchor[side] > 0)
      ? t('perp-loss-no-price')
      : lossLegsBlockText({
          side,
          stopPct,
          leverage: levFor(side),
          rewardRisk,
        });
  const lossHintLines = ((): string[] => {
    if (!lossUnit) return [];
    const why = { buy: lossSideBlock('buy'), sell: lossSideBlock('sell') };
    if (why.buy !== undefined && why.buy === why.sell) return [why.buy];
    const head =
      qtyInput > 0
        ? t('perp-loss-head-v0-v1-v2', {
            v0: `${qty} ${quote}`,
            v1: `${stopPct}%`,
            v2: rewardRisk,
          })
        : t('perp-loss-head-pct-v0-v1', {
            v0: `${stopPct}%`,
            v1: rewardRisk,
          });
    const side = (s: 'buy' | 'sell') => {
      const text = why[s] === undefined ? lossStopText(s) : undefined;
      if (text === undefined) return why[s] ?? t('perp-loss-no-price');
      const q = orderQtyFor(s);
      return `${text}${
        q > 0 ? t('perp-loss-size-v0', { v0: `${fmtSize(q)} ${base}` }) : ''
      }`;
    };
    return [head, side('buy'), side('sell')];
  })();
  const lossConfirmRows = (side: 'buy' | 'sell'): [string, string][] =>
    lossTpslRows(lossOutlineFor(side), rewardRisk, inst?.tickSize) ?? [
      [t('tpsl-tp-sl'), lossSideBlock(side) ?? t('perp-loss-no-price')],
    ];
  const qtyBasisLabel =
    qtyUnit === 'cost'
      ? t('perp-cost')
      : lossUnit
        ? t('perp-loss-amount')
        : t('order-quantity');

  const changeQtyUnit = (next: PerpQtyUnit) => {
    const b = toPerpBaseQty(Number(qty), qtyUnit, unitCtx);
    onQtyUnitChange(next);
    if (qty.trim() === '') return;
    setQty(
      b > 0
        ? perpQtyUnitValue(fromPerpBaseQty(b, next, unitCtx), next, unitOpts)
        : '',
    );
  };

  const qtyValueInUnit = (q: number) =>
    perpQtyUnitValue(fromPerpBaseQty(q, qtyUnit, unitCtx), qtyUnit, unitOpts);

  const qtyInputRe = perpQtyInputRe(perpQtyUnitDecimals(qtyUnit, unitOpts));

  const qtyNotes = ((): string | undefined => {
    const parts: string[] = [];
    if (qtyUnit !== 'base') {
      parts.push(perpQtyUnitHint(qtyUnit, { base, quote }, contractMultiplier));
    }
    const long = orderQtyFor('buy');
    const short = orderQtyFor('sell');
    const needsConversion = qtyUnit !== 'base' && qtyUnit !== 'lot';
    const truncated =
      perpOrderQtyTruncated(qtyParams, 'buy') ||
      perpOrderQtyTruncated(qtyParams, 'sell');
    const amount = qtyPerSide
      ? t('perp-long-v0-short-v1-base', {
          v0: fmtSize(long),
          v1: fmtSize(short),
          base,
        })
      : `${fmtSize(long)} ${base}`;
    if (long > 0 || short > 0) {
      if (truncated) {
        parts.push(
          t('perp-places-v0-step-v1-base', {
            v0: amount,
            v1: fmtSize(lotSize),
            base,
          }),
        );
      } else if (needsConversion) {
        parts.push(`≈ ${amount}`);
      }
    }
    return parts.length > 0 ? parts.join(' · ') : undefined;
  })();

  const template = choosableTemplates.find((tpl) => tpl.id === templateId);
  const idem = usePerpIdempotencyKey([
    exchange,
    symbol,
    kind,
    tif,
    priceMode,
    bboRef,
    bboBuy,
    bboSell,
    price,
    qty,
    qtyUnit,
    triggerPrice,
    triggerSource,
    planExecution,
    marginMode,
    leverage,
    templateId,
    lossUnit ? `${stopPct}:${rewardRisk}:${lossFeeRate ?? ''}` : undefined,
    reducing,
    ttlMinutes,
  ]);
  const indexTriggerBlocked =
    exchange !== undefined && !PLAN_INDEX_TRIGGER_EXCHANGES.includes(exchange)
      ? t('perp-not-supported-exchange')
      : undefined;
  const templateBlocked = template
    ? perpTemplateUnusableReason(template)
    : undefined;
  const openTemplate = choosableTemplates.find(
    (tpl) => tpl.id === openTemplateId,
  );
  usePublishQuickTradeForm(
    exchange === undefined
      ? undefined
      : {
          exchange,
          symbol,
          base,
          lastPrice,
          markPrice,
          book,
          qtyUnit,
          qtyUnits,
          setQtyUnit: onQtyUnitChange,
          marginMode,
          leverage,
          leverageSynced,
          template: openTemplate,
          templatesUnready: openTemplatesUnready
            ? templatesQ.isError
              ? 'error'
              : 'pending'
            : undefined,
          templateBlocked: openTemplate
            ? perpTemplateUnusableReason(openTemplate)
            : undefined,
        },
  );
  const planTpslCarrier =
    kind !== 'plan'
      ? undefined
      : lossUnit
        ? reducing
          ? undefined
          : perpPlanLossLegsCarrier(exchange)
        : template
          ? perpPlanTemplateCarrier(template, exchange)
          : undefined;

  type BlockField = 'margin' | 'qty' | 'price' | 'trigger' | 'template' | 'ttl';
  type Block = { field?: BlockField; message: string; soft?: boolean };

  const qtySizeIssueFor = (side: 'buy' | 'sell'): Block | undefined => {
    if (!(baseQtyFor(side) > 0))
      return {
        field: 'qty',
        message: t('perp-no-reference-price-available-so-order'),
      };
    if (minSize > 0 && orderQtyFor(side) < minSize)
      return {
        field: 'qty',
        message:
          lotSize > 0 && lotSize !== minSize
            ? t('perp-below-minimum-order-size-v0-base', {
                v0: fmtSize(minSize),
                base,
                v2: fmtSize(lotSize),
                base_: base,
              })
            : t('perp-below-min-order-size', { v0: fmtSize(minSize), base }),
      };
    return undefined;
  };

  const qtyCapIssueFor = (side: 'buy' | 'sell'): Block | undefined => {
    const q = orderQtyFor(side);
    if (!(q > 0)) return undefined;
    if (reducing) {
      const cap = reducibleFor(side);
      if (cap === undefined) return undefined;
      if (!(cap > 0))
        return {
          field: 'qty',
          message:
            side === 'buy'
              ? t('perp-no-short-position-reduce')
              : t('perp-no-long-position-reduce'),
        };
      return q > cap
        ? {
            field: 'qty',
            message:
              side === 'buy'
                ? t('perp-more-than-position-can-reduce-short', {
                    v0: fmtSize(cap),
                    base,
                  })
                : t('perp-more-than-position-can-reduce-long', {
                    v0: fmtSize(cap),
                    base,
                  }),
          }
        : undefined;
    }
    const cap = maxQtyFor(side);
    if (!(cap > 0) || q <= cap) return undefined;
    if (qtyUnit === 'cost') {
      const capCost = fromPerpBaseQty(cap, 'cost', {
        ...unitCtx,
        leverage: levFor(side),
      });
      if (capCost > 0)
        return {
          field: 'qty',
          message: t('perp-exceeds-available-margin-most-v0', {
            v0: fmtCcyAmount(capCost, quote),
          }),
        };
    }
    return {
      field: 'qty',
      message: t('perp-exceeds-available-margin-most-v0-base', {
        v0: fmtSize(cap),
        base,
      }),
    };
  };

  const lossLegsIssueFor = (side: 'buy' | 'sell'): Block | undefined => {
    if (!lossUnit || reducing) return undefined;
    const message = lossLegsBlockText({
      side,
      stopPct,
      leverage: levFor(side),
      rewardRisk,
    });
    return message === undefined ? undefined : { field: 'qty', message };
  };

  const bothSides = (
    issue: (side: 'buy' | 'sell') => Block | undefined,
  ): Block | undefined => {
    const buy = issue('buy');
    const sell = issue('sell');
    if (!buy || !sell) return undefined;
    if (reducing)
      return (reducibleFor('sell') ?? 0) >= (reducibleFor('buy') ?? 0)
        ? sell
        : buy;
    return buy;
  };

  const blocked = ((): Block | undefined => {
    if (noTradePermission)
      return { message: NO_TRADE_PERMISSION_REASON, soft: true };
    if (!hasAccount) return { message: NO_ACCOUNT_REASON, soft: true };
    if (modeBlocked)
      return {
        message: t('perp-current-exchange-account-mode-does-not'),
        soft: true,
      };
    if (lossUnit && reducing)
      return { field: 'qty', message: t('perp-loss-reduce-only') };
    if (!(qtyInput > 0))
      return { field: 'qty', message: t('perp-enter-size'), soft: true };
    const lossIssue = bothSides(lossLegsIssueFor);
    if (lossIssue) return lossIssue;
    const sizeIssue = bothSides(qtySizeIssueFor);
    if (sizeIssue) return sizeIssue;
    if (templatesUnready)
      return templatesQ.isError
        ? {
            field: 'template',
            message: t('perp-failed-read-tp-sl-strategy-refresh'),
          }
        : {
            field: 'template',
            message: t('perp-reading-tp-sl-strategy'),
            soft: true,
          };
    if (kind === 'plan' && !(Number(triggerPrice) > 0))
      return {
        field: 'trigger',
        message: t('perp-enter-trigger-price'),
        soft: true,
      };
    if (bboMode) {
      if (!(bboBuy > 0) || !(bboSell > 0))
        return {
          field: 'price',
          message: book
            ? t('perp-order-book-has-no-v0-level', {
                v0: BBO_REF_LABEL[bboRef],
              })
            : t('perp-reading-order-book'),
          soft: book === undefined,
        };
    } else if (needsPrice && !(Number(price) > 0))
      return {
        field: 'price',
        message:
          kind === 'plan'
            ? t('perp-enter-order-price-used-after-trigger')
            : t('perp-enter-order-price'),
        soft: true,
      };
    if (templateBlocked) return { field: 'template', message: templateBlocked };
    if (ttlMinutes !== undefined && ttlMinutes > PERP_MAX_TTL_MINUTES)
      return {
        field: 'ttl',
        message: t('perp-expiry-can-most-v0-days', {
          v0: PERP_MAX_TTL_MINUTES / (60 * 24),
        }),
      };
    return bothSides(qtyCapIssueFor);
  })();
  const blockedReason = blocked?.message;
  const fieldError = (f: BlockField) =>
    blocked && !blocked.soft && blocked.field === f
      ? blocked.message
      : undefined;

  const confirmOrders = useNeedsConfirm('perp-order-panel');
  const [orderConfirm, setOrderConfirm] = useState<'buy' | 'sell' | null>(null);
  const tradeAccount = useExchangeAccounts().data?.find(
    (a) => a.id === tradeAccountId,
  );
  const submit = (side: 'buy' | 'sell') => {
    if (blockedReason || exchange === undefined) return;
    if (confirmOrders) {
      setOrderConfirm(side);
      return;
    }
    doSubmit(side);
  };

  const doSubmit = (side: 'buy' | 'sell') => {
    if (blockedReason || exchange === undefined) return;
    const q = orderQtyFor(side);
    if (!(q > 0)) {
      toast.error(
        t('perp-size-must-multiple-v0-base', { v0: fmtSize(lotSize), base }),
      );
      return;
    }
    const snap = (v: number) =>
      decStr(tickSize > 0 ? snapToStep(v, tickSize, priceDp) : v, priceDp || 8);
    const limitPrice = bboMode ? bboPriceFor(side) : Number(price);
    const note = noteDraft.take();
    const send = (tplId: string | undefined) => {
      if (kind === 'plan') {
        placePlan.mutate(
          {
            idempotencyKey: `${idem.key}-${side}`,
            exchange,
            accountId: tradeAccountId,
            symbol,
            side,
            quantity: decStr(q, qtyDp || 8),
            triggerPrice: planTriggerPriceStr(triggerPrice, priceDp),
            triggerSource,
            execution: planExecution,
            ...(planExecution === 'limit'
              ? { price: snap(Number(price)) }
              : {}),
            marginMode,
            leverage: levFor(side),
            ...(reducing ? { reduceOnly: true } : {}),
            ...(tplId ? { templateId: tplId } : {}),
            ...note.fields,
          },
          {
            onSuccess: (r) => {
              toast.success(
                t('perp-trigger-order-placed-when-v0-reaches', {
                  v0: perpPlanTriggerSourceLabel(triggerSource),
                  v1: fmtPrice(Number(r.triggerPrice), inst?.tickSize),
                  v2: side === 'buy' ? t('order-buy') : t('order-sell'),
                  v3: fmtSize(r.quantity),
                  base,
                  v5: r.tpsl?.attached.length
                    ? t('perp-tp-sl-attached-once-fills')
                    : '',
                }),
              );
              note.accepted(r);
              idem.reset();
              clearQty();
              setTriggerPrice('');
            },
            onError: (e: Error) => {
              toast.error(e.message);
              if (isDeterministicPerpReject(e)) idem.reset();
            },
          },
        );
        return;
      }

      place.mutate(
        {
          idempotencyKey: `${idem.key}-${side}`,
          exchange,
          accountId: tradeAccountId,
          symbol,
          side,
          type: kind === 'market' ? 'market' : 'limit',
          ...(kind !== 'market' ? { price: snap(limitPrice) } : {}),
          ...(kind === 'advanced' ? { timeInForce: tif } : {}),
          ...(ttlMinutes !== undefined ? { ttlMinutes } : {}),
          quantity: decStr(q, qtyDp || 8),
          marginMode,
          leverage: levFor(side),
          ...(reducing ? { reduceOnly: true } : {}),
          ...(tplId ? { templateId: tplId } : {}),
          ...note.fields,
        },
        {
          onSuccess: (r) => {
            toastPerpPlaced(r, { side, reducing, base });
            note.accepted(r);
            idem.reset();
            clearQty();
          },
          onError: (e: Error) => {
            toast.error(e.message);
            if (isDeterministicPerpReject(e)) idem.reset();
          },
        },
      );
    };

    const plan = orderStopPlan({
      unit: qtyUnit,
      side,
      templateId: template?.id,
      stopPct,
      rewardRisk,
      leverage: levFor(side),
    });
    if (plan.kind === 'strategy') {
      send(plan.templateId);
      return;
    }
    if (plan.kind === 'blocked') return;
    setStopBuilding(side);
    createStop.mutateAsync(plan.create).then(
      (tpl) => {
        setStopBuilding(undefined);
        send(tpl.id);
      },
      (e: Error) => {
        setStopBuilding(undefined);
        toast.error(t('perp-loss-tpsl-failed', { v0: e.message }));
      },
    );
  };

  const availableRow = ((): React.ReactNode => {
    const ccy = accountQ.data?.marginCurrency ?? 'USDT';
    const shown =
      accountQ.data?.walletBalance ?? accountQ.data?.availableMargin;
    if (accountError || shown === undefined)
      return <Row label={t('perp-available')} value='—' tone='muted' />;
    const shownText = fmtCcyAmount(shown, ccy);
    const gateText =
      accountQ.data?.availableMargin === undefined ||
      !Number.isFinite(available)
        ? undefined
        : fmtCcyAmount(available, ccy);
    return (
      <Row
        label={t('perp-available')}
        value={shownText}
        tone='muted'
        {...(gateText !== undefined && gateText !== shownText
          ? {
              tip: t('perp-wallet-balance-max-size-margin-below', {
                v0: gateText,
              }),
            }
          : {})}
      />
    );
  })();

  const pending =
    place.isPending || placePlan.isPending || stopBuilding !== undefined;
  const actionLabel = (side: 'buy' | 'sell') => {
    const long = side === 'buy';
    return reducing
      ? kind === 'plan'
        ? long
          ? t('perp-trigger-close-short')
          : t('perp-trigger-close-long')
        : long
          ? t('perp-close-short')
          : t('perp-close-long')
      : kind === 'plan'
        ? `${long ? t('perp-trigger-long') : t('perp-trigger-short')} ${levFor(side)}x`
        : `${long ? t('perp-open-long') : t('perp-open-short')} ${levFor(side)}x`;
  };
  const confirmRows = (side: 'buy' | 'sell'): [string, string][] => {
    const tick = inst?.tickSize;
    const priceRow: [string, string][] =
      kind === 'market'
        ? [[t('order-order-price'), t('order-market')]]
        : kind === 'plan'
          ? [
              [t('perp-trigger-price'), fmtPrice(Number(triggerPrice), tick)],
              [
                t('order-order-price'),
                planExecution === 'limit'
                  ? fmtPrice(Number(price), tick)
                  : t('order-market'),
              ],
            ]
          : [
              [
                t('order-order-price'),
                bboMode ? BBO_REF_LABEL[bboRef] : fmtPrice(Number(price), tick),
              ],
            ];
    return [
      [t('order-contract'), displaySymbol(symbol)],
      [
        t('perp-exchange'),
        exchange
          ? `${exchangeName(exchange)}${tradeEnvSuffix(tradeAccount?.simulated)}`
          : '—',
      ],
      [t('order-side'), actionLabel(side)],
      [
        t('confirm-order-type'),
        ORDER_KINDS.find((k) => k.value === kind)?.label ?? kind,
      ],
      ...priceRow,
      [t('perp-order-size-col'), `${fmtSize(orderQtyFor(side))} ${base}`],
      ...(lossUnit ? lossConfirmRows(side) : confirmTpslRows(template)),
      ...orderNoteConfirmRow(noteDraft.doc),
    ];
  };
  const pendingSide = stopBuilding
    ? stopBuilding
    : place.isPending
      ? place.variables?.side
      : placePlan.isPending
        ? placePlan.variables?.side
        : undefined;
  const subLotStages = useMemo(
    () =>
      template && sharedOrderQty > 0 && lotSize > 0
        ? perpSubLotStages(template, sharedOrderQty, lotSize, minSize)
        : [],
    [template, sharedOrderQty, lotSize, minSize],
  );
  const previewTemplateOption = template
    ? {
        id: template.id,
        name: template.adhoc ? t('order-custom') : template.name,
        desc: describeTemplate(template),
        isDefault: false,
        template,
      }
    : undefined;
  const tpslAnchor = tpslAnchorFor(previewSide);
  const previewCtx = {
    perp: {
      side: previewSide,
      ...(tpslAnchor.price > 0 ? { anchorPrice: tpslAnchor.price } : {}),
      ...(tickSize > 0 ? { tickSize } : {}),
      leverage: levFor(previewSide),
      ...(orderQtyFor(previewSide) > 0
        ? { quantity: orderQtyFor(previewSide) }
        : {}),
    },
    fmtPrice: (n: number) => fmtPrice(n, inst?.tickSize),
    fmtPnl: (n: number) => `${n >= 0 ? '+' : ''}${fmtCcyAmount(n, quote)}`,
  };
  const previewSideToggle = (
    <span className='flex overflow-hidden rounded-sm border border-input text-[10px]'>
      {(['buy', 'sell'] as const).map((s) => (
        <button
          key={s}
          type='button'
          onClick={() => setPreviewSide(s)}
          className={cn(
            'flex-1 py-1',
            previewSide === s
              ? s === 'buy'
                ? 'bg-up/15 text-up'
                : 'bg-down/15 text-down'
              : 'text-faint hover:text-foreground',
          )}
        >
          {s === 'buy' ? t('perp-open-long') : t('perp-open-short')}
        </button>
      ))}
    </span>
  );

  const estimateBlock = () => {
    const perSide = levFor('buy') !== levFor('sell');
    const long = riskFor('buy');
    const short = riskFor('sell');
    const costNote =
      qtyUnit === 'cost'
        ? t('perp-based-size-after-aligned-contract-step')
        : undefined;
    const withCostNote = (tip: string) =>
      costNote ? `${tip}${costNote}` : tip;
    const money = (n: number | null | undefined) =>
      n === null || n === undefined ? '—' : fmtCcyAmount(n, quote);
    const cell = (v: string) => (
      <span className='text-right font-mono text-muted-foreground'>{v}</span>
    );
    const qtyText = (n: number) =>
      n > 0 ? (perSide ? fmtSize(n) : `${fmtSize(n)} ${base}`) : '—';
    const rows = [
      {
        key: 'max',
        label: perSide
          ? t('perp-max-size-v0', { v0: base })
          : t('perp-max-size'),
        tip: perSide
          ? t('perp-long-short-use-different-leverage-so')
          : undefined,
        long: qtyText(maxQtyFor('buy')),
        short: qtyText(maxQtyFor('sell')),
      },
      {
        key: 'margin',
        label: t('perp-margin'),
        tip: perSide
          ? t('perp-margin-locked-order-notional-leverage-shown')
          : t('perp-margin-locked-order-notional-v0-leverage', {
              v0: money(long?.notional),
              leverage: levFor('buy'),
            }),
        long: money(long?.margin),
        short: money(short?.margin),
      },
      {
        key: 'cost',
        label: t('perp-cost'),
        tip: withCostNote(
          perSide
            ? t('perp-margin-plus-about-0-05-taker')
            : t('perp-margin-v0-plus-roughly-v1-taker', {
                v0: money(long?.margin),
                v1: money(long?.fee),
              }),
        ),
        long: money(long && long.margin + long.fee),
        short: money(short && short.margin + short.fee),
      },
    ];
    return (
      <fieldset className='rounded-md border border-input px-2.5 pb-1.5 text-[11px]'>
        <legend className='px-1 text-[10px] text-faint'>
          {t('perp-order-estimate')}
        </legend>
        {perSide ? (
          <div className='grid grid-cols-[auto_1fr_1fr] items-center gap-x-2 gap-y-1'>
            <span />
            <span className='text-right text-[10px] text-up'>
              {t('perp-open-long')}
            </span>
            <span className='text-right text-[10px] text-down'>
              {t('perp-open-short')}
            </span>
            {rows.map((r) => (
              <Fragment key={r.key}>
                <span className='flex items-center gap-1 text-muted-foreground'>
                  {r.label}
                  {r.tip ? <InfoTip text={r.tip} /> : null}
                </span>
                {cell(r.long)}
                {cell(r.short)}
              </Fragment>
            ))}
          </div>
        ) : (
          <div className='flex flex-col gap-1'>
            {rows.map((r) => (
              <Row
                key={r.key}
                label={r.label}
                value={r.long}
                tone='muted'
                {...(r.tip ? { tip: r.tip } : {})}
              />
            ))}
          </div>
        )}
      </fieldset>
    );
  };

  const directionBlock = (side: 'buy' | 'sell') => {
    const long = side === 'buy';
    const risk = riskFor(side);
    const sideBlocked =
      blockedReason ??
      lossLegsIssueFor(side)?.message ??
      qtySizeIssueFor(side)?.message ??
      qtyCapIssueFor(side)?.message;
    return (
      <div className='flex flex-col gap-1.5'>
        {reducing ? null : (
          <div className='flex flex-col gap-1 text-[11px]'>
            <Row
              label={t('perp-estimated-liquidation-price')}
              value={
                risk ? fmtPrice(risk.liquidationPrice, inst?.tickSize) : '—'
              }
              tone='warning'
              tip={t('perp-rough-estimate-0-5-maintenance-margin')}
            />
          </div>
        )}
        <DisabledHint text={sideBlocked} className='flex flex-col'>
          <button
            type='button'
            onClick={() => submit(side)}
            disabled={Boolean(sideBlocked) || pending}
            className={cn(
              'rounded-md py-2.25 text-center font-bold text-[13px] transition-[filter]',
              sideBlocked
                ? 'disabled-skin'
                : pending
                  ? 'cursor-not-allowed bg-secondary text-muted-foreground'
                  : long
                    ? 'bg-up text-up-foreground hover:brightness-110'
                    : 'bg-down text-down-foreground hover:brightness-110',
            )}
          >
            {pendingSide === side ? t('auth-submitting') : actionLabel(side)}
          </button>
        </DisabledHint>
      </div>
    );
  };

  const followLastButton = (
    <button
      type='button'
      onClick={() => setPriceTouched(false)}
      className={cn(
        'tap-area pointer-coarse:min-h-6 shrink-0 whitespace-nowrap rounded border px-1.5 py-0.5 text-[10px]',
        priceTouched
          ? 'border-input text-muted-foreground hover:border-primary hover:text-primary'
          : 'border-primary/60 text-primary',
      )}
    >
      {t('perp-last-price')}
    </button>
  );

  const priceFieldProps = supportsBbo
    ? {
        prefix: (
          <Select
            value={priceMode}
            onValueChange={(v) => {
              setPriceMode(v as PerpPriceMode);
              if (v === 'last') setPriceTouched(false);
            }}
          >
            <SelectTrigger
              aria-label={t('perp-price-source')}
              className='tap-area h-auto pointer-coarse:min-h-7 shrink-0 gap-0.5 rounded-none border-0 border-input border-r bg-transparent py-0 pr-1.5 pl-0 text-[11px] text-muted-foreground hover:text-foreground [&_svg]:size-3'
            >
              <span className='flex min-w-0 items-center gap-0.5'>
                <SelectValue />
                <InlineInfo text={PRICE_MODE_HINT[priceMode]} />
              </span>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value='last'>{t('perp-price')}</SelectItem>
              <SelectItem value='bbo'>{t('perp-bbo')}</SelectItem>
            </SelectContent>
          </Select>
        ),
        ...(bboMode
          ? {
              hint: bboHint,
              control: (
                <Select
                  value={bboRef}
                  onValueChange={(v) => setBboRef(v as PerpBboRef)}
                >
                  <SelectTrigger
                    aria-label={t('perp-bbo-level')}
                    className='h-auto pointer-coarse:min-h-7 w-full min-w-0 justify-end gap-1 rounded-none border-0 bg-transparent px-0 py-0 text-[13px] text-foreground [&_svg]:size-3.5'
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {PERP_BBO_REFS.map((r) => (
                      <SelectItem key={r} value={r}>
                        {BBO_REF_LABEL[r]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ),
            }
          : {
              suffix: quote,
            }),
      }
    : { unit: quote, action: followLastButton };

  return (
    <div
      style={padBottom > 0 ? { paddingBottom: padBottom } : undefined}
      className='overflow-hidden rounded-lg border border-input bg-card'
    >
      {orderConfirm ? (
        <ModalSheet onClose={() => setOrderConfirm(null)} className='md:w-100'>
          <div className='flex flex-col gap-3 p-4 pb-[max(1rem,env(safe-area-inset-bottom))] md:pb-4'>
            <div className='font-semibold text-sm'>
              {t('confirm-order-title')}
            </div>
            <ConfirmDetail rows={confirmRows(orderConfirm)} />
            <div className='flex gap-2.5'>
              <button
                type='button'
                onClick={() => setOrderConfirm(null)}
                className='basis-24 rounded-lg border border-input py-2.5 text-muted-foreground text-sm'
              >
                {t('order-cancel')}
              </button>
              <button
                type='button'
                onClick={() => {
                  const side = orderConfirm;
                  setOrderConfirm(null);
                  doSubmit(side);
                }}
                className={cn(
                  'flex-1 rounded-lg py-2.5 font-bold text-sm hover:brightness-110',
                  orderConfirm === 'buy'
                    ? 'bg-up text-up-foreground'
                    : 'bg-down text-down-foreground',
                )}
              >
                {actionLabel(orderConfirm)}
              </button>
            </div>
          </div>
        </ModalSheet>
      ) : null}
      <div className='flex gap-1 p-2 pb-0'>
        {(['open', 'close'] as const).map((m) => (
          <button
            key={m}
            type='button'
            onClick={() => setMode(m)}
            className={cn(
              'tap-h flex-1 rounded-full py-1.75 text-center text-[13px] transition-colors',
              mode === m
                ? m === 'open'
                  ? 'bg-up font-bold text-up-foreground'
                  : 'bg-secondary font-bold text-foreground'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {m === 'open' ? t('perp-entry') : t('positions-close')}
          </button>
        ))}
        <PerpTradeSettingsButton />
      </div>

      {noTradePermission ? <TradePermissionGate exchange={exchange} /> : null}

      {mode === 'close' ? (
        <ClosePane
          exchange={exchange}
          symbol={symbol}
          base={base}
          markPrice={markPrice || lastPrice}
          blockedReason={
            noTradePermission ? NO_TRADE_PERMISSION_REASON : undefined
          }
        />
      ) : (
        <div className='flex flex-col gap-2 p-2'>
          <div className='grid grid-cols-2 gap-1.5'>
            <Select
              value={marginMode}
              onValueChange={(v) => setMarginMode(v as PerpMarginMode)}
            >
              <SelectTrigger
                className={cn(
                  'w-full justify-between px-2.5 text-xs',
                  fieldError('margin') && 'border-destructive',
                )}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value='cross'>{t('positions-cross')}</SelectItem>
                <SelectItem value='isolated'>
                  {t('positions-isolated')}
                </SelectItem>
              </SelectContent>
            </Select>
            <button
              type='button'
              onClick={() => {
                setLeverageOpen(true);
                void leverageQ.refetch();
              }}
              aria-haspopup='dialog'
              aria-label={t('perp-adjust-leverage-long-v0-x-short', {
                v0: leverage.long,
                v1: leverage.short,
              })}
              className='flex pointer-coarse:min-h-9 w-full items-center justify-between gap-2 whitespace-nowrap rounded-md border border-input bg-card px-2.5 py-1.5 font-mono text-primary text-xs outline-none hover:border-primary focus-visible:border-primary'
            >
              {leverage.long === leverage.short
                ? `${leverage.long}x`
                : `${leverage.long}x / ${leverage.short}x`}
              <SlidersHorizontal size={13} className='text-muted-foreground' />
            </button>
          </div>
          {fieldError('margin') ? (
            <div className='text-[10px] text-destructive leading-snug'>
              {fieldError('margin')}
            </div>
          ) : null}

          <Select
            value={kind}
            onValueChange={(v) => {
              setKind(v as OrderKind);
              if (v === 'plan') setPlanNoticeOpen(true);
            }}
          >
            <SelectTrigger className='w-full justify-between px-2.5 text-xs'>
              <span className='flex min-w-0 items-center gap-1.5'>
                <SelectValue />
                <InlineInfo
                  text={ORDER_KINDS.find((k) => k.value === kind)?.hint ?? ''}
                />
              </span>
            </SelectTrigger>
            <SelectContent>
              {ORDER_KINDS.map((k) => (
                <SelectItem key={k.value} value={k.value}>
                  {k.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          {kind === 'advanced' ? (
            <Select value={tif} onValueChange={(v) => setTif(v as typeof tif)}>
              <SelectTrigger className='w-full justify-between px-2.5 text-xs'>
                <span className='flex min-w-0 items-center gap-1.5'>
                  <SelectValue />
                  <InlineInfo
                    text={TIF_OPTIONS.find((o) => o.value === tif)?.hint ?? ''}
                  />
                </span>
              </SelectTrigger>
              <SelectContent>
                {TIF_OPTIONS.map((o) => (
                  <SelectItem key={o.value} value={o.value}>
                    {o.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}

          {usesTtl ? (
            <Field
              label={t('option-order-lifetime')}
              prefix={
                // biome-ignore lint/a11y/noStaticElementInteractions: purely forwards clicks to the real input below (equivalent to a native <label>); keyboard reachability is the input's own tab order
                // biome-ignore lint/a11y/useKeyWithClickEvents: same as above; no separate keyboard interaction
                <span
                  className='flex shrink-0 cursor-text items-center gap-0.5 whitespace-nowrap text-[11px] text-muted-foreground'
                  onClick={() => ttlInputRef.current?.focus()}
                >
                  {t('perp-expiry')}
                  <InlineInfo text={ttlHint} />
                </span>
              }
              value={ttlInput}
              onChange={(v) => {
                if (TTL_INPUT_RE.test(v)) setTtlInput(v);
              }}
              placeholder={t('option-unlimited')}
              inputRef={ttlInputRef}
              inputClassName='text-right placeholder:text-[11px]'
              cursorToEndOnFocus
              action={
                <Select
                  value={ttlUnit}
                  onValueChange={(v) => setTtlUnit(v as TtlUnit)}
                >
                  <SelectTrigger className='h-auto shrink-0 border-none bg-transparent px-1 py-0.5 font-medium text-[11px] text-primary shadow-none hover:brightness-108 focus:ring-0'>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent align='end'>
                    <SelectItem value='min'>{t('option-minutes')}</SelectItem>
                    <SelectItem value='hour'>{t('option-hours')}</SelectItem>
                  </SelectContent>
                </Select>
              }
              error={fieldError('ttl')}
            />
          ) : null}

          {accountError && !noTradePermission ? (
            <div className='rounded-md border border-warning/40 px-2.5 py-1.5 text-[10px] text-warning leading-snug'>
              <ReadError code={accountError} exchange={exchange} />
            </div>
          ) : null}

          <div className='text-[11px]'>{availableRow}</div>

          {kind === 'plan' ? (
            <>
              <div className='grid grid-cols-[minmax(0,1fr)_auto] gap-1.5'>
                <Field
                  label={t('positions-trigger-price')}
                  value={triggerPrice}
                  onChange={setTriggerPrice}
                  unit={quote}
                  placeholder={fmtPrice(lastPrice, inst?.tickSize)}
                  error={fieldError('trigger')}
                />
                <Select
                  value={triggerSource}
                  onValueChange={(v) =>
                    setTriggerSource(v as PerpPlanTriggerSource)
                  }
                >
                  <SelectTrigger className='h-full justify-between px-2.5 text-xs'>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value='mark'>
                      {perpPlanTriggerSourceLabel('mark')}
                    </SelectItem>
                    <SelectItem value='last'>
                      {perpPlanTriggerSourceLabel('last')}
                    </SelectItem>
                    <SelectItem
                      value='index'
                      disabled={Boolean(indexTriggerBlocked)}
                    >
                      {perpPlanTriggerSourceLabel('index')}
                      {indexTriggerBlocked
                        ? t('option-reason', { reason: indexTriggerBlocked })
                        : ''}
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className='flex rounded-md border border-input bg-background p-0.5 text-[11px]'>
                {(['market', 'limit'] as const).map((e) => (
                  <button
                    key={e}
                    type='button'
                    onClick={() => setPlanExecution(e)}
                    className={cn(
                      'flex flex-1 items-center justify-center gap-0.5 whitespace-nowrap rounded px-1 py-1',
                      planExecution === e
                        ? 'bg-secondary font-semibold text-foreground'
                        : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    {e === 'market'
                      ? t('perp-market-after-trigger')
                      : t('perp-limit-after-trigger')}
                    <InlineInfo
                      text={
                        e === 'market'
                          ? t('perp-once-price-reaches-trigger-order-fills')
                          : t('perp-once-price-reaches-trigger-limit-order')
                      }
                    />
                  </button>
                ))}
              </div>
            </>
          ) : null}

          {needsPrice ? (
            <Field
              label={
                kind === 'plan'
                  ? t('perp-order-price-after-trigger')
                  : t('perp-price')
              }
              value={price}
              onChange={(v) => {
                setPriceTouched(true);
                setPrice(v);
              }}
              placeholder={fmtPrice(lastPrice, inst?.tickSize)}
              error={fieldError('price')}
              {...priceFieldProps}
            />
          ) : kind === 'market' ? (
            <div className='rounded-md border border-input border-dashed px-2.5 py-2 text-[11px] text-muted-foreground'>
              {tNodes(
                'perp-fills-immediately-against-opposing-quote-reference',
                {
                  v0: (
                    <span className='font-mono text-foreground'>
                      {fmtPrice(lastPrice, inst?.tickSize)}
                    </span>
                  ),
                },
              )}
            </div>
          ) : null}

          <Field
            label={qtyBasisLabel}
            value={qty}
            onChange={(v) => {
              if (qtyInputRe.test(v)) setQty(v);
            }}
            placeholder='0'
            error={fieldError('qty')}
            inputTip={
              lossUnit
                ? t('perp-loss-qty-tip-v0-v1-v2', {
                    v0: `${defaultLoss} ${quote}`,
                    v1: `${stopPct}%`,
                    v2: rewardRisk,
                  })
                : undefined
            }
            suffix={perpQtyUnitLabel(qtyUnit, { base, quote })}
            prefix={
              <Select
                value={qtyUnit}
                onValueChange={(v) => changeQtyUnit(v as PerpQtyUnit)}
              >
                <SelectTrigger
                  aria-label={t('perp-order-basis')}
                  className='tap-area h-auto pointer-coarse:min-h-7 shrink-0 gap-0.5 rounded-none border-0 border-input border-r bg-transparent py-0 pr-1.5 pl-0 text-[11px] text-muted-foreground hover:text-foreground [&_svg]:size-3'
                >
                  <span className='flex min-w-0 items-center gap-0.5'>
                    {qtyBasisLabel}
                    <InlineInfo text={qtyNotes ?? ''} />
                  </span>
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectLabel>{t('perp-order-size')}</SelectLabel>
                    {qtyUnits
                      .filter((u) => !isPerpMoneyUnit(u))
                      .map((u) => (
                        <SelectItem key={u} value={u}>
                          {perpQtyUnitLabel(u, { base, quote })}
                        </SelectItem>
                      ))}
                  </SelectGroup>
                  <SelectSeparator />
                  <SelectGroup>
                    <SelectLabel>
                      {tNodes('perp-order-cost-quote', { quote })}
                    </SelectLabel>
                    <SelectItem value='cost'>{quote}</SelectItem>
                  </SelectGroup>
                  {qtyUnits.includes('loss') ? (
                    <>
                      <SelectSeparator />
                      <SelectGroup>
                        <SelectLabel>
                          {tNodes('perp-order-loss-quote', { quote })}
                        </SelectLabel>
                        <SelectItem value='loss'>
                          {`${t('perp-loss-amount')} ${quote}`}
                        </SelectItem>
                      </SelectGroup>
                    </>
                  ) : null}
                </SelectContent>
              </Select>
            }
          />
          <div className='grid grid-cols-4 gap-1'>
            {QTY_PERCENTS.map((p) => (
              <button
                key={p}
                type='button'
                disabled={!(maxQty > 0)}
                onClick={() => setQty(qtyValueInUnit((maxQty * p) / 100))}
                className='pointer-coarse:min-h-7 rounded border border-input py-0.75 text-[10px] text-muted-foreground hover:border-primary hover:text-primary disabled:cursor-not-allowed disabled:opacity-40'
              >
                {p}%
              </button>
            ))}
          </div>

          {lossUnit ? (
            <div className='flex pointer-coarse:min-h-9 items-center justify-between gap-2 rounded-md border border-input bg-card px-2.5 py-1.5 text-xs'>
              <span className='flex min-w-0 items-center gap-1'>
                <span className='truncate'>
                  {t('perp-quick-loss-note-v0-v1', {
                    v0: `${stopPct}%`,
                    v1: rewardRisk,
                  })}
                </span>
                <InfoTip
                  adjacent
                  text={
                    <span className='flex flex-col gap-1'>
                      {lossHintLines.map((line) => (
                        <span key={line}>{line}</span>
                      ))}
                    </span>
                  }
                />
              </span>
              <button
                type='button'
                aria-label={t('perp-loss-edit-stop-pct-reward-risk')}
                onClick={() => setStopPctSettingsOpen(true)}
                className='tap-h shrink-0 text-primary hover:underline'
              >
                {t('perp-loss-edit')}
              </button>
            </div>
          ) : (
            <>
              <Select
                value={templateId}
                disabled={reducing}
                onValueChange={(v) => {
                  if (v === TEMPLATE_MANAGE_ID)
                    void navigate('/sl-tp-templates', {
                      state: breadcrumbState({
                        label: t('order-contract'),
                        to: '/perps',
                      }),
                    });
                  else if (v === TEMPLATE_ADHOC_ID) setAdhocOpen(true);
                  else setTemplateChoice(v);
                }}
              >
                <SelectTrigger
                  className={cn(
                    'w-full justify-between px-2.5 text-xs',
                    fieldError('template') && 'border-destructive',
                  )}
                >
                  <span className='flex min-w-0 items-center gap-2'>
                    <SelectValue placeholder={t('perp-tp-sl')} />
                    {previewTemplateOption ? (
                      // biome-ignore lint/a11y/useSemanticElements: the outside is already a <button> (Radix trigger); a second can't nest
                      // biome-ignore lint/a11y/useKeyWithClickEvents: the keyboard uses the "详情" (Details) button, see above
                      <span
                        role='button'
                        tabIndex={-1}
                        aria-label={t('tpsl-tp-sl-details')}
                        onPointerDown={(e) => {
                          e.stopPropagation();
                          e.preventDefault();
                        }}
                        onClick={(e) => {
                          e.stopPropagation();
                          setTpslDetailOpen(true);
                        }}
                        className='-my-1.5 shrink-0 cursor-pointer px-1 py-1.5 text-faint hover:text-foreground'
                      >
                        <Info size={14} />
                      </span>
                    ) : null}
                  </span>
                </SelectTrigger>
                <SelectContent>
                  <TemplateSelectBody
                    head={
                      <SelectItem value='none'>{t('perp-no-tp-sl')}</SelectItem>
                    }
                    adhocId={adhoc?.template.id}
                  >
                    {perpTemplates.map((tpl) => {
                      const reason = perpTemplateUnusableReason(tpl);
                      return (
                        <SelectItem
                          key={tpl.id}
                          value={tpl.id}
                          disabled={Boolean(reason)}
                        >
                          {tpl.name}
                          {reason ? t('option-reason', { reason }) : ''}
                        </SelectItem>
                      );
                    })}
                  </TemplateSelectBody>
                </SelectContent>
              </Select>
              {fieldError('template') ? (
                <div className='text-[10px] text-destructive leading-snug'>
                  {fieldError('template')}
                </div>
              ) : null}
              {!reducing && unusableDefault && templateChoice === null ? (
                <div className='text-[10px] text-warning leading-snug'>
                  {tNodes('perp-default-strategy-v0-v1-so-not', {
                    v0: unusableDefault.name,
                    v1: perpTemplateUnusableReason(unusableDefault),
                  })}
                </div>
              ) : null}
            </>
          )}
          {planTpslCarrier === 'platform' ? (
            <div className='text-[10px] text-muted-foreground leading-snug'>
              {PERP_PLAN_PLATFORM_TPSL_HINT}
            </div>
          ) : null}
          {canReduceOnly ? (
            <label className='flex pointer-coarse:min-h-9 w-fit cursor-pointer items-center gap-2 py-0.5 text-xs'>
              <input
                type='checkbox'
                checked={reduceOnly}
                onChange={(e) => setReduceOnly(e.target.checked)}
                className='size-3.5 accent-primary'
              />
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type='button'
                    className='cursor-help underline decoration-faint decoration-dotted underline-offset-2'
                  >
                    {t('order-reduce-only')}
                  </button>
                </TooltipTrigger>
                <TooltipContent
                  side='top'
                  align='start'
                  className='max-w-64 leading-relaxed'
                >
                  {t('perp-reduce-only-order-can-only-decrease')}
                </TooltipContent>
              </Tooltip>
            </label>
          ) : null}
          {!reducing && subLotStages.length > 0 ? (
            <div className='text-pretty text-[10px] text-warning leading-snug'>
              {t('tpsl-order-size-qty-base-stages-would', {
                qty: fmtSize(sharedOrderQty),
                base,
                stages: subLotStages
                  .map((s) => `${s.label}（${s.ratio}%）`)
                  .join('、'),
                min: fmtSize(Math.max(minSize, lotSize)),
                base_: base,
                min_: fmtSize(Math.max(minSize, lotSize)),
                base__: base,
              })}
            </div>
          ) : null}
          {reducing ? (
            <div className='text-[10px] text-faint leading-snug'>
              {t('perp-reduce-only-orders-carry-no-take')}
            </div>
          ) : null}
          {adhocOpen ? (
            <PerpAdhocTpslDialog
              exchange={exchange}
              symbol={symbol}
              tick={inst?.tickSize}
              anchor={tpslAnchor.price}
              anchorLabel={
                tpslAnchor.from === 'order'
                  ? t('order-order-price')
                  : tpslAnchor.from === 'trigger'
                    ? t('positions-trigger-price')
                    : tpslAnchor.from === 'bbo'
                      ? t('perp-bbo')
                      : tpslAnchor.from === 'mark'
                        ? t('order-mark-price')
                        : t('perp-last-price')
              }
              leverage={levFor(previewSide)}
              qty={orderQtyFor(previewSide)}
              side={previewSide}
              sideToggle={previewSideToggle}
              initial={adhoc ?? undefined}
              onConfirm={(next) => {
                setAdhoc(next);
                setTemplateChoice(next.template.id);
                setAdhocOpen(false);
              }}
              onClose={() => setAdhocOpen(false)}
            />
          ) : null}
          {stopPctSettingsOpen ? (
            <PerpTradeSettingsDialog
              initialTab='presets'
              onClose={() => setStopPctSettingsOpen(false)}
            />
          ) : null}
          {tpslDetailOpen && previewTemplateOption ? (
            <TpslTemplateDetailSheet
              option={previewTemplateOption}
              ctx={previewCtx}
              toolbar={previewSideToggle}
              onClose={() => setTpslDetailOpen(false)}
            />
          ) : null}
          {planNoticeOpen ? (
            <PlanOrderNoticeDialog onClose={() => setPlanNoticeOpen(false)} />
          ) : null}
          {leverageOpen && exchange !== undefined ? (
            <PerpLeverageDialog
              accountId={tradeAccountId}
              exchange={exchange}
              symbol={symbol}
              marginMode={marginMode}
              value={leverage}
              perSide={
                leverageQ.isPending
                  ? undefined
                  : leverageQ.data?.perSide === true
              }
              perSideKnown={leverageQ.data?.perSide !== undefined}
              maxLeverage={maxLeverage}
              availableMargin={available}
              price={effectivePrice}
              {...(kind !== 'plan' && markPrice > 0 ? { markPrice } : {})}
              marketOrder={marketExecution}
              quantity={sharedOrderQty}
              base={base}
              tickSize={inst?.tickSize}
              lotSize={lotSize}
              qtyDp={qtyDp}
              onConfirm={(next) => {
                setLeverage(next);
                setLeverageTouched(true);
                setLeverageOpen(false);
              }}
              onClose={() => setLeverageOpen(false)}
            />
          ) : null}

          {modeBlocked && eligibility ? (
            <AccountModeGate exchange={exchange} eligibility={eligibility} />
          ) : (
            <div className='mt-0.5 flex flex-col gap-3'>
              {reducing ? null : estimateBlock()}
              {exchange !== undefined ? (
                <TradeNoteOrderEntry
                  doc={noteDraft.doc}
                  onChange={noteDraft.set}
                  subtitle={displaySymbol(symbol)}
                />
              ) : null}
              {directionBlock('buy')}
              {directionBlock('sell')}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
