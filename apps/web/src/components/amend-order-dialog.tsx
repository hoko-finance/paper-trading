import type { InstrumentMeta, Order, Position } from '@hoko/schemas';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { useId, useMemo, useState } from 'react';
import { FillablePrice } from '@/components/fillable-price';
import { ModalSheet } from '@/components/modal-sheet';
import { useOptionInstrument, useOptionQuote } from '@/hooks/use-option-market';
import { t } from '@/i18n';
import { tNodes } from '@/i18n/trans';
import { usePortfolio } from '@/lib/exchange-accounts';
import { snapToStep, snapToStepAtLeastOne } from '@/lib/grid';
import { decStr, fmtPx, fmtQty, parseOptionSymbol } from '@/lib/option-format';
import {
  type useAmendOptionOrder,
  useOptionMaxAvail,
} from '@/lib/option-orders';
import { balanceCcyOf } from '@/lib/option-settle-ccy';
import {
  fallbackPriceStep,
  optionPriceStep,
  optionPriceStepBelow,
} from '@/lib/option-tick';
import { decimalsOf } from '@/lib/price-format';
import { truncFixed, truncTo } from '@/lib/truncate';

const PERCENTS = [0, 25, 50, 75, 100];

export function AmendOrderDialog({
  order,
  orders,
  positions,
  exchangeName,
  amend,
  onClose,
}: {
  order: Order & { accountId: string };
  orders: Order[];
  positions: Position[];
  exchangeName: string;
  amend: ReturnType<typeof useAmendOptionOrder>;
  onClose: () => void;
}) {
  const instQ = useOptionInstrument(order.ref.exchange, order.ref.symbol);
  return (
    <ModalSheet
      onClose={onClose}
      closable={!amend.isPending}
      className='md:w-115'
    >
      <div className='shrink-0 border-border border-b px-4.5 py-3.5 font-bold text-[15px]'>
        {t('order-amend-order')}
      </div>
      {instQ.isPending ? (
        <div className='animate-pulse px-4.5 py-10 text-center text-faint text-xs'>
          {t('order-loading-contract-rules')}
        </div>
      ) : (
        <AmendForm
          order={order}
          orders={orders}
          positions={positions}
          meta={instQ.data}
          exchangeName={exchangeName}
          amend={amend}
          onClose={onClose}
        />
      )}
    </ModalSheet>
  );
}

