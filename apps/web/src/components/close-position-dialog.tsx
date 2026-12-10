import type { Position } from '@hoko/schemas';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { FillablePrice } from '@/components/fillable-price';
import { ModalSheet } from '@/components/modal-sheet';
import { InfoTip } from '@/components/stat-row';
import {
  useOptionBook,
  useOptionInstrument,
  useOptionQuote,
  useOptionWholeContracts,
} from '@/hooks/use-option-market';
import { t } from '@/i18n';
import { tNodes } from '@/i18n/trans';
import { snapToStep, snapToStepAtLeastOne } from '@/lib/grid';
import { rebaseTypedQty } from '@/lib/option-close-qty';
import {
  decStr,
  fmtMarkPx,
  fmtPx,
  fmtQty,
  fmtSignedPnl,
  isBullishOnUnderlying,
  parseOptionSymbol,
} from '@/lib/option-format';
import {
  useAmendOptionOrder,
  useCancelOptionOrder,
  type useCloseOptionPosition,
} from '@/lib/option-orders';
import {
  type AccountOrder,
  approxPnlUsdText,
  unfilledBase,
} from '@/lib/option-position-close';
import {
  fallbackPriceStep,
  optionPriceStep,
  optionPriceStepBelow,
} from '@/lib/option-tick';
import { decimalsOf } from '@/lib/price-format';
import { truncTo } from '@/lib/truncate';

const PERCENTS = [0, 25, 50, 75, 100];

