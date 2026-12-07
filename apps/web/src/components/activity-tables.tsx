import type {
  ActivityFill,
  ActivityOrder,
  ConditionalOrderView,
  InstrumentRef,
} from '@hoko/schemas';
import { displaySymbol } from '@hoko/schemas';
import { cn } from '@hoko/ui';
import { type ReactNode, useState } from 'react';
import {
  CardChip,
  CardField,
  CardFields,
  CHIP_SIZE,
  ExchangeTag,
  OrderCard,
} from '@/components/activity-layout';
import { ConfirmDetail } from '@/components/confirm-detail';
import { DisabledHint, Hint } from '@/components/hint';
import { ModalSheet } from '@/components/modal-sheet';
import { TradeNoteEntry } from '@/components/trade-note';
import { t } from '@/i18n';
import { useCancelActivityOrder } from '@/lib/activity-actions';
import {
  CONDITIONAL_STATUS_TEXT,
  conditionalFailReason,
  conditionalKindText,
  conditionalQtyBrief,
  conditionalTriggerBrief,
} from '@/lib/conditional-rows';
import { EXCHANGES } from '@/lib/exchanges';
import { parseOptionSymbol } from '@/lib/option-format';
import { fmtTime } from '@/lib/time-format';
import { useGoToTradePage } from '@/lib/trade-page-carry';

const EXCHANGE_NAMES: Record<string, string> = Object.fromEntries(
  EXCHANGES.map((e) => [e.id, e.name]),
);

const STATUS_TEXT: Record<ActivityOrder['status'], string> = {
  pending: t('order-open'),
  open: t('order-open'),
  partiallyFilled: t('order-partially-filled'),
  filled: t('order-filled'),
  canceled: t('order-canceled'),
  rejected: t('order-rejected'),
  expired: t('order-expired'),
};

const EXEC_KIND_LABEL: Record<string, { text: string; tone: string }> = {
  trigger: { text: t('order-trigger-fired'), tone: 'text-muted-foreground' },
  liquidation: { text: t('order-liquidated'), tone: 'text-destructive' },
  adl: { text: t('order-auto-deleveraged'), tone: 'text-warning' },
  delivery: { text: t('order-settled-expiry'), tone: 'text-muted-foreground' },
};

const EXEC_KIND_HINT: Record<string, string> = {
  trigger: t('order-fired-conditional-order-held-exchange-trigger'),
  liquidation: t('order-margin-ran-out-exchange-force-closed'),
  adl: t('order-counterparty-went-bankrupt-so-exchange-auto'),
  delivery: t('order-contract-expired-settled-settlement-price'),
};

export function ExecKindTag({ kind }: { kind?: string }) {
  const label = kind ? EXEC_KIND_LABEL[kind] : undefined;
  if (!label) return null;
  return (
    <Hint
      className={`block font-sans text-[10px] ${label.tone}`}
      text={EXEC_KIND_HINT[kind as string] ?? ''}
    >
      {label.text}
    </Hint>
  );
}

export function OrderOriginTag({
  origin,
}: {
  origin: ActivityOrder['origin'];
}) {
  if (origin === 'user') return null;
  return (
    <Hint
      className='block font-sans text-[10px] text-muted-foreground'
      text={
        origin === 'exchange'
          ? t('order-conditional-order-set-here-held-exchange')
          : t('order-placed-hoko-when-one-strategy-legs')
      }
    >
      {origin === 'exchange'
        ? t('order-placed-exchange')
        : t('order-placed-strategy')}
    </Hint>
  );
}

export { fmtTime };

function priceUnit(ref: InstrumentRef): string {
  if (ref.marketType === 'option') return parseOptionSymbol(ref.symbol).unit;
  return ref.symbol.split('-')[1] ?? '';
}

function withUnit(value: string, unit: string): string {
  return unit ? `${value} ${unit}` : value;
}

function OrderPriceCell({ order: o }: { order: ActivityOrder }) {
  const unit = priceUnit(o.ref);
  const avg =
    o.avgFillPrice &&
    Number(o.avgFillPrice) > 0 &&
    (o.price === undefined || Number(o.avgFillPrice) !== Number(o.price))
      ? o.avgFillPrice
      : undefined;
  return (
    <td className='py-2.5 pr-3 text-right'>
      <div>
        {o.type === 'market'
          ? t('order-market')
          : o.price
            ? withUnit(o.price, unit)
            : '—'}
      </div>
      {avg && (
        <div className='text-[10px] text-faint'>
          {t('order-filled-price', { price: withUnit(avg, unit) })}
        </div>
      )}
    </td>
  );
}

