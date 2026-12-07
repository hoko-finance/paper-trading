import type {
  ConflictOrderRef,
  ExchangeId,
  NoviceOrderRequest,
  NoviceOrderResult,
  NoviceOrderTpslDeferred,
  OptionSettle,
  OptionUnderlying,
  ProOrderRequest,
  ProOrderScheduledResult,
} from '@hoko/schemas';
import { isPremiumAxisSource, isTpslLegProtected } from '@hoko/schemas';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useCallback, useState } from 'react';
import { toast } from 'react-toastify';
import { ModalSheet } from '@/components/modal-sheet';
import { joinSep, t } from '@/i18n';
import { tNodes } from '@/i18n/trans';
import { syncActivityAfterMutation } from '@/lib/activity-sync';
import { api, queryInit, requestTraceId } from '@/lib/api';
import { skippedStageText } from '@/lib/tpsl-skipped-stages';
import { type AccountScoped, useTradeAccountId } from '@/lib/trade-account';
import { labelOf } from '@/lib/trigger-source-labels';
import { truncTo } from '@/lib/truncate';
import { fmtDateMinute } from './display-time';

const ORDER_ERROR_TEXT: Record<string, string> = {
  audit_not_found: t('option-match-has-expired-run-again-before'),
  audit_not_matched: t('option-match-has-expired-run-again-before'),
  audit_mismatch: t('option-order-parameters-do-not-match-matched'),
  card_not_in_audit: t('option-candidates-have-changed-pick-again-before'),
  audit_expired: t('option-quote-over-15-minutes-old-run'),
  contract_expired: t('option-contract-has-expired-pick-another-expiry'),
  contract_not_found: t('perp-contract-has-delisted-not-tradable-pick'),
  invalid_quantity: t('perp-invalid-order-size-please-enter'),
  custom_price_required: t('option-enter-valid-custom-order-price'),
  exchange_not_supported: t('option-orders-not-supported-exchange-yet-okx'),
  no_exchange_account: t(
    'option-no-tradable-account-connected-connect-exchange',
  ),
  trade_permission_missing: t('perp-connected-api-key-lacks-trade-permission'),
  invalid_key: t('perp-api-key-no-longer-valid-connect'),
  ip_rejected: t('option-exchange-rejected-hokos-server-ip-add'),
  internal_error: t('perp-service-error-please-try-again-shortly'),
  no_liquidity: t('option-no-tradable-quote-book-please-try'),
  price_band_blocked: t('option-exchanges-price-band-opposing-quote-do'),
  stp_conflict: t('option-have-sell-order-contract-priced-fill'),
  no_position: t('option-no-matching-position-found-may-closed'),
  no_closable_quantity: t('option-not-enough-closable-size-close-orders'),
  close_in_progress: t('option-previous-close-contract-still-processing-wait'),
  template_not_found: t('perp-tp-sl-strategy-no-longer-exists'),
  template_scope_mismatch: t('tpsl-selected-strategy-does-not-apply-options'),
  template_mode_mismatch: t('option-selected-strategy-does-not-apply-view'),
  template_invalid: t('perp-selected-strategys-rules-unavailable-pick-another'),
  INSUFFICIENT_BALANCE: t('option-insufficient-balance-exchange-account'),
  MIN_SIZE_NOT_MET: t('perp-size-below-contracts-minimum-order-size'),
  MAX_SIZE_EXCEEDED: t('perp-size-exceeds-contracts-per-order-cap'),
  QTY_NOT_REPRESENTABLE: t('perp-size-does-not-match-contracts-step'),
  PRICE_OUT_OF_RANGE: t('perp-order-price-outside-exchanges-price-band'),
  INSTRUMENT_SUSPENDED: t('option-option-contract-halted'),
  INSTRUMENT_NOT_FOUND: t(
    'option-option-contract-doesnt-exist-current-trading',
  ),
  OPTION_TRADING_NOT_ACTIVATED: t(
    'option-options-trading-not-activated-exchange-account-yet',
  ),
  AMEND_NO_CHANGE: t('perp-new-price-size-matches-current-order'),
  no_changes: t('option-neither-price-nor-size-changed-adjust'),
  DUPLICATE_CLIENT_ORDER_ID: t('perp-order-may-already-have-submitted-do'),
  pre_write_timeout: t('tpsl-exchange-timed-out-nothing-sent-safe'),
  REDUCE_ONLY_CONFLICT: t('option-close-size-exceeds-what-closable-close'),
  close_at_in_past: t('option-scheduled-close-time-has-passed-pick'),
  close_at_after_expiry: t(
    'option-scheduled-close-cannot-later-than-contracts',
  ),
  exchange_market_unavailable: t(
    'option-exchange-market-data-connection-unhealthy-so',
  ),
  not_cancelable: t('order-conditional-order-has-already-triggered-has'),
  idempotency_conflict: t(
    'option-submission-reuses-earlier-order-token-different',
  ),
  protective_order_pending: t('option-tp-sl-order-hoko-just-placed'),
  self_cross_unresolved: t('option-sell-orders-would-fill-against-one'),
  premium_reference_unavailable: t(
    'option-no-usable-mark-price-reference-contract',
  ),
  premium_last_reference_unavailable: t(
    'option-contract-has-never-traded-so-cannot',
  ),
  price_option_required: t('option-pick-order-price-mode'),
  POST_ONLY_WOULD_TAKE: t('option-post-only-failed-order-would-have'),
};

