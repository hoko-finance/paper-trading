import type { ExchangeId, Position, Ticker } from '@hoko/schemas';
import { displaySymbol } from '@hoko/schemas';
import {
  cn,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@hoko/ui';
import { useState } from 'react';
import { toast } from 'react-toastify';
import { ModalSheet } from '@/components/modal-sheet';
import { usePositionTicker } from '@/hooks/use-position-ticker';
import { type MessageKey, t } from '@/i18n';
import { tNodes } from '@/i18n/trans';
import { ceilToStep, floorToStep, snapToStep } from '@/lib/grid';
import {
  decStr,
  fmtSignedCcyAmount,
  fmtSize,
  parsePerpSymbol,
} from '@/lib/perp-format';
import {
  isInversePerp,
  LIVE_MARK_MAX_AGE_MS,
  livePositionPnl,
} from '@/lib/perp-live-pnl';
import {
  isDeterministicPerpReject,
  useClosePerpPosition,
  usePerpIdempotencyKey,
  usePerpInstrument,
} from '@/lib/perp-orders';
import { decimalsOf, fmtPrice } from '@/lib/price-format';
import type { LiveEntry } from '@/stores/market';

const PERCENTS = [25, 50, 75, 100];

export function breakEvenClosePrice(
  p: Pick<Position, 'breakEvenPrice' | 'side'>,
  tickSize: number,
  priceDp: number,
): number | undefined {
  const be = Number(p.breakEvenPrice);
  if (!p.breakEvenPrice || !Number.isFinite(be) || !(be > 0)) return undefined;
  if (!(tickSize > 0)) return be;
  return p.side === 'long'
    ? ceilToStep(be, tickSize, priceDp)
    : floorToStep(be, tickSize, priceDp);
}

export function closeFillReference(
  side: Position['side'],
  ticker: LiveEntry<Ticker> | undefined,
  mark: number,
  now: number = Date.now(),
): { price: number; fromBook: boolean } {
  const fresh = ticker !== undefined && now - ticker.at < LIVE_MARK_MAX_AGE_MS;
  const book = fresh
    ? Number(side === 'long' ? ticker.data.bid : ticker.data.ask)
    : Number.NaN;
  return book > 0
    ? { price: book, fromBook: true }
    : { price: mark, fromBook: false };
}

export function limitCloseCrosses(
  side: Position['side'],
  price: number,
  ref: { price: number; fromBook: boolean },
): boolean {
  if (!(price > 0) || !(ref.price > 0)) return false;
  if (ref.fromBook)
    return side === 'long' ? price <= ref.price : price >= ref.price;
  return side === 'long' ? price < ref.price : price > ref.price;
}

const LIMIT_CROSSES = {
  long: {
    book: 'perp-close-limit-crosses-long-book',
    mark: 'perp-close-limit-crosses-long-mark',
  },
  short: {
    book: 'perp-close-limit-crosses-short-book',
    mark: 'perp-close-limit-crosses-short-mark',
  },
} as const satisfies Record<
  Position['side'],
  Record<'book' | 'mark', MessageKey>
>;
const BREAK_EVEN_NOW = {
  long: 'perp-close-break-even-now-long',
  short: 'perp-close-break-even-now-short',
} as const satisfies Record<Position['side'], MessageKey>;

export type LimitPriceMode = 'custom' | 'breakeven';

export function limitPriceForMode(
  mode: LimitPriceMode,
  ctx: { breakEven: number | undefined; mark: number; priceDp: number },
): string | undefined {
  if (mode === 'breakeven')
    return ctx.breakEven === undefined
      ? undefined
      : decStr(ctx.breakEven, ctx.priceDp || 8);
  return ctx.mark > 0 ? decStr(ctx.mark, ctx.priceDp || 8) : undefined;
}

export function ClosePerpPositionDialog({
  position: p,
  exchange,
  simulated,
  onClose,
}: {
  position: Position & { accountId: string };
  exchange: ExchangeId;
  simulated?: boolean;
  onClose: () => void;
}) {
  const { base, quote } = parsePerpSymbol(p.ref.symbol);
  const close = useClosePerpPosition();
  const instQ = usePerpInstrument(exchange, p.ref.symbol);
  const tickSize = Number(instQ.data?.tickSize) || 0;
  const lotSize = Number(instQ.data?.lotSize) || 0;
  const priceDp = decimalsOf(instQ.data?.tickSize);
  const qtyDp = decimalsOf(instQ.data?.lotSize);

  const held = Number(p.quantity);
  const [execution, setExecution] = useState<'market' | 'limit'>('market');
  const [qty, setQty] = useState(decStr(held, qtyDp || 8));
  const [price, setPrice] = useState(decStr(Number(p.markPrice), priceDp || 8));
  const [priceMode, setPriceMode] = useState<LimitPriceMode>('custom');

  const bePrice = breakEvenClosePrice(p, tickSize, priceDp);

  const qtyNum = Number(qty);
  const invalid =
    !(qtyNum > 0) ||
    qtyNum > held ||
    (execution === 'limit' && !(Number(price) > 0));

  const closeQty = lotSize > 0 ? floorToStep(qtyNum, lotSize, qtyDp) : qtyNum;
  const limitPrice =
    tickSize > 0 ? snapToStep(Number(price), tickSize, priceDp) : Number(price);
  const ticker = usePositionTicker(exchange, p.ref.symbol, simulated);
  const markView = livePositionPnl(p, ticker);
  const markNum = Number(markView.markPrice);
  const fillNow = closeFillReference(p.side, ticker, markNum);
  const beSelectable = bePrice !== undefined;
  const limitCrosses =
    execution === 'limit' && limitCloseCrosses(p.side, limitPrice, fillNow);
  const refPrice =
    execution === 'limit'
      ? limitCrosses
        ? fillNow.price
        : limitPrice
      : markNum;
  const pickPriceMode = (mode: LimitPriceMode) => {
    const next = limitPriceForMode(mode, {
      breakEven: bePrice,
      mark: markNum > 0 ? markNum : Number(p.markPrice),
      priceDp,
    });
    if (next === undefined) return;
    setPrice(next);
    setPriceMode(mode);
  };
  const entry = Number(p.entryPrice);
  const estPnl =
    isInversePerp(p.ref.symbol) ||
    !(refPrice > 0) ||
    !(entry > 0) ||
    !(closeQty > 0)
      ? undefined
      : (refPrice - entry) *
        Math.min(closeQty, held) *
        (p.side === 'long' ? 1 : -1);
  const idem = usePerpIdempotencyKey([
    exchange,
    p.ref.symbol,
    p.side,
    p.marginMode ?? '',
    p.quantity,
    execution,
    price,
    qty,
  ]);

  const submit = () => {
    if (invalid) return;
    const q = closeQty;
    if (!(q > 0)) {
      toast.error(
        t('perp-size-must-multiple-v0-base', { v0: fmtSize(lotSize), base }),
      );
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
        execution,
        ...(q >= held ? {} : { quantity: decStr(q, qtyDp || 8) }),
        ...(execution === 'limit'
          ? { price: decStr(limitPrice, priceDp || 8) }
          : {}),
      },
      {
        onSuccess: () => {
          idem.reset();
          onClose();
        },
        onError: (e) => {
          if (isDeterministicPerpReject(e)) idem.reset();
        },
      },
    );
  };

  return (
    <ModalSheet
      onClose={onClose}
      closable={!close.isPending}
      className='md:w-100'
    >
      <div className='flex flex-col gap-3 p-4 pb-[max(1rem,env(safe-area-inset-bottom))] md:pb-4'>
        <div className='font-semibold text-sm'>
          {tNodes('perp-close-v0', { v0: displaySymbol(p.ref.symbol) })}
        </div>
        <div className='flex items-center justify-between rounded-md border border-input bg-background px-3 py-2 text-xs'>
          <span className='text-muted-foreground'>
            {t('perp-open-positions')}
          </span>
          <span className='font-mono'>
            <span className={p.side === 'long' ? 'text-up' : 'text-down'}>
              {p.side === 'long' ? t('positions-long') : t('positions-short')}
            </span>{' '}
            {fmtSize(held)} {base}
          </span>
        </div>

        <div className='flex rounded-md border border-input bg-background p-0.5 text-xs'>
          {(['market', 'limit'] as const).map((e) => (
            <button
              key={e}
              type='button'
              onClick={() => setExecution(e)}
              className={cn(
                'flex-1 rounded px-3 py-1.5',
                execution === e
                  ? 'bg-secondary font-semibold text-foreground'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {e === 'market' ? t('perp-market-close') : t('perp-limit-close')}
            </button>
          ))}
        </div>

        {execution === 'limit' ? (
          <div className='flex flex-col gap-1.5'>
            <div className='flex items-center justify-between gap-2 rounded-md border border-input bg-background py-1 pr-3 pl-1 text-xs focus-within:border-primary'>
              <Select
                value={priceMode}
                onValueChange={(v) => pickPriceMode(v as LimitPriceMode)}
              >
                <SelectTrigger
                  aria-label={t('perp-close-price-source')}
                  className='h-7 gap-1 border-0 bg-transparent px-2 py-0 text-muted-foreground text-xs'
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className='max-w-72'>
                  <SelectItem value='custom'>
                    {t('perp-close-price-custom')}
                  </SelectItem>
                  <SelectItem value='breakeven' disabled={!beSelectable}>
                    {t('perp-close-fill-break-even')}
                  </SelectItem>
                  {beSelectable ? null : (
                    <div className='px-2 pt-1 pb-1.5 text-[11px] text-muted-foreground leading-snug'>
                      {t('perp-close-break-even-unavailable')}
                    </div>
                  )}
                </SelectContent>
              </Select>
              <input
                inputMode='decimal'
                aria-label={t('order-order-price')}
                value={price}
                onChange={(e) => {
                  setPrice(e.target.value);
                  setPriceMode('custom');
                }}
                className='w-32 bg-transparent text-right font-mono outline-none'
              />
            </div>
            {limitCrosses ? (
              <div
                className={cn(
                  'text-[10px] leading-snug',
                  priceMode === 'breakeven'
                    ? 'text-muted-foreground'
                    : 'text-warning',
                )}
              >
                {t(
                  priceMode === 'breakeven'
                    ? BREAK_EVEN_NOW[p.side]
                    : LIMIT_CROSSES[p.side][fillNow.fromBook ? 'book' : 'mark'],
                  { v0: fmtPrice(fillNow.price, instQ.data?.tickSize) },
                )}
              </div>
            ) : priceMode === 'breakeven' ? (
              <div className='text-[10px] text-faint leading-snug'>
                {t('perp-close-break-even-hint')}
              </div>
            ) : null}
          </div>
        ) : (
          <div className='rounded-md border border-input border-dashed px-3 py-2 text-[11px] text-muted-foreground'>
            {t('perp-takes-opposing-quote-ioc-fills-what')}
          </div>
        )}

        <label className='flex items-center justify-between rounded-md border border-input bg-background px-3 py-2 text-xs focus-within:border-primary'>
          <span className='text-muted-foreground'>{t('order-quantity')}</span>
          <span className='flex items-center gap-1 font-mono'>
            <input
              inputMode='decimal'
              value={qty}
              onChange={(e) => setQty(e.target.value)}
              className='w-28 bg-transparent text-right outline-none'
            />
            <span className='text-faint'>{base}</span>
          </span>
        </label>
        <div className='grid grid-cols-4 gap-1.5'>
          {PERCENTS.map((pct) => (
            <button
              key={pct}
              type='button'
              onClick={() => setQty(decStr((held * pct) / 100, qtyDp || 8))}
              className='rounded border border-input py-1 text-[11px] text-muted-foreground hover:border-primary hover:text-primary'
            >
              {pct}%
            </button>
          ))}
        </div>

        {estPnl !== undefined && (
          <div className='flex flex-col gap-1 rounded-md border border-input border-dashed px-3 py-2 text-[11px]'>
            <div className='flex items-center justify-between'>
              <span className='text-muted-foreground'>
                {t('perp-avg-entry-price')}
              </span>
              <span className='font-mono'>
                {fmtPrice(p.entryPrice, instQ.data?.tickSize)}
              </span>
            </div>
            <div className='flex items-center justify-between'>
              <span className='text-muted-foreground'>
                {execution === 'market'
                  ? t('positions-mark-price')
                  : limitCrosses
                    ? t('perp-close-est-book-price')
                    : t('order-order-price')}
              </span>
              <span className='font-mono'>
                {fmtPrice(refPrice, instQ.data?.tickSize)}
              </span>
            </div>
            <div className='flex items-center justify-between'>
              <span className='text-muted-foreground'>
                {t('positions-estimated-pnl')}
              </span>
              <span
                className={cn(
                  'font-mono font-semibold',
                  estPnl >= 0 ? 'text-up' : 'text-down',
                )}
              >
                {fmtSignedCcyAmount(estPnl, quote)}
              </span>
            </div>
            <div className='text-faint'>
              {execution === 'market'
                ? t('positions-estimated-mark-price-fill-price-depends')
                : limitCrosses
                  ? t('perp-close-est-book-note')
                  : t('positions-estimated-order-price-only-realized-once')}
            </div>
          </div>
        )}

        <button
          type='button'
          onClick={submit}
          disabled={invalid || close.isPending}
          className='disabled:disabled-skin rounded-md bg-destructive py-2.5 font-bold text-[13px] text-destructive-foreground transition-[filter] hover:brightness-110'
        >
          {close.isPending ? t('auth-submitting') : t('perp-close-position')}
        </button>
      </div>
    </ModalSheet>
  );
}
