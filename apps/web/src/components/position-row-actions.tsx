import type { PortfolioPositionRow } from '@hoko/schemas';
import { useState } from 'react';
import { ClosePerpPositionDialog } from '@/components/close-perp-position-dialog';
import { ClosePositionDialog } from '@/components/close-position-dialog';
import { ConfirmDetail } from '@/components/confirm-detail';
import { DisabledHint } from '@/components/hint';
import { ModalSheet } from '@/components/modal-sheet';
import { useOptionOpenOrders } from '@/components/option-activity-panel';
import { useOptionWholeContracts } from '@/hooks/use-option-market';
import { t } from '@/i18n';
import { exchangeName } from '@/lib/exchanges';
import {
  type CloseOptionPositionRequest,
  useCloseOptionPosition,
} from '@/lib/option-orders';
import {
  optionCloseDetailRows,
  optionMarketCloseVars,
  pendingCloseBaseQty,
  pendingCloseOrders,
} from '@/lib/option-position-close';
import { PERP_TRADE_EXCHANGES } from '@/lib/perp-orders';

const OPTION_ACTIONABLE: readonly string[] = ['okx', 'deribit'];

const BTN =
  'tap-h rounded border border-input px-2.5 py-1 text-[11px] text-muted-foreground hover:border-destructive/60 hover:text-destructive disabled:opacity-60';
const BTN_DANGER =
  'tap-h rounded border border-destructive/60 px-2.5 py-1 text-[11px] font-semibold text-destructive hover:bg-destructive/10 disabled:pointer-events-none disabled:opacity-60';

function NotActionable({ exchange }: { exchange: string }) {
  return (
    <span className='text-[11px] text-faint'>
      {t('positions-v0-positions-view-only-here-manage', {
        v0: exchangeName(exchange),
      })}
    </span>
  );
}

function PerpActions({ row }: { row: PortfolioPositionRow }) {
  const [closing, setClosing] = useState(false);
  if (!PERP_TRADE_EXCHANGES.includes(row.exchange)) {
    return <NotActionable exchange={row.exchange} />;
  }
  return (
    <>
      <button type='button' onClick={() => setClosing(true)} className={BTN}>
        {t('positions-close-reduce')}
      </button>
      {closing && (
        <ClosePerpPositionDialog
          position={{ ...row.position, accountId: row.accountId }}
          exchange={row.exchange}
          simulated={row.simulated}
          onClose={() => setClosing(false)}
        />
      )}
    </>
  );
}

function OptionActions({ row }: { row: PortfolioPositionRow }) {
  const p = { ...row.position, accountId: row.accountId };
  const close = useCloseOptionPosition();
  const orders = useOptionOpenOrders().data?.orders ?? [];
  const [closingOpen, setClosingOpen] = useState(false);
  const [closeAll, setCloseAll] = useState<{
    qtyText: string;
    vars: CloseOptionPositionRequest;
  } | null>(null);
  const [closeAllOpen, setCloseAllOpen] = useState(false);
  const whole = useOptionWholeContracts(p.ref.exchange, p.ref.symbol);

  if (!OPTION_ACTIONABLE.includes(row.exchange)) {
    return <NotActionable exchange={row.exchange} />;
  }

  const pendingBase = pendingCloseBaseQty(p, orders);
  const fullyPending =
    pendingBase > 0 && Number(p.quantity) - pendingBase < 1e-12;

  return (
    <>
      <button
        type='button'
        disabled={close.isPending}
        onClick={() => setClosingOpen(true)}
        className={BTN}
      >
        {t('positions-close')}
      </button>
      <DisabledHint
        text={
          fullyPending
            ? t('positions-full-size-already-working-close-orders')
            : undefined
        }
      >
        <button
          type='button'
          disabled={close.isPending || fullyPending}
          onClick={() => {
            setCloseAll(optionMarketCloseVars(p, pendingBase, whole));
            setCloseAllOpen(true);
          }}
          className={BTN_DANGER}
        >
          {close.isPending && close.variables?.execution === 'market'
            ? t('positions-closing')
            : t('perp-close-all-market')}
        </button>
      </DisabledHint>

      {closingOpen && (
        <ClosePositionDialog
          position={p}
          exchangeName={exchangeName(row.exchange)}
          pendingOrders={pendingCloseOrders(p, orders)}
          close={close}
          onClose={() => setClosingOpen(false)}
        />
      )}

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
              <ConfirmDetail rows={optionCloseDetailRows(p, closeAll)} />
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
    </>
  );
}

export function PositionRowActions({ row }: { row: PortfolioPositionRow }) {
  const mt = row.position.ref.marketType;
  if (mt === 'perp') return <PerpActions row={row} />;
  if (mt === 'option') return <OptionActions row={row} />;
  return null;
}