function orderErrorMessage(
  status: number,
  code: string | undefined,
  detail?: string,
): string {
  if (code === 'validation_failed') {
    return detail
      ? t('option-invalid-request-v0', { v0: detail })
      : t('option-invalid-request-check-form-try-again');
  }
  if (code && ORDER_ERROR_TEXT[code]) return ORDER_ERROR_TEXT[code];
  if (status === 429) return t('perp-too-many-requests-please-try-again');
  if (status === 422)
    return t('option-order-rejected-v0', { v0: code ?? 'unknown' });
  return t('perp-exchange-temporarily-unavailable-v0-please-try', {
    v0: code ? t('option-code', { code }) : '',
  });
}

type OrderResponse = {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
};

type OrderSuccessBody<R> = R extends { ok: true; json(): Promise<infer B> }
  ? B
  : never;

export class OrderError extends Error {
  constructor(
    message: string,
    readonly code: string | undefined,
    readonly body: {
      canceledConflictOrders?: ConflictOrderRef[];
      skippedProtective?: ConflictOrderRef[];
    },
    readonly status?: number,
    readonly traceId?: string,
  ) {
    super(message);
    this.name = 'OrderError';
  }

  get stpNotice(): { highlight: string; text: string } | undefined {
    if (this.code !== 'self_cross_unresolved') return undefined;
    const canceled = this.body.canceledConflictOrders ?? [];
    return canceled.length
      ? {
          highlight: t('option-canceled-length-sell-order-crossed-one', {
            length: canceled.length,
          }),
          text: t('option-but-order-still-not-placed-best'),
        }
      : {
          highlight: t('option-nothing-canceled'),
          text: t('option-nothing-placed-clearing-pass-did-not'),
        };
  }
}

async function unwrapOrder<R extends OrderResponse>(
  res: R,
): Promise<OrderSuccessBody<R>> {
  const body = (await res.json().catch(() => undefined)) as
    | Record<string, unknown>
    | undefined;
  if (!res.ok || !body || 'error' in body) {
    const err = body as
      | {
          error?: unknown;
          message?: unknown;
          canceledConflictOrders?: ConflictOrderRef[];
          skippedProtective?: ConflictOrderRef[];
        }
      | undefined;
    const code = typeof err?.error === 'string' ? err.error : undefined;
    const detail = typeof err?.message === 'string' ? err.message : undefined;
    throw new OrderError(
      orderErrorMessage(res.status, code, detail),
      code,
      {
        ...(err?.canceledConflictOrders?.length
          ? { canceledConflictOrders: err.canceledConflictOrders }
          : {}),
        ...(err?.skippedProtective?.length
          ? { skippedProtective: err.skippedProtective }
          : {}),
      },
      res.status,
      requestTraceId(res as unknown as Response),
    );
  }
  return body as OrderSuccessBody<R>;
}