export function ClosePositionDialog({
  position: p,
  exchangeName,
  pendingOrders = [],
  close,
  onClose,
}: {
  position: Position & { accountId: string };
  exchangeName: string;
  pendingOrders?: AccountOrder[];
  close: ReturnType<typeof useCloseOptionPosition>;
  onClose: () => void;
}) {
  const s = parseOptionSymbol(p.ref.symbol);
  const closeSide = p.side === 'long' ? 'sell' : 'buy';

  const hasLots = Number(p.contracts) > 0;
  const whole = useOptionWholeContracts(p.ref.exchange, p.ref.symbol);
  const showLots = hasLots && whole !== false;
  const held = showLots ? Number(p.contracts) : Number(p.quantity);
  const qtyUnit = showLots ? t('order-contracts-unit') : s.asset;
  const contractBase = hasLots ? Number(p.quantity) / Number(p.contracts) : 1;
  const multiplier = showLots ? contractBase : 1;
  const pendingCloseBase = pendingOrders.reduce(
    (sum, o) => sum + unfilledBase(o),
    0,
  );
  const pendingQty = pendingCloseBase > 0 ? pendingCloseBase / multiplier : 0;
  const rawTotal = held - pendingQty;
  const total = rawTotal < 1e-9 ? 0 : rawTotal;
  const noneClosable = pendingQty > 0 && total <= 0;

  const instQ = useOptionInstrument(p.ref.exchange, p.ref.symbol);
  const inst = instQ.data;
  const tickStr = inst?.tickSize;
  const baseStep =
    Number(tickStr) > 0 ? Number(tickStr) : fallbackPriceStep(s.unit);
  const priceDp = decimalsOf(
    tickStr && Number(tickStr) > 0 ? tickStr : String(baseStep),
  );
  const stepAt = useCallback(
    (v: number) => optionPriceStep(inst, v, baseStep),
    [inst, baseStep],
  );
  const stepBelow = (v: number) => optionPriceStepBelow(inst, v, baseStep);
  const lotBase = Number(inst?.lotSize);
  const qtyStep =
    lotBase > 0
      ? showLots
        ? lotBase / multiplier
        : lotBase
      : Number.isInteger(total)
        ? 1
        : 0.0001;
  const qtyDp = decimalsOf(decStr(qtyStep));

  const bookQ = useOptionBook(p.ref.exchange, p.ref.symbol);
  const levels = closeSide === 'sell' ? bookQ.data?.bids : bookQ.data?.asks;
  const counterPx = levels?.[0]?.[0];

  const uid = useId();
  const [price, setPrice] = useState('');
  const [priceTouched, setPriceTouched] = useState(false);
  const [qty, setQtyRaw] = useState(() => decStr(total));
  const [qtyTouched, setQtyTouched] = useState(false);
  const setQty = (v: string) => {
    setQtyTouched(true);
    setQtyRaw(v);
  };
  useEffect(() => {
    if (!qtyTouched) setQtyRaw(decStr(total));
  }, [total, qtyTouched]);
  const unitBaseRef = useRef(multiplier);
  useEffect(() => {
    const prev = unitBaseRef.current;
    unitBaseRef.current = multiplier;
    if (prev === multiplier || !qtyTouched) return;
    setQtyRaw((q) => rebaseTypedQty(q, prev, multiplier));
  }, [multiplier, qtyTouched]);

  useEffect(() => {
    if (!priceTouched && counterPx) {
      const px = Number(counterPx);
      setPrice(decStr(snapToStepAtLeastOne(px, stepAt(px), priceDp)));
    }
  }, [counterPx, priceTouched, stepAt, priceDp]);

  const setPriceTyped = (v: string) => {
    setPriceTouched(true);
    setPrice(v);
  };
  const setPriceSnapped = (v: number) => {
    setPriceTouched(true);
    setPrice(decStr(snapToStepAtLeastOne(v, stepAt(v), priceDp)));
  };
  const bumpPrice = (dir: 1 | -1) => {
    const base = Number(price) || Number(counterPx) || Number(p.markPrice) || 0;
    const from = snapToStepAtLeastOne(base, stepAt(base), priceDp);
    setPriceSnapped(from + dir * (dir > 0 ? stepAt(from) : stepBelow(from)));
  };

  const setPercent = (pct: number) => {
    if (pct >= 100) return setQty(decStr(total));
    const raw = snapToStep((total * pct) / 100, qtyStep, qtyDp);
    setQty(decStr(pct > 0 ? Math.max(raw, qtyStep) : 0));
  };

  const qtyNum = Number(qty);
  const priceNum = Number(price);
  const percent = total > 0 ? Math.min(100, (qtyNum / total) * 100) : 0;
  const overSize = qtyNum > total + qtyStep / 2;
  const qtyValid = qtyNum > 0 && !overSize;
  const priceValid = priceNum > 0;

  const priceStep = stepAt(priceNum);
  const snappedPrice = priceValid
    ? snapToStepAtLeastOne(priceNum, priceStep, priceDp)
    : 0;
  const priceOffGrid =
    priceValid && Math.abs(priceNum - snappedPrice) > priceStep / 1e6;

  const closeBaseQty =
    pendingQty === 0 && Math.abs(qtyNum - total) < qtyStep / 2
      ? p.quantity
      : decStr(qtyNum * multiplier);
  const estPnl =
    (snappedPrice - Number(p.entryPrice)) *
    Number(closeBaseQty) *
    (p.side === 'long' ? 1 : -1);
  const quoteQ = useOptionQuote(
    p.ref.exchange,
    p.ref.symbol,
    s.unit !== 'USD' ? inst?.option : undefined,
  );
  const spot = Number(quoteQ.data?.underlyingPrice);
  const estUsd = priceValid
    ? approxPnlUsdText(estPnl, s.unit, spot > 0 ? spot : undefined)
    : undefined;

  const marginMode =
    p.marginMode === 'cross' || p.marginMode === 'isolated'
      ? p.marginMode
      : undefined;
  const submitting = close.isPending;

  const submit = () => {
    close.mutate(
      {
        exchange: p.ref.exchange,
        accountId: p.accountId,
        symbol: p.ref.symbol,
        positionSide: p.side,
        baseQty: closeBaseQty,
        contracts: !hasLots
          ? undefined
          : showLots
            ? decStr(qtyNum)
            : closeBaseQty === p.quantity
              ? p.contracts
              : decStr(Number(closeBaseQty) / contractBase),
        marginMode,
        price: decStr(snappedPrice),
      },
      { onSuccess: onClose },
    );
  };

  return (
    <ModalSheet onClose={onClose} closable={!submitting} className='md:w-115'>
      <div className='shrink-0 border-border border-b px-4.5 py-3.5 font-bold text-[15px]'>
        {t('positions-close')}
      </div>

      <div className='flex flex-col gap-3.5 overflow-y-auto px-4.5 py-3.5 text-[13px]'>
        <div className='flex flex-wrap items-center gap-2'>
          <span className='font-mono font-semibold text-[13px]'>
            {p.ref.symbol}
          </span>
          <span
            className={`text-[11px] ${isBullishOnUnderlying(p.side, s.isPut) ? 'text-up' : 'text-down'}`}
          >
            {isBullishOnUnderlying(p.side, s.isPut)
              ? t('positions-long')
              : t('positions-short')}
            ·{s.kind}
          </span>
          <span className='rounded bg-secondary px-1.5 py-0.5 text-[10px] text-muted-foreground'>
            {exchangeName}
          </span>
          {marginMode && (
            <span className='rounded bg-secondary px-1.5 py-0.5 text-[10px] text-muted-foreground'>
              {marginMode === 'cross'
                ? t('positions-cross')
                : t('positions-isolated')}
            </span>
          )}
        </div>

        <div className='grid grid-cols-2 gap-2'>
          <div>
            <div className='text-[11px] text-faint'>
              {t('positions-mark-price')}
            </div>
            <FillablePrice
              value={fmtMarkPx(p.markPrice)}
              onClick={() => setPriceSnapped(Number(p.markPrice))}
            />
          </div>
          <div>
            <div className='text-[11px] text-faint'>
              {t('perp-avg-entry-price')}
            </div>
            <FillablePrice
              value={fmtPx(p.entryPrice)}
              onClick={() => setPriceSnapped(Number(p.entryPrice))}
            />
          </div>
        </div>

        <div>
          <label className='mb-1 block text-[12px]' htmlFor={`${uid}-px`}>
            {tNodes('positions-close-price-v0', { v0: s.unit })}
          </label>
          <div
            className={`flex items-stretch rounded-lg border bg-background ${
              priceOffGrid
                ? 'border-warning'
                : 'border-input focus-within:border-primary/60'
            }`}
          >
            <input
              id={`${uid}-px`}
              value={price}
              onChange={(e) => setPriceTyped(e.target.value)}
              onBlur={() => {
                if (priceOffGrid) setPriceSnapped(priceNum);
              }}
              inputMode='decimal'
              placeholder={
                counterPx ? fmtPx(counterPx) : t('order-enter-order-price')
              }
              className='min-w-0 flex-1 bg-transparent px-3 py-2.5 font-mono text-sm outline-none'
            />
            <div className='flex w-8 shrink-0 flex-col border-input border-l'>
              <button
                type='button'
                aria-label={t('order-one-tick-up')}
                onClick={() => bumpPrice(1)}
                className='flex flex-1 items-center justify-center text-muted-foreground hover:text-primary'
              >
                <ChevronUp size={12} />
              </button>
              <button
                type='button'
                aria-label={t('order-one-tick-down')}
                onClick={() => bumpPrice(-1)}
                className='flex flex-1 items-center justify-center border-input border-t text-muted-foreground hover:text-primary'
              >
                <ChevronDown size={12} />
              </button>
            </div>
          </div>
          {priceOffGrid ? (
            <div className='mt-1 text-[11px] text-warning'>
              {tNodes('order-must-multiple-v0-adjusted-v1', {
                v0: decStr(priceStep),
                v1: decStr(snappedPrice),
              })}
            </div>
          ) : (
            <div className='mt-1 text-[11px] text-faint'>
              {closeSide === 'sell'
                ? t('order-best-bid-price')
                : t('order-best-ask-price')}{' '}
              {counterPx ? (
                <FillablePrice
                  value={`${fmtPx(counterPx)} ${s.unit}`}
                  onClick={() => setPriceSnapped(Number(counterPx))}
                />
              ) : bookQ.isPending ? (
                t('shell-loading')
              ) : (
                t('positions-no-opposing-quote-book')
              )}
              {tickStr && (
                <span className='ml-2'>
                  {tNodes('positions-price-step-tickstr', {
                    tickStr: decStr(priceStep),
                  })}
                </span>
              )}
            </div>
          )}
        </div>

        <div>
          <label className='mb-1 block text-[12px]' htmlFor={`${uid}-qty`}>
            {tNodes('positions-close-size-qtyunit', { qtyUnit })}
          </label>
          <input
            id={`${uid}-qty`}
            value={qty}
            onChange={(e) => setQty(e.target.value)}
            inputMode='decimal'
            className='w-full rounded-lg border border-input bg-background px-3 py-2.5 font-mono text-sm outline-none focus:border-primary/60'
          />
          <input
            type='range'
            aria-label={t('positions-share-close')}
            min={0}
            max={100}
            step={1}
            value={Number.isFinite(percent) ? percent : 0}
            onChange={(e) => setPercent(Number(e.target.value))}
            className='mt-3 h-1 w-full cursor-pointer appearance-none rounded-full bg-input accent-primary'
          />
          <div className='mt-1.5 flex justify-between'>
            {PERCENTS.map((pct) => (
              <button
                key={pct}
                type='button'
                onClick={() => setPercent(pct)}
                className='text-[10px] text-faint hover:text-primary'
              >
                {pct}%
              </button>
            ))}
          </div>
        </div>

        <div className='flex flex-col gap-1 text-[12px]'>
          <div className='flex justify-between'>
            <span className='text-faint'>{t('positions-position-size')}</span>
            <span className='font-mono'>
              {fmtQty(String(held))} {qtyUnit}
            </span>
          </div>
          {pendingQty > 0 && (
            <>
              <div className='flex justify-between'>
                <span className='text-faint'>
                  {t('positions-close-orders-resting')}
                </span>
                <span className='font-mono text-warning'>
                  {fmtQty(decStr(pendingQty))} {qtyUnit}
                </span>
              </div>
              <div className='flex justify-between'>
                <span className='text-faint'>
                  {t('positions-closable-now')}
                </span>
                <span className='font-mono'>
                  {fmtQty(decStr(total))} {qtyUnit}
                </span>
              </div>
            </>
          )}
          <div className='flex justify-between'>
            <span className='text-faint'>{t('positions-estimated-pnl')}</span>
            <span
              className={`font-mono ${estPnl >= 0 ? 'text-up' : 'text-down'}`}
            >
              {priceValid ? fmtSignedPnl(estPnl, s.unit) : '—'}
            </span>
          </div>
          {estUsd && (
            <div className='flex items-center justify-end gap-1 text-[11px]'>
              <span
                className={`font-mono ${estPnl >= 0 ? 'text-up' : 'text-down'}`}
              >
                {estUsd}
              </span>
              <InfoTip
                text={t('order-converted-index-price-v0', {
                  v0: truncTo(spot, 2).toLocaleString('en-US', {
                    maximumFractionDigits: 2,
                  }),
                })}
              />
            </div>
          )}
        </div>

        {noneClosable && (
          <div className='text-[11px] text-warning'>
            {t('positions-close-orders-already-out-whole-position')}
          </div>
        )}
        {pendingOrders.length > 0 && (
          <PendingCloseOrders
            orders={pendingOrders}
            multiplier={multiplier}
            qtyUnit={qtyUnit}
            unit={s.unit}
            newPrice={priceValid ? decStr(snappedPrice) : undefined}
            onAmended={noneClosable ? onClose : undefined}
            disabled={submitting}
          />
        )}
        {overSize && !noneClosable && (
          <div className='text-[11px] text-warning'>
            {pendingQty > 0
              ? t('positions-size-exceeds-what-can-closed-right')
              : t('positions-size-exceeds-position-excess-would-open')}
          </div>
        )}
        <div className='text-[11px] text-faint leading-relaxed'>
          {t('positions-note-reduce-only-not-available-when')}
        </div>
      </div>

      <div className='shrink-0 border-border border-t px-4.5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]'>
        <div className='flex items-center gap-2'>
          <button
            type='button'
            disabled={submitting}
            onClick={onClose}
            className='flex-1 rounded-lg border border-input py-2.5 text-[13px] text-muted-foreground hover:text-foreground disabled:opacity-60'
          >
            {t('order-cancel')}
          </button>
          <button
            type='button'
            disabled={submitting || !qtyValid || !priceValid}
            onClick={submit}
            className='flex-[2] rounded-lg bg-primary py-2.5 font-semibold text-[13px] text-primary-foreground hover:brightness-108 disabled:opacity-60'
          >
            {submitting ? t('positions-closing') : t('positions-close')}
          </button>
        </div>
      </div>
    </ModalSheet>
  );
}

