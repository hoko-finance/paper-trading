import type { ExchangeId, PerpMarginMode } from '@hoko/schemas';
import {
  displaySymbol,
  estimatePerpRisk,
  maxPerpQuantity,
} from '@hoko/schemas';
import { Tooltip, TooltipContent, TooltipTrigger } from '@hoko/ui';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { useId, useState } from 'react';
import { toast } from 'react-toastify';
import { ModalSheet } from '@/components/modal-sheet';
import { Row } from '@/components/stat-row';
import { t } from '@/i18n';
import { floorToStep } from '@/lib/grid';
import { hiddenOnSmallScreen, leverageTicks } from '@/lib/leverage-ticks';
import {
  fmtCcyAmount,
  fmtSize,
  fmtUsd,
  parsePerpSymbol,
} from '@/lib/perp-format';
import { useSetPerpLeverage } from '@/lib/perp-orders';
import { fmtPrice } from '@/lib/price-format';

const FALLBACK_MAX = 125;

const THUMB = 20;

export interface PerpLeverageSides {
  long: number;
  short: number;
}

function clampInt(n: number, max: number): number {
  if (!Number.isFinite(n)) return 1;
  return Math.min(max, Math.max(1, Math.round(n)));
}

export function PerpLeverageDialog({
  exchange,
  accountId,
  symbol,
  marginMode,
  value,
  perSide,
  perSideKnown,
  maxLeverage,
  availableMargin,
  price,
  markPrice,
  marketOrder = false,
  quantity,
  base,
  tickSize,
  lotSize,
  qtyDp,
  onConfirm,
  onClose,
}: {
  exchange: ExchangeId;
  accountId: string | undefined;
  symbol: string;
  marginMode: PerpMarginMode;
  value: PerpLeverageSides;
  perSide: boolean | undefined;
  perSideKnown: boolean;
  maxLeverage: number;
  availableMargin: number;
  price: number;
  markPrice?: number;
  marketOrder?: boolean;
  quantity: number;
  base: string;
  tickSize: string | undefined;
  lotSize: number;
  qtyDp: number;
  onConfirm: (next: PerpLeverageSides) => void;
  onClose: () => void;
}) {
  const save = useSetPerpLeverage();

  const submit = (draft: PerpLeverageSides) => {
    save.mutate(
      {
        exchange,
        accountId,
        symbol,
        marginMode,
        long: draft.long,
        short: draft.short,
      },
      {
        onSuccess: () => {
          toast.success(t('perp-leverage-updated'));
          onConfirm(draft);
        },
        onError: (e: Error) => toast.error(e.message),
      },
    );
  };

  return (
    <ModalSheet
      onClose={onClose}
      closable={!save.isPending}
      className='md:w-100'
    >
      <div className='flex flex-col gap-3 overflow-y-auto p-4 pb-[max(1rem,env(safe-area-inset-bottom))] md:pb-4'>
        <div className='flex flex-col gap-1'>
          <div className='font-semibold text-sm'>
            {t('perp-adjust-leverage')}
          </div>
          <div className='text-[11px] text-muted-foreground leading-snug'>
            {t('perp-changing-leverage-also-applies-open-position')}
          </div>
        </div>
        <div className='font-mono text-xs'>
          {displaySymbol(symbol)} ·{' '}
          {marginMode === 'cross'
            ? t('positions-cross')
            : t('positions-isolated')}
        </div>

        {perSide === undefined ? (
          <div className='py-8 text-center text-muted-foreground text-xs'>
            {t('perp-reading-leverage-set-exchange')}
          </div>
        ) : (
          <LeverageEditor
            perSide={perSide}
            perSideKnown={perSideKnown}
            marginMode={marginMode}
            value={value}
            maxLeverage={maxLeverage}
            pending={save.isPending}
            onSubmit={submit}
            onClose={onClose}
            {...{
              availableMargin,
              price,
              markPrice,
              marketOrder,
              quantity,
              base,
              quote: parsePerpSymbol(symbol).quote,
              tickSize,
              lotSize,
              qtyDp,
            }}
          />
        )}
      </div>
    </ModalSheet>
  );
}