export function OrderErrorNotice({ error }: { error: Error }) {
  const stp = error instanceof OrderError ? error : undefined;
  const notice = stp?.stpNotice;
  const canceled = stp?.body.canceledConflictOrders ?? [];
  const skipped = stp?.body.skippedProtective ?? [];
  return (
    <div className='mt-3 rounded-md bg-destructive-muted px-3 py-2 text-destructive text-xs leading-relaxed'>
      {notice ? (
        <span>
          <span className='font-semibold'>{notice.highlight}</span>
          {notice.text}
        </span>
      ) : (
        error.message
      )}
      {canceled.length > 0 && (
        <div className='mt-1.5'>
          <div className='font-semibold'>
            {tNodes('option-canceled-orders-v0', { v0: canceled.length })}
          </div>
          <ul className='mt-0.5 font-mono text-[11px]'>
            {canceled.map((o) => (
              <li key={o.exchangeOrderId}>
                #{o.exchangeOrderId}
                {o.price ? ` @ ${o.price}` : ''}
                {o.remnant
                  ? t('option-remnant-left', { remnant: o.remnant })
                  : ''}
              </li>
            ))}
          </ul>
        </div>
      )}
      {skipped.length > 0 && (
        <div className='mt-1.5'>
          <div className='font-semibold'>
            {tNodes('option-tp-sl-orders-left-place-v0', {
              v0: skipped.length,
            })}
          </div>
          <ul className='mt-0.5 font-mono text-[11px]'>
            {skipped.map((o) => (
              <li key={o.exchangeOrderId}>
                #{o.exchangeOrderId}
                {o.price ? ` @ ${o.price}` : ''}
                {o.remnant
                  ? t('option-remnant-left', { remnant: o.remnant })
                  : ''}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

export type ProOrderPlaceResult = NoviceOrderResult | ProOrderScheduledResult;

function useOrderInvalidate() {
  const queryClient = useQueryClient();
  return () => syncActivityAfterMutation(queryClient, ['option']);
}

export function useOptionMaxAvail(
  exchange: ExchangeId | undefined,
  symbol: string | undefined,
) {
  const accountId = useTradeAccountId(exchange);
  return useQuery({
    queryKey: ['option-max-avail', exchange, accountId, symbol],
    queryFn: async ({ signal }) => {
      const res = await api.options['max-avail'].$get(
        {
          query: {
            exchange: exchange as ExchangeId,
            ...(accountId ? { accountId } : {}),
            symbol: symbol as string,
          },
        },
        queryInit(signal),
      );
      if (!res.ok) throw new Error(t('option-failed-load-buying-limit'));
      return res.json();
    },
    enabled: exchange !== undefined && !!symbol,
    staleTime: 5_000,
    refetchInterval: 10_000,
    retry: false,
  });
}

export function useOptionEligibility(exchange: ExchangeId | undefined) {
  const accountId = useTradeAccountId(exchange);
  const q = useQuery({
    queryKey: ['option-eligibility', exchange, accountId],
    queryFn: async ({ signal }) => {
      const res = await api.options.eligibility.$get(
        {
          query: {
            exchange: exchange as ExchangeId,
            ...(accountId ? { accountId } : {}),
          },
        },
        queryInit(signal),
      );
      if (!res.ok)
        throw new Error(t('option-failed-load-options-trading-eligibility'));
      return res.json();
    },
    enabled: exchange !== undefined,
    staleTime: 30_000,
    refetchInterval: 60_000,
    retry: false,
  });
  return { blocked: q.data?.eligible === false };
}

export function OptionEligibilityGate() {
  return (
    <div className='mt-3 rounded-md border border-warning/40 bg-warning/8 px-3 py-2.5 text-[11px] text-warning leading-relaxed'>
      {t('option-options-trading-not-activated-exchange-account')}
    </div>
  );
}

export function usePlaceNoviceOrder() {
  const invalidate = useOrderInvalidate();
  return useMutation({
    mutationKey: ['option_novice_order'],
    mutationFn: async (
      req: Omit<NoviceOrderRequest, 'match'> & {
        match: AccountScoped<NoviceOrderRequest['match']>;
      },
    ) =>
      unwrapOrder(
        await api.options.orders.$post(
          { json: req },
          { headers: { 'Idempotency-Key': crypto.randomUUID() } },
        ),
      ),
    onSuccess: invalidate,
  });
}

export function isDeterministicOptionReject(e: unknown): boolean {
  return (
    e instanceof OrderError &&
    e.code !== undefined &&
    e.status !== undefined &&
    e.status < 500
  );
}

export function useProOrderIdempotencyKey(): {
  key: string;
  renew: () => void;
  onSubmitError: (e: unknown) => void;
} {
  const [key, setKey] = useState(() => crypto.randomUUID());
  const renew = useCallback(() => setKey(crypto.randomUUID()), []);
  const onSubmitError = useCallback(
    (e: unknown) => {
      if (isDeterministicOptionReject(e)) renew();
    },
    [renew],
  );
  return { key, renew, onSubmitError };
}

export function usePlaceProOrder() {
  const invalidate = useOrderInvalidate();
  return useMutation({
    mutationKey: ['option_pro_order'],
    mutationFn: async (args: {
      req: AccountScoped<ProOrderRequest>;
      idempotencyKey?: string;
    }) =>
      unwrapOrder(
        await api.options['pro-orders'].$post(
          { json: args.req },
          args.idempotencyKey
            ? { headers: { 'Idempotency-Key': args.idempotencyKey } }
            : undefined,
        ),
      ),
    onSuccess: invalidate,
  });
}

function cancelErrorMessage(status: number, code: string | undefined): string {
  if (code === 'order_gone')
    return t('perp-order-already-filled-canceled-list-has');
  if (code && ORDER_ERROR_TEXT[code]) return ORDER_ERROR_TEXT[code];
  if (status === 429) return t('perp-too-many-requests-please-try-again');
  return t('option-cancel-failed-v0-please-try-again', {
    v0: code ? t('option-code', { code }) : '',
  });
}

export function useCancelOptionOrder() {
  const invalidate = useOrderInvalidate();
  return useMutation({
    mutationKey: ['option_order_cancel'],
    mutationFn: async (req: {
      exchange: ExchangeId;
      accountId: string | undefined;
      symbol: string;
      orderId: string;
    }) => {
      const res = await api.options.orders.cancel.$post({ json: req });
      if (!res.ok) {
        const body = await res.json().catch(() => undefined);
        const code = body && 'error' in body ? body.error : undefined;
        if (code === 'order_gone') invalidate();
        throw new Error(cancelErrorMessage(res.status, code));
      }
      return res.json();
    },
    onSuccess: () => {
      invalidate();
      toast.success(t('perp-order-canceled'));
    },
    onError: (e: Error) => toast.error(e.message),
  });
}

function amendErrorMessage(status: number, code: string | undefined): string {
  if (code === 'order_gone')
    return t('perp-order-already-filled-canceled-list-has');
  if (code && ORDER_ERROR_TEXT[code]) return ORDER_ERROR_TEXT[code];
  if (status === 429) return t('perp-too-many-requests-please-try-again');
  return t('option-amend-failed-v0-please-try-again', {
    v0: code ? t('option-code', { code }) : '',
  });
}

class AmendOutcomeUnknownError extends Error {}

export function useAmendOptionOrder() {
  const invalidate = useOrderInvalidate();
  return useMutation({
    mutationKey: ['option_order_amend'],
    mutationFn: async (req: {
      exchange: ExchangeId;
      accountId: string | undefined;
      symbol: string;
      orderId: string;
      newPrice?: string;
      newQuantity?: string;
    }) => {
      const res = await api.options.orders.amend.$post({ json: req });
      if (!res.ok) {
        const body = await res.json().catch(() => undefined);
        const code = body && 'error' in body ? body.error : undefined;
        if (body && 'ackUnknown' in body && body.ackUnknown === true) {
          invalidate();
          throw new AmendOutcomeUnknownError(
            t('perp-amend-outcome-unknown-refreshed'),
          );
        }
        if (code === 'order_gone') invalidate();
        throw new Error(amendErrorMessage(res.status, code));
      }
      return res.json();
    },
    onSuccess: () => {
      invalidate();
      toast.success(t('option-order-amended'));
    },
    onError: (e: Error) =>
      e instanceof AmendOutcomeUnknownError
        ? toast.warning(e.message)
        : toast.error(e.message),
  });
}

function closeErrorMessage(status: number, code: string | undefined): string {
  if (code && ORDER_ERROR_TEXT[code]) return ORDER_ERROR_TEXT[code];
  if (status === 429) return t('perp-too-many-requests-please-try-again');
  return t('option-close-failed-v0-please-try-again', {
    v0: code ? t('option-code', { code }) : '',
  });
}

export interface CloseOptionPositionRequest {
  exchange: ExchangeId;
  accountId: string | undefined;
  symbol: string;
  positionSide: 'long' | 'short';
  baseQty: string;
  contracts?: string;
  marginMode?: 'cross' | 'isolated';
  price?: string;
  execution?: 'limit' | 'market';
}

export function useCloseOptionPosition() {
  const invalidate = useOrderInvalidate();
  return useMutation({
    mutationKey: ['option_position_close'],
    mutationFn: async (req: CloseOptionPositionRequest) => {
      const res = await api.options.positions.close.$post(
        { json: req },
        { headers: { 'Idempotency-Key': crypto.randomUUID() } },
      );
      if (!res.ok) {
        const body = await res.json().catch(() => undefined);
        const code = body && 'error' in body ? body.error : undefined;
        throw new Error(closeErrorMessage(res.status, code));
      }
      return res.json();
    },
    onSuccess: (data, req) => {
      invalidate();
      const conflictNote = data.canceledConflicts
        ? t(
            'option-canceledconflicts-opposing-order-contract-canceled-automatically',
            { canceledConflicts: data.canceledConflicts },
          )
        : '';
      if (req.execution !== 'market') {
        toast.success(
          t('option-close-order-placed-view-cancel-under', {
            conflictNote,
          }),
        );
        return;
      }
      if (data.filledQuantity === undefined) {
        toast.success(
          t('option-market-close-submitted-anything-unfilled-canceled', {
            conflictNote,
          }),
        );
        return;
      }
      const unit = req.contracts ? t('option-contract') : '';
      if (data.status === 'filled') {
        toast.success(
          t('option-market-close-filled-completely-filledquantity-unit', {
            filledQuantity: data.filledQuantity,
            unit,
            v2: data.avgFillPrice
              ? t('option-avg-avgfillprice', {
                  avgFillPrice: data.avgFillPrice,
                })
              : '',
            conflictNote,
          }),
        );
      } else if (Number(data.filledQuantity) > 0) {
        toast.warning(
          t('option-market-close-partially-filled-filledquantity-quantity', {
            filledQuantity: data.filledQuantity,
            quantity: data.quantity,
            unit,
            conflictNote,
          }),
        );
      } else {
        toast.error(
          t('option-market-close-did-not-fill-lack', { conflictNote }),
        );
      }
    },
    onError: (e: Error) => toast.error(e.message),
  });
}

export const OPEN_ORDER_STATUS_TEXT: Record<
  NoviceOrderResult['status'],
  string
> = {
  pending: t('order-open'),
  open: t('order-open'),
  partiallyFilled: t('order-partially-filled'),
  filled: t('order-filled'),
  canceled: t('order-canceled'),
  rejected: t('order-rejected'),
  expired: t('order-expired'),
};

export const ORDER_STATUS_TEXT: Record<NoviceOrderResult['status'], string> = {
  pending: t('option-submitted-waiting-exchange'),
  open: t('option-resting-waiting-fill'),
  partiallyFilled: t('option-partially-filled'),
  filled: t('option-filled'),
  canceled: t('option-canceled'),
  rejected: t('option-rejected-exchange'),
  expired: t('order-expired'),
};

export function orderStatusLine(placed: NoviceOrderResult): string {
  const status = ORDER_STATUS_TEXT[placed.status];
  const ttl = placed.ttlMinutes;
  if (!ttl) return status;
  switch (placed.status) {
    case 'pending':
    case 'open':
      return t('option-status-canceled-automatically-if-not-filled', {
        status,
        ttl,
      });
    case 'partiallyFilled':
      return t('option-status-unfilled-remainder-canceled-after-ttl', {
        status,
        ttl,
      });
    default:
      return status;
  }
}

export const TPSL_LEG_NAME = {
  takeProfit: t('perp-take-profit'),
  stopLoss: t('perp-stop-loss'),
} as const;
export const TPSL_DEFER_TEXT: Record<
  NoviceOrderTpslDeferred['reason'],
  string
> = {
  cross_instrument_source: t(
    'option-spot-perp-underlying-trigger-source-cannot',
  ),
  premium_last_source: t('option-option-last-price-trigger-source-runs'),
  absolute_trigger_price: t(
    'tpsl-trigger-entered-price-executed-platform-side',
  ),
  staged_execution: t('option-staged-execution-cannot-attached-exchange-order'),
  trailing_execution: t(
    'option-trailing-execution-cannot-attached-exchange-order',
  ),
  sl_beyond_max_loss: t('option-stop-distance-beyond-premium-cap-maximum'),
  native_attach_unsupported: t('option-exchange-did-not-accept-attached-tp'),
  market_execution: t('option-market-execution-monitored-hoko-which-crosses'),
  post_attach: t('option-attached-after-order-placed-executed-under'),
  breakeven_requires_platform: t('option-break-even-stop-enabled-so-all'),
  carrier_exclusive: t('option-both-legs-one-strategy-must-executed'),
  entry_trigger_order: t('option-tp-sl-created-under-hoko-monitoring'),
  rule_unusable: t('option-strategy-rules-could-not-turned-into'),
  platform_create_failed: t('option-hoko-side-conditional-order-could-not'),
};

const fmtUsd = (n: number, dp = 2) =>
  truncTo(n, dp).toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: dp,
  });

export function OrderConfirmShell({
  onClose,
  closable,
  children,
}: {
  onClose: () => void;
  closable: boolean;
  children: ReactNode;
}) {
  return (
    <ModalSheet onClose={onClose} closable={closable} className='md:w-105'>
      <div className='overflow-y-auto px-4.5 pt-2.5 pb-[max(1rem,env(safe-area-inset-bottom))] md:pt-4.5 md:pb-4.5'>
        {children}
      </div>
    </ModalSheet>
  );
}

export function OrderPlacedView({
  placed,
  asset,
  settle,
  coinPrice,
  onClose,
  onViewOrders,
}: {
  placed: NoviceOrderResult;
  asset: OptionUnderlying;
  settle: OptionSettle;
  coinPrice: number;
  onClose: () => void;
  onViewOrders?: () => void;
}) {
  const qty = Number(placed.quantity);
  const multiplier = qty > 0 ? Number(placed.baseQty) / qty : 0;
  const pxUsd =
    (settle === 'usd'
      ? Number(placed.price)
      : Number(placed.price) * coinPrice) * multiplier;
  const tpsl = placed.tpsl;

  const deferredLegs = tpsl?.deferred ?? [];
  const platformLegs = deferredLegs.filter(
    (d) => d.reason !== 'sl_beyond_max_loss' && isTpslLegProtected(d.reason),
  );
  const unprotectedLegs = deferredLegs.filter(
    (d) => !isTpslLegProtected(d.reason),
  );
  const skippedStages = tpsl?.skippedStages ?? [];
  const tpslHeadline = ((): { text: string; className: string } => {
    const live = [
      ...new Set([
        ...(tpsl?.attached ?? []).map((l) => l.leg),
        ...platformLegs.map((d) => d.leg),
      ]),
    ];
    if (!live.length) {
      return unprotectedLegs.length
        ? { text: t('option-inactive'), className: 'text-destructive' }
        : { text: t('option-could-not-attached'), className: 'text-warning' };
    }
    const names = live.map((l) => TPSL_LEG_NAME[l]).join(joinSep());
    const where = !platformLegs.length
      ? t('option-attached-order')
      : (tpsl?.attached.length ?? 0) > 0
        ? t('option-active-exchange-plus-hoko-monitoring')
        : t('option-executed-under-hoko-monitoring');
    return {
      text: `${names}${where}`,
      className:
        unprotectedLegs.length || skippedStages.length
          ? 'text-warning'
          : 'text-primary',
    };
  })();

  return (
    <>
      <div className='mb-1 flex items-center gap-2 font-bold text-base'>
        {tNodes('option-order-submitted-v0', {
          v0: placed.simulated && (
            <span className='rounded bg-secondary px-1.5 py-0.5 font-semibold text-[10px] text-warning'>
              {t('shell-demo')}
            </span>
          ),
        })}
      </div>
      <div className='mb-3.5 text-[11px] text-muted-foreground'>
        {orderStatusLine(placed)}
      </div>
      <div className='flex flex-col gap-2 rounded-[10px] border border-input bg-background p-3.5 text-[13px]'>
        <div className='flex justify-between'>
          <span className='text-muted-foreground'>{t('order-contract')}</span>
          <span className='font-mono font-semibold text-xs'>
            {placed.ref.symbol}
          </span>
        </div>
        <div className='flex justify-between'>
          <span className='text-muted-foreground'>{t('positions-orders')}</span>
          <span className='font-mono'>
            {tNodes('option-limit-v0-contract-v1-contract-v2', {
              v0: pxUsd > 0 ? `$${fmtUsd(pxUsd)}` : placed.price,
              v1: placed.quantity,
              v2: placed.baseQty,
              asset,
            })}
          </span>
        </div>
        {tpsl ? (
          <div className='flex flex-col gap-1'>
            <div className='flex justify-between'>
              <span className='text-muted-foreground'>{t('tpsl-tp-sl')}</span>
              <span className={tpslHeadline.className}>
                {tpslHeadline.text}
              </span>
            </div>
            {tpsl.deferred.length > 0 && (
              <div className='text-right text-[11px] leading-relaxed'>
                {tpsl.deferred.map((d) => (
                  <div
                    key={d.leg}
                    className={
                      isTpslLegProtected(d.reason)
                        ? 'text-faint'
                        : 'text-warning'
                    }
                  >
                    {tNodes('option-v0-v1', {
                      v0: TPSL_LEG_NAME[d.leg],
                      v1: TPSL_DEFER_TEXT[d.reason],
                    })}
                  </div>
                ))}
                {platformLegs.length > 0 && (
                  <div className='text-faint'>
                    {t('option-above-executed-under-hoko-monitoring-view')}
                  </div>
                )}
                {unprotectedLegs.length > 0 && (
                  <div className='font-semibold text-destructive'>
                    {tNodes('option-v0-not-active-need-watch-leg', {
                      v0: unprotectedLegs
                        .map((d) => TPSL_LEG_NAME[d.leg])
                        .join(joinSep()),
                    })}
                  </div>
                )}
              </div>
            )}
            {skippedStages.length > 0 && (
              <div className='text-right font-semibold text-[11px] text-warning leading-relaxed'>
                {skippedStages.map((s) => (
                  <div key={`${s.leg}-${s.stage}`}>{skippedStageText(s)}</div>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className='flex justify-between'>
            <span className='text-muted-foreground'>{t('tpsl-tp-sl')}</span>
            <span className='text-muted-foreground'>{t('tpsl-not-set')}</span>
          </div>
        )}
      </div>
      <button
        type='button'
        onClick={onClose}
        className='mt-3.5 w-full rounded-lg bg-primary py-3 font-bold text-[15px] text-primary-foreground hover:brightness-108'
      >
        {t('option-done')}
      </button>
      {onViewOrders && (
        <button
          type='button'
          onClick={onViewOrders}
          className='mt-2 w-full py-1 text-center text-muted-foreground text-xs hover:text-foreground'
        >
          {t('option-see-open-orders-below')}
        </button>
      )}
    </>
  );
}

export function OrderScheduledView({
  scheduled,
  onClose,
  onViewConditionals,
}: {
  scheduled: ProOrderScheduledResult;
  onClose: () => void;
  onViewConditionals?: () => void;
}) {
  const trigger = scheduled.trigger;
  const src = labelOf(trigger);
  const priceText = isPremiumAxisSource(trigger.source)
    ? trigger.price
    : `$${fmtUsd(Number(trigger.price))}`;
  return (
    <>
      <div className='mb-1 flex items-center gap-2 font-bold text-base'>
        {tNodes('option-buy-trigger-set-v0', {
          v0: scheduled.simulated && (
            <span className='rounded bg-secondary px-1.5 py-0.5 font-semibold text-[10px] text-warning'>
              {t('shell-demo')}
            </span>
          ),
        })}
      </div>
      <div className='mb-3.5 text-[11px] text-muted-foreground'>
        {tNodes('option-nothing-has-submitted-exchange-yet-once', {
          basis: src,
          v1:
            trigger.direction === 'risesTo'
              ? t('option-rises')
              : t('option-falls'),
        })}
      </div>
      <div className='flex flex-col gap-2 rounded-[10px] border border-input bg-background p-3.5 text-[13px]'>
        <div className='flex justify-between'>
          <span className='text-muted-foreground'>{t('order-contract')}</span>
          <span className='font-mono font-semibold text-xs'>
            {scheduled.symbol}
          </span>
        </div>
        <div className='flex justify-between'>
          <span className='text-muted-foreground'>{t('option-trigger')}</span>
          <span className='font-mono text-xs'>
            {src} {trigger.direction === 'risesTo' ? '≥' : '≤'} {priceText}
          </span>
        </div>
        <div className='flex justify-between'>
          <span className='text-muted-foreground'>{t('option-buy-size')}</span>
          <span className='font-mono'>
            {tNodes('option-v0-contract', { v0: scheduled.quantity })}
          </span>
        </div>
        {scheduled.closeAt !== undefined && (
          <div className='flex justify-between'>
            <span className='text-muted-foreground'>
              {t('positions-scheduled-close')}
            </span>
            <span className='font-mono text-xs'>
              {fmtDateMinute(scheduled.closeAt)}
            </span>
          </div>
        )}
        <div className='flex justify-between'>
          <span className='text-muted-foreground'>{t('tpsl-tp-sl')}</span>
          <span
            className={
              scheduled.templateId ? 'text-primary' : 'text-muted-foreground'
            }
          >
            {scheduled.templateId
              ? t('option-strategy-takes-effect-once-trigger-fills')
              : t('tpsl-not-set')}
          </span>
        </div>
      </div>
      <button
        type='button'
        onClick={onClose}
        className='mt-3.5 w-full rounded-lg bg-primary py-3 font-bold text-[15px] text-primary-foreground hover:brightness-108'
      >
        {t('option-done')}
      </button>
      {onViewConditionals && (
        <button
          type='button'
          onClick={onViewConditionals}
          className='mt-2 w-full py-1 text-center text-muted-foreground text-xs hover:text-foreground'
        >
          {t('option-view-cancel-under-open-orders-below')}
        </button>
      )}
    </>
  );
}