function PendingCloseOrders({
  orders,
  multiplier,
  qtyUnit,
  unit,
  newPrice,
  onAmended,
  disabled,
}: {
  orders: AccountOrder[];
  multiplier: number;
  qtyUnit: string;
  unit: string;
  newPrice: string | undefined;
  onAmended: (() => void) | undefined;
  disabled: boolean;
}) {
  const amend = useAmendOptionOrder();
  const cancel = useCancelOptionOrder();
  const busy = disabled || amend.isPending || cancel.isPending;
  const target = (o: AccountOrder) => ({
    exchange: o.ref.exchange,
    accountId: o.accountId,
    symbol: o.ref.symbol,
    orderId: o.orderId,
  });
  return (
    <div className='flex flex-col gap-1.5'>
      {orders.map((o) => {
        const samePrice =
          newPrice !== undefined && Number(newPrice) === Number(o.price);
        return (
          <div
            key={o.orderId}
            className='flex items-center gap-2 rounded-lg border border-border px-2.5 py-2 text-[12px]'
          >
            <div className='min-w-0 flex-1 font-mono'>
              <span className={o.side === 'buy' ? 'text-up' : 'text-down'}>
                {o.side === 'buy' ? t('order-buy') : t('order-sell')}
              </span>{' '}
              {o.price ? `${fmtPx(o.price)} ${unit}` : t('order-market')}
              <span className='text-faint'> · </span>
              {fmtQty(decStr(unfilledBase(o) / multiplier))} {qtyUnit}
            </div>
            <button
              type='button'
              disabled={busy || newPrice === undefined || samePrice}
              title={
                samePrice ? t('positions-order-already-at-price') : undefined
              }
              onClick={() =>
                amend.mutate(
                  { ...target(o), newPrice },
                  { onSuccess: () => onAmended?.() },
                )
              }
              className='shrink-0 rounded-md border border-primary/50 px-2 py-1 text-[11px] text-primary hover:bg-primary/10 disabled:opacity-50'
            >
              {t('positions-move-to-this-price')}
            </button>
            <button
              type='button'
              disabled={busy}
              onClick={() => cancel.mutate(target(o))}
              className='shrink-0 rounded-md border border-input px-2 py-1 text-[11px] text-muted-foreground hover:text-foreground disabled:opacity-50'
            >
              {t('confirm-cancel-order')}
            </button>
          </div>
        );
      })}
    </div>
  );
}