export function Instrument({
  ref: r,
  simulated,
  after,
}: {
  ref: InstrumentRef;
  simulated: boolean;
  after?: ReactNode;
}) {
  return (
    <>
      <div className='font-semibold'>
        {r.marketType === 'perp' ? displaySymbol(r.symbol) : r.symbol}
        {after}
      </div>
      <div className='font-sans text-[10px] text-faint'>
        {EXCHANGE_NAMES[r.exchange] ?? r.exchange}
        <span className='ml-1'>
          {r.marketType === 'perp'
            ? t('order-perp')
            : r.marketType === 'option'
              ? t('shell-options')
              : t('order-spot')}
        </span>
        {simulated && (
          <span className='ml-1 font-semibold text-warning'>
            {t('shell-demo')}
          </span>
        )}
      </div>
    </>
  );
}

function OrderNoteEntry({
  order: o,
  className,
}: {
  order: ActivityOrder;
  className?: string;
}) {
  return (
    <TradeNoteEntry
      opensEditor
      notes={o.note ? [o.note] : undefined}
      target={{ kind: 'order', orderId: o.localOrderId }}
      subtitle={cardName(o.ref)}
      facts={orderNoteFacts(o)}
      className={className}
    />
  );
}

function orderNoteFacts(o: ActivityOrder) {
  const unit = priceUnit(o.ref);
  const base =
    o.ref.marketType === 'perp' ? (o.ref.symbol.split('-')[0] ?? '') : '';
  const basis = o.type === 'market' ? o.avgFillPrice : o.price;
  const value = Number(basis) * Number(o.quantity);
  const dp = unit === 'USDT' || unit === 'USD' || unit === 'USDC' ? 2 : 6;
  return [
    {
      label: t('trade-note-fact-order-price'),
      value:
        o.type === 'market'
          ? t('order-market')
          : o.price
            ? withUnit(o.price, unit)
            : '—',
    },
    {
      label: t('trade-note-fact-order-qty'),
      value: withUnit(o.quantity, base),
    },
    {
      label: t('trade-note-fact-order-value'),
      value:
        Number.isFinite(value) && value > 0
          ? withUnit(
              (Math.trunc(value * 10 ** dp) / 10 ** dp).toLocaleString(
                'en-US',
                { maximumFractionDigits: dp },
              ),
              unit,
            )
          : '—',
    },
  ];
}

function marketTypeText(r: InstrumentRef): string {
  return r.marketType === 'perp'
    ? t('order-perp')
    : r.marketType === 'option'
      ? t('shell-options')
      : t('order-spot');
}

function cardName(r: InstrumentRef): string {
  return r.marketType === 'perp' ? displaySymbol(r.symbol) : r.symbol;
}

function HistoryCard({
  ref: r,
  simulated,
  time,
  chips,
  nameAfter,
  children,
}: {
  ref: InstrumentRef;
  simulated: boolean;
  time: number;
  chips: ReactNode;
  nameAfter?: ReactNode;
  children: ReactNode;
}) {
  return (
    <OrderCard
      name={
        <>
          {cardName(r)}
          {nameAfter}
        </>
      }
      nameOwnLine
      meta={fmtTime(time)}
      chips={
        <>
          {chips}
          <CardChip>{marketTypeText(r)}</CardChip>
          <ExchangeTag
            exchange={r.exchange}
            simulated={simulated}
            className={CHIP_SIZE}
          />
        </>
      }
    >
      {children}
    </OrderCard>
  );
}

function SideChip({ side }: { side: 'buy' | 'sell' }) {
  return (
    <CardChip tone={side === 'buy' ? 'up' : 'down'}>
      {side === 'buy' ? t('order-buy') : t('order-sell')}
    </CardChip>
  );
}

