import type { ExchangeId, PerpMarginAdjustType, Position } from '@hoko/schemas';
import { displaySymbol } from '@hoko/schemas';
import { cn } from '@hoko/ui';
import { useId, useState } from 'react';
import { toast } from 'react-toastify';
import { ModalSheet } from '@/components/modal-sheet';
import { Row } from '@/components/stat-row';
import { t } from '@/i18n';
import { decStr, fmtCcyAmount, parsePerpSymbol } from '@/lib/perp-format';
import {
  liquidationAfterMarginChange,
  maxReducibleMargin,
} from '@/lib/perp-margin';
import { useAdjustPerpMargin, usePerpAccount } from '@/lib/perp-orders';
import { fmtPrice } from '@/lib/price-format';

const TICKS = [0, 25, 50, 75, 100] as const;

const THUMB = 20;

const AMOUNT_DP = 4;

function truncTo(n: number, dp: number): number {
  const f = 10 ** dp;
  return Math.floor(n * f + 1e-9) / f;
}

export function PerpMarginDialog({
  position: p,
  exchange,
  tick,
  onClose,
}: {
  position: Position & { accountId: string };
  exchange: ExchangeId;
  tick: string | undefined;
  onClose: () => void;
}) {
  const { quote } = parsePerpSymbol(p.ref.symbol);
  const adjust = useAdjustPerpMargin();
  const account = usePerpAccount(exchange);
  const [mode, setMode] = useState<PerpMarginAdjustType>('add');
  const [text, setText] = useState('');
  const sliderId = useId();

  const maxAdd = (() => {
    const nums = [account.data?.walletBalance, account.data?.availableMargin]
      .filter((v) => v !== undefined)
      .map(Number)
      .filter((n) => Number.isFinite(n));
    return nums.length > 0 ? Math.max(0, Math.min(...nums)) : undefined;
  })();
  const maxReduce = maxReducibleMargin(p);
  const max = mode === 'add' ? maxAdd : maxReduce;

  const amountRaw = Number(text);
  const amount = text !== '' && Number.isFinite(amountRaw) ? amountRaw : 0;
  const pct =
    max !== undefined && max > 0
      ? Math.min(100, Math.max(0, (amount / max) * 100))
      : 0;
  const setAmount = (n: number) =>
    setText(decStr(truncTo(n, AMOUNT_DP), AMOUNT_DP));
  const setPct = (v: number) => {
    if (max === undefined) return;
    setAmount((max * Math.min(100, Math.max(0, v))) / 100);
  };

  const overMax = max !== undefined && amount > max + 1e-9;
  const invalid = !(amount > 0) || adjust.isPending;

  const delta = mode === 'add' ? amount : -amount;
  const liqAfter =
    amount > 0
      ? liquidationAfterMarginChange({
          side: p.side,
          liquidationPrice: p.liquidationPrice,
          quantity: p.quantity,
          delta,
        })
      : undefined;
  const withCcy = (v: string) => (
    <>
      {v}
      <span className='ml-1 text-faint'>{quote}</span>
    </>
  );
  const liqNow = p.liquidationPrice
    ? withCcy(fmtPrice(p.liquidationPrice, tick))
    : '—';
  const liqAfterNode =
    amount > 0
      ? liqAfter === undefined
        ? '—'
        : liqAfter > 0
          ? withCcy(fmtPrice(liqAfter, tick))
          : t('perp-no-liquidation')
      : liqNow;

  const submit = () => {
    if (invalid) return;
    adjust.mutate(
      {
        exchange,
        accountId: p.accountId,
        symbol: p.ref.symbol,
        positionSide: p.side,
        type: mode,
        amount: decStr(amount, 8),
      },
      {
        onSuccess: () => {
          toast.success(
            mode === 'add' ? t('perp-margin-added') : t('perp-margin-reduced'),
          );
          onClose();
        },
        onError: (e: Error) => toast.error(e.message),
      },
    );
  };

  const ratio = pct / 100;
  const posOf = (r: number) =>
    `calc(${THUMB / 2}px + (100% - ${THUMB}px) * ${r})`;

  return (
    <ModalSheet
      onClose={onClose}
      closable={!adjust.isPending}
      className='md:w-105'
    >
      <div className='flex flex-col gap-3 p-4 pb-[max(1rem,env(safe-area-inset-bottom))] md:pb-4'>
        <div className='flex flex-wrap items-center gap-1 font-semibold text-sm'>
          <span className='font-mono'>{displaySymbol(p.ref.symbol)}</span>
          <span className='text-muted-foreground'>·</span>
          <span>{t('positions-isolated')}</span>
          <span className='text-muted-foreground'>·</span>
          <span className={p.side === 'long' ? 'text-up' : 'text-down'}>
            {p.side === 'long' ? t('order-buy') : t('order-sell')}
            {p.leverage ? ` · ${p.leverage}x` : ''}
          </span>
        </div>

        <div className='flex gap-6 border-input border-b text-[13px]'>
          {(['add', 'reduce'] as const).map((m) => (
            <button
              key={m}
              type='button'
              onClick={() => {
                if (m === mode) return;
                setMode(m);
                setText('');
              }}
              className={cn(
                '-mb-px border-b-2 pb-2 transition-colors',
                m === mode
                  ? 'border-foreground font-semibold text-foreground'
                  : 'border-transparent text-muted-foreground hover:text-foreground',
              )}
            >
              {m === 'add' ? t('perp-add-margin') : t('perp-reduce-margin')}
            </button>
          ))}
        </div>

        <label className='flex h-12 items-center justify-between gap-2 rounded-md border border-input bg-background px-3 text-xs focus-within:border-primary'>
          <span className='shrink-0 text-muted-foreground'>
            {t('order-quantity')}
          </span>
          <span className='flex min-w-0 flex-1 items-center justify-end gap-2 font-mono'>
            <input
              inputMode='decimal'
              value={text}
              placeholder='0'
              onChange={(e) => {
                const next = e.target.value.replace(/[^\d.]/g, '');
                const firstDot = next.indexOf('.');
                setText(
                  firstDot === -1
                    ? next
                    : `${next.slice(0, firstDot + 1)}${next
                        .slice(firstDot + 1)
                        .replace(/\./g, '')}`,
                );
              }}
              className='min-w-0 flex-1 bg-transparent text-right outline-none'
            />
            <span className='shrink-0 text-faint'>{quote}</span>
            <button
              type='button'
              disabled={max === undefined || !(max > 0)}
              onClick={() => max !== undefined && setAmount(max)}
              className='shrink-0 font-sans text-primary hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40'
            >
              {t('misc-all')}
            </button>
          </span>
        </label>

        <div className='flex flex-col gap-1.5'>
          <div
            className={cn(
              'relative h-5',
              max === undefined || !(max > 0) ? 'opacity-40' : '',
            )}
          >
            <div
              className='absolute top-1/2 h-px -translate-y-1/2 bg-input'
              style={{ left: THUMB / 2, right: THUMB / 2 }}
            />
            <div
              className='absolute top-1/2 h-px -translate-y-1/2 bg-foreground'
              style={{
                left: THUMB / 2,
                width: `calc((100% - ${THUMB}px) * ${ratio})`,
              }}
            />
            {TICKS.map((v) => (
              <span
                key={v}
                className={cn(
                  'absolute top-1/2 size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full',
                  v <= pct ? 'bg-foreground' : 'bg-input',
                )}
                style={{ left: posOf(v / 100) }}
              />
            ))}
            <span
              className='pointer-events-none absolute top-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 rotate-45 border-2 border-background bg-foreground'
              style={{ left: posOf(ratio) }}
            />
            <input
              id={sliderId}
              type='range'
              min={0}
              max={100}
              step={1}
              value={Math.round(pct)}
              disabled={max === undefined || !(max > 0)}
              aria-label={t('perp-pick-amount-share-maximum')}
              onChange={(e) => setPct(Number(e.target.value))}
              className='range-bare absolute inset-x-0 -inset-y-2 h-auto w-full cursor-pointer disabled:cursor-not-allowed'
            />
          </div>
          <div className='relative h-3.5 text-[10px] text-muted-foreground'>
            {TICKS.map((v) => (
              <span
                key={v}
                className='absolute -translate-x-1/2 font-mono'
                style={{ left: posOf(v / 100) }}
              >
                {v}%
              </span>
            ))}
          </div>
        </div>

        <div className='flex flex-col gap-1 text-[11px]'>
          <Row
            label={
              mode === 'add' ? t('perp-max-addable') : t('perp-max-reducible')
            }
            value={
              max !== undefined ? fmtCcyAmount(max, quote, AMOUNT_DP) : '—'
            }
            tone={overMax ? 'down' : 'muted'}
            tip={
              mode === 'add'
                ? t('perp-lower-settlement-currency-balance-accounts-available')
                : t('perp-estimate-position-margin-unrealized-loss-initial')
            }
          />
          <Row
            label={t('perp-current-liq-price')}
            value={liqNow}
            tone='muted'
          />
          <Row
            label={
              mode === 'add'
                ? t('perp-liq-price-after-adding')
                : t('perp-liq-price-after-reducing')
            }
            value={liqAfterNode}
            tone='warning'
            tip={t('perp-estimate-shifts-current-liquidation-price-1')}
          />
        </div>

        {overMax ? (
          <div className='text-[11px] text-destructive leading-snug'>
            {mode === 'add'
              ? t('perp-exceeds-accounts-available-balance')
              : t('perp-exceeds-estimated-max-reducible-amount-exchange')}
          </div>
        ) : null}

        <button
          type='button'
          onClick={submit}
          disabled={invalid}
          className='disabled:disabled-skin rounded-md bg-primary py-2.5 font-bold text-[13px] text-primary-foreground transition-[filter] hover:brightness-110'
        >
          {adjust.isPending ? t('auth-submitting') : t('tpsl-confirm')}
        </button>
      </div>
    </ModalSheet>
  );
}