function AmendForm({
  order: o,
  orders,
  positions,
  meta,
  exchangeName,
  amend,
  onClose,
}: {
  order: Order & { accountId: string };
  orders: Order[];
  positions: Position[];
  meta: InstrumentMeta | undefined;
  exchangeName: string;
  amend: ReturnType<typeof useAmendOptionOrder>;
  onClose: () => void;
}) {
  const s = parseOptionSymbol(o.ref.symbol);

  const tickStr = meta?.tickSize;
  const baseStep =
    Number(tickStr) > 0 ? Number(tickStr) : fallbackPriceStep(s.unit);
  const priceDp = decimalsOf(
    tickStr && Number(tickStr) > 0 ? tickStr : String(baseStep),
  );
  const stepAt = (v: number) => optionPriceStep(meta, v, baseStep);
  const stepBelow = (v: number) => optionPriceStepBelow(meta, v, baseStep);

  const ctMult =
    Number(meta?.contractMultiplier) > 0 ? Number(meta?.contractMultiplier) : 0;
  const hasLots = ctMult > 0;
  const qtyUnit = hasLots ? t('order-contracts-unit') : s.asset;
  const toLots = (base: number) => (hasLots ? base / ctMult : base);
  const lotBase = Number(meta?.lotSize);
  const qtyStep =
    lotBase > 0
      ? hasLots
        ? lotBase / ctMult
        : lotBase
      : Number.isInteger(toLots(Number(o.quantity)))
        ? 1
        : 0.0001;
  const qtyDp = decimalsOf(decStr(qtyStep));

  const totalQty = Number(decStr(toLots(Number(o.quantity))));
  const filledQty = Number(decStr(toLots(Number(o.filledQuantity))));

  const quoteQ = useOptionQuote(o.ref.exchange, o.ref.symbol, meta?.option);
  const quote = quoteQ.data;
  const spot = Number(quote?.underlyingPrice);
  const counterPx = o.side === 'buy' ? quote?.ask?.price : quote?.bid?.price;
  const isCoinSettle = s.unit !== 'USD';

  const uid = useId();
  const [price, setPrice] = useState(o.price ?? '');
  const [qty, setQty] = useState(() => decStr(toLots(Number(o.quantity))));

  const setPriceSnapped = (v: number) => {
    setPrice(decStr(snapToStepAtLeastOne(v, stepAt(v), priceDp)));
  };
  const bumpPrice = (dir: 1 | -1) => {
    const base = Number(price) || Number(counterPx) || 0;
    const from = snapToStepAtLeastOne(base, stepAt(base), priceDp);
    setPriceSnapped(from + dir * (dir > 0 ? stepAt(from) : stepBelow(from)));
  };

  const priceNum = Number(price);
  const qtyNum = Number(qty);
  const priceValid = priceNum > 0;

  const pxUsd = isCoinSettle ? priceNum * spot : priceNum;
  const priceIv =
    priceValid && meta?.option && spot > 0
      ? impliedVolFromPrice(
          pxUsd,
          spot,
          Number(meta.option.strike),
          (Number(meta.option.expiryTs) - Date.now()) / (365 * 86400e3),
          meta.option.type,
        )
      : undefined;

  const priceStep = stepAt(priceNum);
  const snappedPrice = priceValid
    ? snapToStepAtLeastOne(priceNum, priceStep, priceDp)
    : 0;
  const priceOffGrid =
    priceValid && Math.abs(priceNum - snappedPrice) > priceStep / 1e6;
  const snappedQty =
    qtyNum > 0 ? snapToStepAtLeastOne(qtyNum, qtyStep, qtyDp) : 0;
  const qtyOffGrid =
    qtyNum > 0 && Math.abs(qtyNum - snappedQty) > qtyStep / 1e6;

  const { data: portfolio } = usePortfolio();
  const rawSettle = meta?.settle ?? (isCoinSettle ? s.asset : undefined);
  const settleCcy = rawSettle
    ? balanceCcyOf(o.ref.exchange, rawSettle)
    : undefined;
  const balanceAvail = useMemo(() => {
    if (!settleCcy) return undefined;
    const accts = (portfolio?.accounts ?? []).filter(
      (a) => a.accountId === o.accountId && a.coinBalances,
    );
    if (!accts.length) return undefined;
    return accts.reduce(
      (sum, a) =>
        sum +
        (a.coinBalances ?? [])
          .filter((b) => b.currency === settleCcy)
          .reduce((acc, b) => acc + Number(b.available), 0),
      0,
    );
  }, [portfolio, o.accountId, settleCcy]);
  const maxAvailQ = useOptionMaxAvail(o.ref.exchange, o.ref.symbol);
  const availBal =
    maxAvailQ.data?.available !== undefined
      ? Number(maxAvailQ.data.available)
      : balanceAvail;
  const floorToQtyStep = (v: number) =>
    Number(decStr(Math.floor(v / qtyStep + 1e-9) * qtyStep));
  const effPrice = priceValid ? snappedPrice : Number(o.price) || 0;
  const perLotSettle = hasLots ? effPrice * ctMult : effPrice;
  // biome-ignore lint/correctness/useExhaustiveDependencies: floorToQtyStep/toLots are closures derived from qtyStep/ctMult; listing the latter is equivalent
  const maxQty = useMemo(() => {
    if (o.side === 'buy') {
      return availBal !== undefined && perLotSettle > 0
        ? Number(decStr(totalQty + floorToQtyStep(availBal / perLotSettle)))
        : undefined;
    }
    const longPos = positions.find(
      (p) =>
        p.ref.exchange === o.ref.exchange &&
        p.ref.symbol === o.ref.symbol &&
        p.side === 'long',
    );
    if (!longPos) return undefined;
    const otherPendingBase = orders
      .filter(
        (x) =>
          x.orderId !== o.orderId &&
          x.ref.exchange === o.ref.exchange &&
          x.ref.symbol === o.ref.symbol &&
          x.side === 'sell',
      )
      .reduce(
        (sum, x) =>
          sum + Math.max(0, Number(x.quantity) - Number(x.filledQuantity)),
        0,
      );
    const maxBase =
      Number(longPos.quantity) - otherPendingBase + Number(o.filledQuantity);
    return maxBase > 0 ? floorToQtyStep(toLots(maxBase)) : 0;
  }, [o, orders, positions, availBal, perLotSettle, totalQty, qtyStep, ctMult]);
  const sliderBase = maxQty !== undefined && maxQty > 0 ? maxQty : totalQty;

  const setPercent = (pct: number) => {
    if (pct >= 100) return setQty(decStr(sliderBase));
    const raw = snapToStep((sliderBase * pct) / 100, qtyStep, qtyDp);
    setQty(decStr(pct > 0 ? Math.max(raw, qtyStep) : 0));
  };
  const percent =
    sliderBase > 0 ? Math.min(100, (qtyNum / sliderBase) * 100) : 0;

  const underFilled = qtyNum > 0 && filledQty > 0 && snappedQty <= filledQty;
  const qtyValid = qtyNum > 0 && !underFilled;

  const newBase = decStr(hasLots ? snappedQty * ctMult : snappedQty);

  const pxChanged = priceValid && snappedPrice !== Number(o.price ?? 0);
  const qtyChanged = qtyValid && newBase !== decStr(Number(o.quantity));
  const changed = pxChanged || qtyChanged;
  const dirty =
    price !== (o.price ?? '') || qty !== decStr(toLots(Number(o.quantity)));

  const submitting = amend.isPending;
  const submit = () => {
    amend.mutate(
      {
        exchange: o.ref.exchange,
        accountId: o.accountId,
        symbol: o.ref.symbol,
        orderId: o.orderId,
        ...(pxChanged ? { newPrice: decStr(snappedPrice) } : {}),
        ...(qtyChanged ? { newQuantity: newBase } : {}),
      },
      { onSuccess: onClose },
    );
  };

  const markIvText =
    quote?.markIv !== undefined && Number.isFinite(Number(quote.markIv))
      ? `${truncFixed(Number(quote.markIv) * 100, 1)}%`
      : '—';

  return (
    <>
      <div className='flex flex-col gap-3.5 overflow-y-auto px-4.5 py-3.5 text-[13px]'>
        <div className='flex flex-wrap items-center gap-2'>
          <span className='font-mono font-semibold text-[13px]'>
            {o.ref.symbol}
          </span>
          <span
            className={`text-[11px] ${o.side === 'buy' ? 'text-up' : 'text-down'}`}
          >
            {o.side === 'buy' ? t('order-buy') : t('order-sell')}
          </span>
          <span className='rounded bg-secondary px-1.5 py-0.5 text-[10px] text-muted-foreground'>
            {exchangeName}
          </span>
        </div>

        <div className='grid grid-cols-3 gap-2'>
          <div>
            <div className='text-[11px] text-faint'>
              {tNodes('order-mark-price-v0', { v0: s.unit })}
            </div>
            {quote ? (
              <FillablePrice
                value={fmtPx(quote.markPrice)}
                onClick={() => setPriceSnapped(Number(quote.markPrice))}
              />
            ) : (
              <span className='font-mono'>—</span>
            )}
          </div>
          <div>
            <div className='text-[11px] text-faint'>
              {isCoinSettle
                ? t('order-mark-price-usd')
                : t('order-index-price-usd')}
            </div>
            <span className='font-mono'>
              {quote && spot > 0
                ? truncTo(
                    isCoinSettle ? Number(quote.markPrice) * spot : spot,
                    2,
                  ).toLocaleString('en-US', { maximumFractionDigits: 2 })
                : '—'}
            </span>
          </div>
          <div>
            <div className='text-[11px] text-faint'>{t('order-mark-iv')}</div>
            <span className='font-mono'>{markIvText}</span>
          </div>
        </div>

        <div>
          <label className='mb-1 block text-[12px]' htmlFor={`${uid}-px`}>
            {tNodes('order-order-price-v0', { v0: s.unit })}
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
              onChange={(e) => setPrice(e.target.value)}
              onBlur={() => {
                if (priceOffGrid) setPriceSnapped(priceNum);
              }}
              inputMode='decimal'
              placeholder={
                o.price ? fmtPx(o.price) : t('order-enter-order-price')
              }
              className='min-w-0 flex-1 bg-transparent px-3 py-2.5 font-mono text-sm outline-none'
            />
            <span className='flex shrink-0 items-center pr-3 text-muted-foreground text-xs'>
              {s.unit}
            </span>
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
              {o.side === 'buy'
                ? t('order-best-ask-price')
                : t('order-best-bid-price')}{' '}
              {counterPx ? (
                <FillablePrice
                  value={`${fmtPx(counterPx)} ${s.unit}`}
                  onClick={() => setPriceSnapped(Number(counterPx))}
                />
              ) : quoteQ.isPending ? (
                t('shell-loading')
              ) : (
                t('order-no-opposing-quote')
              )}
            </div>
          )}
        </div>

        <div className='grid grid-cols-1 gap-3.5 md:grid-cols-2 md:gap-2'>
          {isCoinSettle && spot > 0 && priceValid && (
            <div>
              <div className='mb-1 text-[12px]'>
                {t('order-order-price-usd')}
              </div>
              <div className='flex items-center rounded-lg border border-input bg-secondary/50 px-3 py-2.5 text-muted-foreground text-sm'>
                <span className='min-w-0 flex-1 font-mono'>
                  {truncTo(pxUsd, 2).toLocaleString('en-US', {
                    maximumFractionDigits: 2,
                  })}
                </span>
                <span className='shrink-0 text-xs'>USD</span>
              </div>
              <div className='mt-1 text-[11px] text-faint'>
                {tNodes('order-converted-index-price-v0', {
                  v0: truncTo(spot, 2).toLocaleString('en-US', {
                    maximumFractionDigits: 2,
                  }),
                })}
              </div>
            </div>
          )}
          <div>
            <div className='mb-1 text-[12px]'>{t('order-order-iv')}</div>
            <div className='flex items-center rounded-lg border border-input bg-secondary/50 px-3 py-2.5 text-muted-foreground text-sm'>
              <span className='min-w-0 flex-1 font-mono'>
                {priceIv !== undefined ? truncFixed(priceIv * 100, 1) : '—'}
              </span>
              <span className='shrink-0 text-xs'>%</span>
            </div>
          </div>
        </div>

        <div>
          <label className='mb-1 block text-[12px]' htmlFor={`${uid}-qty`}>
            {tNodes('order-order-size-qtyunit', { qtyUnit })}
          </label>
          <div
            className={`flex items-stretch rounded-lg border bg-background ${
              qtyOffGrid
                ? 'border-warning'
                : 'border-input focus-within:border-primary/60'
            }`}
          >
            <input
              id={`${uid}-qty`}
              value={qty}
              onChange={(e) => setQty(e.target.value)}
              onBlur={() => {
                if (qtyOffGrid) setQty(decStr(snappedQty));
              }}
              inputMode='decimal'
              className='min-w-0 flex-1 bg-transparent px-3 py-2.5 font-mono text-sm outline-none'
            />
            <span className='flex shrink-0 items-center pr-3 text-muted-foreground text-xs'>
              {qtyUnit}
            </span>
          </div>
          <input
            type='range'
            aria-label={t('order-share-maximum-order-size')}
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
          <div className='mt-1.5 text-[11px] text-faint'>
            {tNodes('order-current-order-v0-qtyunit-v2-v3', {
              v0: fmtQty(decStr(totalQty)),
              qtyUnit,
              v2:
                filledQty > 0 &&
                tNodes('order-v0-qtyunit-filled', {
                  v0: fmtQty(decStr(filledQty)),
                  qtyUnit,
                }),
              v3:
                maxQty !== undefined && maxQty > 0
                  ? tNodes('order-up-v0-qtyunit-v2-slider-share', {
                      v0: fmtQty(decStr(maxQty)),
                      qtyUnit,
                      v2:
                        o.side === 'buy'
                          ? t('order-includes-order-estimated-from-order-price')
                          : t('order-based-closable-position-size-less-other'),
                    })
                  : t('order-slider-share-current-order-size-increasing'),
            })}
          </div>
          {qtyOffGrid && (
            <div className='mt-1 text-[11px] text-warning'>
              {tNodes('order-must-multiple-v0-qtyunit-adjusted-v2', {
                v0: decStr(qtyStep),
                qtyUnit,
                v2: decStr(snappedQty),
              })}
            </div>
          )}
        </div>

        {underFilled && (
          <div className='text-[11px] text-warning'>
            {tNodes('order-order-partly-filled-amended-size-total', {
              v0: fmtQty(decStr(filledQty)),
              qtyUnit,
            })}
          </div>
        )}
        <div className='text-[11px] text-faint leading-relaxed'>
          {t('order-note-if-order-fills-completely-gets')}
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
            disabled={submitting || !priceValid || !qtyValid || !changed}
            onClick={submit}
            className='flex-[2] rounded-lg bg-primary py-2.5 font-semibold text-[13px] text-primary-foreground hover:brightness-108 disabled:opacity-60'
          >
            {submitting
              ? t('order-amending')
              : dirty
                ? t('order-amend-order-confirm')
                : t('order-nothing-changed')}
          </button>
        </div>
      </div>
    </>
  );
}