export function TableShell({
  head,
  children,
  cards,
  hasMore,
  loadingMore,
  onLoadMore,
}: {
  head: ReactNode;
  children: ReactNode;
  cards?: ReactNode;
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
}) {
  return (
    <div>
      <div className={cn('overflow-x-auto', cards && 'hidden md:block')}>
        <table className='w-full min-w-130 text-left text-xs'>
          <thead>
            <tr className='border-border border-b text-[11px] text-muted-foreground'>
              {head}
            </tr>
          </thead>
          <tbody>{children}</tbody>
        </table>
      </div>
      {cards && <div className='md:hidden'>{cards}</div>}
      {hasMore && onLoadMore && (
        <div className='border-border/60 border-t px-3 py-2.5 text-center'>
          <button
            type='button'
            onClick={onLoadMore}
            disabled={loadingMore}
            className='text-[12px] text-primary hover:brightness-110 disabled:opacity-40'
          >
            {loadingMore ? t('shell-loading') : t('order-load-more')}
          </button>
        </div>
      )}
    </div>
  );
}

export interface PagedTableProps {
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
}

export function OpenOrdersTable({
  rows,
  ...paging
}: { rows: ActivityOrder[] } & PagedTableProps) {
  const cancel = useCancelActivityOrder();
  const goToTradePage = useGoToTradePage();
  const [confirming, setConfirming] = useState<ActivityOrder | null>(null);
  return (
    <TableShell
      {...paging}
      head={
        <>
          <th className='py-2 pr-3 font-normal'>{t('misc-instrument')}</th>
          <th className='py-2 pr-3 font-normal'>{t('order-side')}</th>
          <th className='py-2 pr-3 text-right font-normal'>
            {t('order-order-price')}
          </th>
          <th className='py-2 pr-3 text-right font-normal'>
            {t('order-filled-total')}
          </th>
          <th className='py-2 pr-3 font-normal'>{t('order-status')}</th>
          <th className='py-2 pr-3 text-right font-normal'>
            {t('order-submitted')}
          </th>
          <th className='py-2 text-right font-normal'>{t('order-actions')}</th>
        </>
      }
    >
      {rows.map((o) => (
        <tr
          key={o.localOrderId}
          className='border-border/60 border-b font-mono text-[11px]'
        >
          <td className='py-2.5 pr-3'>
            <Instrument ref={o.ref} simulated={o.simulated} />
            <button
              type='button'
              onClick={() => goToTradePage(o.ref)}
              className='font-sans text-[10px] text-primary'
            >
              {t('order-amend-trading-page')}
            </button>
          </td>
          <td className='py-2.5 pr-3 font-sans'>
            <span className={o.side === 'buy' ? 'text-up' : 'text-down'}>
              {o.side === 'buy' ? t('order-buy') : t('order-sell')}
            </span>
            {o.reduceOnly && (
              <span className='ml-1 text-[10px] text-faint'>
                {t('order-reduce-only')}
              </span>
            )}
            {!o.hasExchangeId && (
              <Hint
                className='block text-[10px] text-warning'
                text={t('order-exchange-has-not-acknowledged-order-yet')}
              >
                {t('order-flight')}
              </Hint>
            )}
          </td>
          <OrderPriceCell order={o} />
          <td className='py-2.5 pr-3 text-right'>
            {o.filledQuantity} / {o.quantity}
          </td>
          <td className='py-2.5 pr-3 font-sans text-muted-foreground'>
            {STATUS_TEXT[o.status]}
          </td>
          <td className='py-2.5 pr-3 text-right'>{fmtTime(o.createdTs)}</td>
          <td className='py-2.5 text-right font-sans'>
            <DisabledHint
              text={
                o.hasExchangeId
                  ? undefined
                  : t('order-exchange-has-not-acknowledged-order-yet-so')
              }
            >
              <button
                type='button'
                disabled={!o.hasExchangeId || cancel.isPending}
                onClick={() => setConfirming(o)}
                className='text-destructive hover:brightness-110 disabled:opacity-40'
              >
                {t('order-cancel-order-action')}
              </button>
            </DisabledHint>
          </td>
        </tr>
      ))}
      <CancelOrderDialog
        order={confirming}
        pending={cancel.isPending}
        onClose={() => setConfirming(null)}
        onConfirm={(o) => cancel.cancel(o, () => setConfirming(null))}
      />
    </TableShell>
  );
}