function LeverageEditor({
  perSide,
  perSideKnown,
  marginMode,
  value,
  maxLeverage,
  pending,
  onSubmit,
  onClose,
  availableMargin,
  price,
  markPrice,
  marketOrder,
  quantity,
  base,
  quote,
  tickSize,
  lotSize,
  qtyDp,
}: {
  perSide: boolean;
  perSideKnown: boolean;
  marginMode: PerpMarginMode;
  value: PerpLeverageSides;
  maxLeverage: number;
  pending: boolean;
  onSubmit: (next: PerpLeverageSides) => void;
  onClose: () => void;
  availableMargin: number;
  price: number;
  markPrice: number | undefined;
  marketOrder: boolean;
  quantity: number;
  base: string;
  quote: string;
  tickSize: string | undefined;
  lotSize: number;
  qtyDp: number;
}) {
  const max = maxLeverage > 0 ? maxLeverage : FALLBACK_MAX;
  const [draft, setDraft] = useState<PerpLeverageSides>(() => {
    const long = clampInt(value.long, max);
    const short = clampInt(value.short, max);
    const both = Math.min(long, short);
    return perSide ? { long, short } : { long: both, short: both };
  });

  const stats = {
    availableMargin,
    price,
    markPrice,
    marketOrder,
    quantity,
    base,
    quote,
    tickSize,
    lotSize,
    qtyDp,
  };

  return (
    <>
      {perSide ? (
        <>
          <SideBlock
            label={t('perp-long-leverage')}
            value={draft.long}
            max={max}
            onChange={(n) =>
              setDraft((d) => ({ ...d, long: clampInt(n, max) }))
            }
            side='buy'
            {...stats}
          />
          <div className='border-input border-t' />
          <SideBlock
            label={t('perp-short-leverage')}
            value={draft.short}
            max={max}
            onChange={(n) =>
              setDraft((d) => ({ ...d, short: clampInt(n, max) }))
            }
            side='sell'
            {...stats}
          />
        </>
      ) : (
        <>
          <SideBlock
            label={t('positions-leverage')}
            value={draft.long}
            max={max}
            onChange={(n) => {
              const v = clampInt(n, max);
              setDraft({ long: v, short: v });
            }}
            side='buy'
            shared
            {...stats}
          />
          {perSideKnown ? (
            <div className='text-[10px] text-muted-foreground leading-snug'>
              {marginMode === 'cross'
                ? t('perp-cross-margin-exchange-stores-single-multiplier')
                : t('perp-account-one-way-mode-where-exchange')}
            </div>
          ) : null}
        </>
      )}

      <div className='grid grid-cols-2 gap-2'>
        <button
          type='button'
          onClick={onClose}
          disabled={pending}
          className='rounded-md border border-input py-2.5 text-[13px] text-muted-foreground hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50'
        >
          {t('order-cancel')}
        </button>
        <button
          type='button'
          onClick={() => onSubmit(draft)}
          disabled={pending}
          className='disabled:disabled-skin rounded-md bg-primary py-2.5 font-bold text-[13px] text-primary-foreground transition-[filter] hover:brightness-110'
        >
          {pending ? t('auth-submitting') : t('order-confirm')}
        </button>
      </div>
    </>
  );
}