function normCdf(x: number): number {
  const k = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = Math.exp((-x * x) / 2) / Math.sqrt(2 * Math.PI);
  const p =
    d *
    k *
    (0.31938153 +
      k *
        (-0.356563782 +
          k * (1.781477937 + k * (-1.821255978 + k * 1.330274429))));
  return x >= 0 ? 1 - p : p;
}

function bsPrice(
  spot: number,
  strike: number,
  sigma: number,
  years: number,
  type: 'call' | 'put',
): number {
  const sqrtT = Math.sqrt(years);
  const d1 =
    (Math.log(spot / strike) + ((sigma * sigma) / 2) * years) / (sigma * sqrtT);
  const d2 = d1 - sigma * sqrtT;
  return type === 'call'
    ? spot * normCdf(d1) - strike * normCdf(d2)
    : strike * normCdf(-d2) - spot * normCdf(-d1);
}

function impliedVolFromPrice(
  premiumUsd: number,
  spot: number,
  strike: number,
  years: number,
  type: 'call' | 'put',
): number | undefined {
  if (!(premiumUsd > 0) || !(spot > 0) || !(strike > 0) || !(years > 0))
    return undefined;
  const intrinsic =
    type === 'call' ? Math.max(spot - strike, 0) : Math.max(strike - spot, 0);
  const upper = type === 'call' ? spot : strike;
  if (premiumUsd <= intrinsic || premiumUsd >= upper) return undefined;
  let lo = 1e-4;
  let hi = 10;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (bsPrice(spot, strike, mid, years, type) > premiumUsd) hi = mid;
    else lo = mid;
  }
  return (lo + hi) / 2;
}