function CancelOrderDialog({
  order,
  pending,
  onClose,
  onConfirm,
}: {
  order: ActivityOrder | null;
  pending: boolean;
  onClose: () => void;
  onConfirm: (o: ActivityOrder) => void;
}) {
  if (!order) return null;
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
          {t('order-cancel-order-confirm')}
        </div>
        <div className='text-[11px] text-muted-foreground'>
          {t('order-order-stop-waiting-fill-anything-already')}
        </div>
        <ConfirmDetail
          rows={[
            [
              t('order-contract'),
              `${
                order.ref.marketType === 'perp'
                  ? displaySymbol(order.ref.symbol)
                  : order.ref.symbol
              } · ${EXCHANGE_NAMES[order.ref.exchange] ?? order.ref.exchange}`,
            ],
            [
              t('order-side-price'),
              `${order.side === 'buy' ? t('order-buy') : t('order-sell')} ${
                order.type === 'market'
                  ? t('order-market')
                  : order.price
                    ? withUnit(order.price, priceUnit(order.ref))
                    : '—'
              }`,
            ],
            [
              t('order-filled-total-done'),
              `${order.filledQuantity} / ${order.quantity}`,
            ],
          ]}
        />
        <div className='flex gap-2.5'>
          <button
            type='button'
            onClick={onClose}
            disabled={pending}
            className='basis-24 rounded-lg border border-input py-2.5 text-muted-foreground text-sm disabled:opacity-60'
          >
            {t('order-keep-order')}
          </button>
          <button
            type='button'
            disabled={pending}
            onClick={() => onConfirm(order)}
            className='flex-1 rounded-lg bg-destructive py-2.5 font-bold text-destructive-foreground text-sm hover:brightness-110 disabled:opacity-60'
          >
            {pending ? t('order-canceling') : t('order-cancel-order')}
          </button>
        </div>
      </div>
    </ModalSheet>
  );
}

function ConditionalHistoryRow({ leg: l }: { leg: ConditionalOrderView }) {
  const cond = conditionalTriggerBrief(l);
  const reason = conditionalFailReason(l);
  return (
    <tr className='border-border/60 border-b font-mono text-[11px]'>
      <td className='py-2.5 pr-3'>
        <Instrument
          ref={{
            exchange: l.exchange,
            marketType: l.marketType,
            symbol: l.symbol,
          }}
          simulated={l.simulated}
        />
        <span className='block font-sans text-[10px] text-muted-foreground'>
          {conditionalKindText(l)}
        </span>
      </td>
      <td className='py-2.5 pr-3 font-sans text-muted-foreground'>—</td>
      <td className='py-2.5 pr-3 text-right'>
        {cond
          ? t('tpsl-trigger-cond', { cond })
          : l.triggerAt !== undefined
            ? fmtTime(l.triggerAt)
            : '—'}
      </td>
      <td className='py-2.5 pr-3 text-right'>{conditionalQtyBrief(l)}</td>
      <td className='py-2.5 pr-3 font-sans'>
        <span
          className={
            l.status === 'failed' ? 'text-destructive' : 'text-muted-foreground'
          }
        >
          {CONDITIONAL_STATUS_TEXT[l.status]}
        </span>
        {reason && (
          <span className='block text-[10px] text-faint'>{reason}</span>
        )}
      </td>
      <td className='py-2.5 text-right'>{fmtTime(l.createdAt)}</td>
    </tr>
  );
}

function ConditionalHistoryCard({ leg: l }: { leg: ConditionalOrderView }) {
  const cond = conditionalTriggerBrief(l);
  const reason = conditionalFailReason(l);
  return (
    <div className='border-border/60 border-b last:border-0'>
      <HistoryCard
        ref={{
          exchange: l.exchange,
          marketType: l.marketType,
          symbol: l.symbol,
        }}
        simulated={l.simulated}
        time={l.createdAt}
        chips={
          <>
            <CardChip tone='accent'>{conditionalKindText(l)}</CardChip>
            <CardChip tone={l.status === 'failed' ? 'danger' : 'neutral'}>
              {CONDITIONAL_STATUS_TEXT[l.status]}
            </CardChip>
          </>
        }
      >
        <CardFields>
          <CardField
            label={t('option-trigger')}
            value={
              cond ?? (l.triggerAt !== undefined ? fmtTime(l.triggerAt) : '—')
            }
            wrap
          />
          <CardField
            label={t('order-quantity')}
            value={conditionalQtyBrief(l)}
            align='end'
          />
          {reason && (
            <CardField label={t('tpsl-reason')} value={reason} span={2} wrap />
          )}
        </CardFields>
      </HistoryCard>
    </div>
  );
}