function SideBlock({
  label,
  value,
  max,
  onChange,
  side,
  shared = false,
  availableMargin,
  price,
  markPrice,
  marketOrder,
  quantity,
  base,
  quote,
  tickSize,
  lotSize,
  qtyDp,
}: {
  label: string;
  value: number;
  max: number;
  onChange: (n: number) => void;
  side: 'buy' | 'sell';
  shared?: boolean;
  availableMargin: number;
  price: number;
  markPrice: number | undefined;
  marketOrder: boolean;
  quantity: number;
  base: string;
  quote: string;
  tickSize: string | undefined;
  lotSize: number;
  qtyDp: number;
}) {
  const sliderId = useId();
  const [text, setText] = useState(() => String(value));
  const [shown, setShown] = useState(value);
  if (shown !== value) {
    setShown(value);
    setText(String(value));
  }

  const commit = (n: number) => {
    const v = Number.isFinite(n)
      ? Math.min(max, Math.max(1, Math.round(n)))
      : 1;
    setText(String(v));
    onChange(v);
  };

  const ratioOf = (v: number) => (max > 1 ? (v - 1) / (max - 1) : 1);
  const posOf = (v: number) =>
    `calc(${THUMB / 2}px + (100% - ${THUMB}px) * ${ratioOf(v)})`;
  const ticks = leverageTicks(max);

  const maxQtyFor = (s: 'buy' | 'sell') => {
    const raw = maxPerpQuantity({
      availableMargin,
      price,
      leverage: value,
      marketOrder,
      ...(markPrice !== undefined && markPrice > 0
        ? { side: s, markPrice }
        : {}),
    });
    return lotSize > 0 ? floorToStep(raw, lotSize, qtyDp) : raw;
  };
  const maxQty = shared
    ? Math.min(maxQtyFor('buy'), maxQtyFor('sell'))
    : maxQtyFor(side);
  const liq = estimatePerpRisk({
    price,
    quantity: quantity > 0 ? quantity : 1,
    leverage: value,
    side,
  })?.liquidationPrice;
  const margin =
    quantity > 0
      ? estimatePerpRisk({ price, quantity, leverage: value, side })?.margin
      : undefined;

  return (
    <div className='flex flex-col gap-2'>
      <div className='font-semibold text-xs'>{label}</div>

      <div className='flex h-12 items-stretch overflow-hidden rounded-md border border-input bg-background focus-within:border-primary'>
        <label
          htmlFor={sliderId}
          className='flex flex-1 items-center justify-center gap-1'
        >
          <input
            id={sliderId}
            inputMode='numeric'
            value={text}
            onChange={(e) => {
              const next = e.target.value.replace(/[^\d]/g, '');
              setText(next);
              const n = Number(next);
              if (next !== '' && n >= 1 && n <= max) onChange(n);
            }}
            onBlur={() => commit(Number(text))}
            className='w-20 bg-transparent text-right font-mono text-lg outline-none'
          />
          <span className='text-muted-foreground text-sm'>x</span>
        </label>
        <div className='flex w-12 shrink-0 flex-col border-input border-l'>
          <button
            type='button'
            aria-label={t('perp-increase-1x')}
            disabled={value >= max}
            onClick={() => commit(value + 1)}
            className='flex flex-1 items-center justify-center text-muted-foreground hover:bg-secondary hover:text-foreground disabled:cursor-not-allowed disabled:opacity-30'
          >
            <ChevronUp size={14} />
          </button>
          <button
            type='button'
            aria-label={t('perp-decrease-1x')}
            disabled={value <= 1}
            onClick={() => commit(value - 1)}
            className='flex flex-1 items-center justify-center border-input border-t text-muted-foreground hover:bg-secondary hover:text-foreground disabled:cursor-not-allowed disabled:opacity-30'
          >
            <ChevronDown size={14} />
          </button>
        </div>
      </div>

      <div className='flex flex-col gap-1.5'>
        <div className='relative h-5'>
          <div
            className='absolute top-1/2 h-px -translate-y-1/2 bg-input'
            style={{ left: THUMB / 2, right: THUMB / 2 }}
          />
          <div
            className='absolute top-1/2 h-px -translate-y-1/2 bg-foreground'
            style={{
              left: THUMB / 2,
              width: `calc((100% - ${THUMB}px) * ${ratioOf(value)})`,
            }}
          />
          {ticks.map((v) => (
            <span
              key={v}
              className={`absolute top-1/2 size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full ${
                v <= value ? 'bg-foreground' : 'bg-input'
              } ${hiddenOnSmallScreen(max, v) ? 'max-md:hidden' : ''}`}
              style={{ left: posOf(v) }}
            />
          ))}
          <span
            className='pointer-events-none absolute top-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-background bg-foreground'
            style={{ left: posOf(value) }}
          />
          <input
            type='range'
            min={1}
            max={max}
            step={1}
            value={value}
            aria-label={label}
            onChange={(e) => commit(Number(e.target.value))}
            className='range-bare absolute inset-x-0 -inset-y-2 h-auto w-full cursor-pointer'
          />
        </div>
        <div className='relative h-3.5 text-[10px] text-muted-foreground'>
          {ticks.map((v) => (
            <span
              key={v}
              className={`absolute -translate-x-1/2 font-mono ${
                hiddenOnSmallScreen(max, v) ? 'max-md:hidden' : ''
              }`}
              style={{ left: posOf(v) }}
            >
              {v}x
            </span>
          ))}
        </div>
      </div>

      <div className='flex flex-col gap-1 text-[11px]'>
        <Row
          label={t('perp-max-size-leverage')}
          value={
            maxQty > 0 ? (
              <HoverValue
                text={`${fmtSize(maxQty)} ${base}`}
                hint={
                  price > 0
                    ? t('perp-v0-notional-v1', {
                        v0: fmtUsd(maxQty * price),
                        v1: fmtPrice(price, tickSize),
                      })
                    : t('perp-no-reference-price-available-so-notional')
                }
              />
            ) : (
              '—'
            )
          }
          tone='muted'
          tip={t('perp-available-margin-leverage-price-floored-contract')}
        />
        <Row
          label={t('perp-margin-required')}
          value={margin !== undefined ? fmtCcyAmount(margin, quote) : '—'}
          tone='muted'
          tip={t('perp-estimated-from-size-already-entered-panel')}
        />
        <Row
          label={t('perp-estimated-liquidation-price')}
          value={liq !== undefined ? fmtPrice(liq, tickSize) : '—'}
          tone='warning'
          tip={t('perp-rough-estimate-0-5-maintenance-margin')}
        />
      </div>
    </div>
  );
}

function HoverValue({ text, hint }: { text: string; hint: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type='button'
          className='tap-h font-mono underline decoration-muted-foreground decoration-dotted underline-offset-2'
        >
          {text}
        </button>
      </TooltipTrigger>
      <TooltipContent side='top' className='max-w-60'>
        {hint}
      </TooltipContent>
    </Tooltip>
  );
}