export function OrderHistoryTable({
  rows,
  conditionals = [],
  highlightOrderId,
  ...paging
}: {
  rows: ActivityOrder[];
  conditionals?: ConditionalOrderView[];
  highlightOrderId?: string;
} & PagedTableProps) {
  const scrollHere = (el: HTMLElement | null) => {
    if (el && el.offsetParent !== null) el.scrollIntoView({ block: 'nearest' });
  };
  const items = [
    ...rows.map((o) => ({ ts: o.createdTs, id: o.localOrderId, order: o })),
    ...conditionals.map((c) => ({ ts: c.createdAt, id: c.id, cond: c })),
  ].sort((a, b) => b.ts - a.ts || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
  return (
    <TableShell
      {...paging}
      cards={items.map((it) => {
        if ('cond' in it)
          return <ConditionalHistoryCard key={it.id} leg={it.cond} />;
        const o = it.order;
        const unit = priceUnit(o.ref);
        return (
          <div
            key={o.localOrderId}
            ref={o.localOrderId === highlightOrderId ? scrollHere : undefined}
            className={cn(
              'border-border/60 border-b last:border-0',
              o.localOrderId === highlightOrderId && 'bg-primary/10',
            )}
          >
            <HistoryCard
              ref={o.ref}
              simulated={o.simulated}
              time={o.createdTs}
              nameAfter={<OrderNoteEntry order={o} className='ml-2' />}
              chips={
                <>
                  <SideChip side={o.side} />
                  <CardChip
                    tone={o.status === 'rejected' ? 'danger' : 'neutral'}
                  >
                    {STATUS_TEXT[o.status]}
                  </CardChip>
                  {o.reduceOnly && (
                    <CardChip>{t('order-reduce-only')}</CardChip>
                  )}
                  <OrderOriginTag origin={o.origin} />
                  <ExecKindTag kind={o.kind} />
                </>
              }
            >
              <CardFields>
                <CardField
                  label={t('order-order-price')}
                  value={
                    o.type === 'market'
                      ? t('order-market')
                      : o.price
                        ? withUnit(o.price, unit)
                        : '—'
                  }
                />
                <CardField
                  label={t('tpsl-avg-fill-price')}
                  value={
                    o.avgFillPrice && Number(o.avgFillPrice) > 0
                      ? withUnit(o.avgFillPrice, unit)
                      : '—'
                  }
                  align='end'
                />
                <CardField
                  label={t('option-filled-size')}
                  value={o.filledQuantity}
                />
                <CardField
                  label={t('perp-order-size-col')}
                  value={o.quantity}
                  align='end'
                />
              </CardFields>
            </HistoryCard>
          </div>
        );
      })}
      head={
        <>
          <th className='py-2 pr-3 font-normal'>{t('misc-instrument')}</th>
          <th className='py-2 pr-3 font-normal'>{t('order-side')}</th>
          <th className='py-2 pr-3 text-right font-normal'>
            {t('order-order-price')}
          </th>
          <th className='py-2 pr-3 text-right font-normal'>
            {t('order-filled-total')}
          </th>
          <th className='py-2 pr-3 font-normal'>{t('order-status')}</th>
          <th className='py-2 text-right font-normal'>
            {t('order-submitted')}
          </th>
        </>
      }
    >
      {items.map((it) => {
        if ('cond' in it)
          return <ConditionalHistoryRow key={it.id} leg={it.cond} />;
        const o = it.order;
        return (
          <tr
            key={o.localOrderId}
            ref={o.localOrderId === highlightOrderId ? scrollHere : undefined}
            className={cn(
              'border-border/60 border-b font-mono text-[11px]',
              o.localOrderId === highlightOrderId && 'bg-primary/10',
            )}
          >
            <td className='py-2.5 pr-3'>
              <Instrument
                ref={o.ref}
                simulated={o.simulated}
                after={<OrderNoteEntry order={o} className='ml-1.5' />}
              />
              <OrderOriginTag origin={o.origin} />
              <ExecKindTag kind={o.kind} />
            </td>
            <td className='py-2.5 pr-3 font-sans'>
              <span className={o.side === 'buy' ? 'text-up' : 'text-down'}>
                {o.side === 'buy' ? t('order-buy') : t('order-sell')}
              </span>
              {o.reduceOnly && (
                <span className='ml-1 text-[10px] text-faint'>
                  {t('order-reduce-only')}
                </span>
              )}
            </td>
            <OrderPriceCell order={o} />
            <td className='py-2.5 pr-3 text-right'>
              {o.filledQuantity} / {o.quantity}
            </td>
            <td className='py-2.5 pr-3 font-sans'>
              <span
                className={
                  o.status === 'filled'
                    ? 'text-foreground'
                    : o.status === 'rejected'
                      ? 'text-destructive'
                      : 'text-muted-foreground'
                }
              >
                {STATUS_TEXT[o.status]}
              </span>
            </td>
            <td className='py-2.5 text-right'>{fmtTime(o.createdTs)}</td>
          </tr>
        );
      })}
    </TableShell>
  );
}

export function ExternalFillTag({
  source,
}: {
  source: ActivityFill['source'];
}) {
  if (source !== 'external') return null;
  return (
    <Hint
      className='block font-sans text-[10px] text-warning'
      text={t('order-fill-came-from-exchange-side-placed')}
    >
      {t('order-exchange-side')}
    </Hint>
  );
}

export function FillHistoryTable({
  rows,
  ...paging
}: { rows: ActivityFill[] } & PagedTableProps) {
  return (
    <TableShell
      {...paging}
      cards={rows.map((f) => (
        <div
          key={`${f.ref.exchange}:${f.ref.symbol}:${f.fillId}`}
          className='border-border/60 border-b last:border-0'
        >
          <HistoryCard
            ref={f.ref}
            simulated={f.simulated}
            time={f.ts}
            chips={
              <>
                <SideChip side={f.side} />
                <CardChip>
                  {f.liquidity === 'maker' ? 'Maker' : 'Taker'}
                </CardChip>
                <ExternalFillTag source={f.source} />
                <ExecKindTag kind={f.kind} />
              </>
            }
          >
            <CardFields>
              <CardField
                label={t('order-fill-price')}
                value={withUnit(f.price, priceUnit(f.ref))}
              />
              <CardField
                label={t('order-quantity')}
                value={f.quantity}
                align='end'
              />
              <CardField
                label={t('order-fee')}
                value={`${f.fee} ${f.feeCurrency}`}
              />
            </CardFields>
          </HistoryCard>
        </div>
      ))}
      head={
        <>
          <th className='py-2 pr-3 font-normal'>{t('misc-instrument')}</th>
          <th className='py-2 pr-3 font-normal'>{t('order-side')}</th>
          <th className='py-2 pr-3 text-right font-normal'>
            {t('order-fill-price')}
          </th>
          <th className='py-2 pr-3 text-right font-normal'>
            {t('order-quantity')}
          </th>
          <th className='py-2 pr-3 text-right font-normal'>{t('order-fee')}</th>
          <th className='py-2 text-right font-normal'>
            {t('order-filled-at')}
          </th>
        </>
      }
    >
      {rows.map((f) => (
        <tr
          key={`${f.ref.exchange}:${f.ref.symbol}:${f.fillId}`}
          className='border-border/60 border-b font-mono text-[11px]'
        >
          <td className='py-2.5 pr-3'>
            <Instrument ref={f.ref} simulated={f.simulated} />
            <ExternalFillTag source={f.source} />
            <ExecKindTag kind={f.kind} />
          </td>
          <td className='py-2.5 pr-3 font-sans'>
            <span className={f.side === 'buy' ? 'text-up' : 'text-down'}>
              {f.side === 'buy' ? t('order-buy') : t('order-sell')}
            </span>
            <span className='ml-1 text-[10px] text-faint'>
              {f.liquidity === 'maker' ? 'Maker' : 'Taker'}
            </span>
          </td>
          <td className='py-2.5 pr-3 text-right'>
            {withUnit(f.price, priceUnit(f.ref))}
          </td>
          <td className='py-2.5 pr-3 text-right'>{f.quantity}</td>
          <td className='py-2.5 pr-3 text-right'>
            {f.fee} {f.feeCurrency}
          </td>
          <td className='py-2.5 text-right'>{fmtTime(f.ts)}</td>
        </tr>
      ))}
    </TableShell>
  );
}
