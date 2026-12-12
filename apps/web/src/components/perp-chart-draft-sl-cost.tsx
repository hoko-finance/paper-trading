import { type ReactNode, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { t } from '@/i18n';
import { fmtPrice } from '@/lib/price-format';
import {
  type DraftSlEstimate,
  type DraftTpEstimate,
  estimateDraftSlCost,
  estimateDraftTpProfit,
} from '@/lib/vela/draft-sl-estimate';
import {
  draftLegKey,
  draftLegOfKey,
  draftRatioText,
} from '@/lib/vela/draft-tpsl';
import type { LabelAnchor } from '@/lib/vela/perp-vela-chart';
import type { PriceBand } from '@/lib/vela/pick-orders';
import type { ChartPick } from './perp-chart-pick-order';
import { EstRow, feeRateText, PriceTagPopover } from './perp-chart-tpsl-pnl';

const SL_KEY = draftLegKey({ leg: 'sl' });

export function useChartDraftSlCost({
  draft,
  qty,
  exchange,
  feeRate,
  tick,
  slippagePct,
  band,
  busy,
}: {
  draft: ChartPick | undefined;
  qty: number | undefined;
  exchange: string | undefined;
  feeRate?: number | undefined;
  tick: string | undefined;
  slippagePct: number;
  band: PriceBand | undefined;
  busy: boolean;
}): {
  hover: (key: string | undefined, anchor?: LabelAnchor) => void;
  popover: ReactNode;
} {
  const [at, setAt] = useState<{ key: string; anchor: LabelAnchor } | null>(
    null,
  );
  const sl = draft?.tpsl?.sl;
  const slEst = useMemo(
    () =>
      draft && !draft.confirmed && sl !== undefined && exchange
        ? estimateDraftSlCost({
            order: draft.order,
            anchor: Number(draft.price),
            sl: Number(sl),
            qty,
            exchange,
            feeRate,
            tick,
            slippagePct,
            band,
          })
        : undefined,
    [draft, sl, qty, exchange, feeRate, tick, slippagePct, band],
  );
  const ref = at ? draftLegOfKey(at.key) : undefined;
  const tier =
    ref?.leg === 'tp'
      ? draft?.tpsl?.tp?.find((x) => x.id === ref.id)
      : undefined;
  const tpEst =
    tier && draft && !draft.confirmed && exchange
      ? estimateDraftTpProfit({
          order: draft.order,
          anchor: Number(draft.price),
          tp: Number(tier.price),
          ratio: Number(tier.ratio),
          qty,
          exchange,
          feeRate,
          tick,
          slippagePct,
          band,
        })
      : undefined;
  const hover = (key: string | undefined, anchor?: LabelAnchor) =>
    setAt((cur) =>
      key && anchor && (key === SL_KEY || draftLegOfKey(key)?.leg === 'tp')
        ? { key, anchor }
        : cur === null
          ? cur
          : null,
    );
  const body =
    !at || busy ? null : at.key === SL_KEY ? (
      slEst && sl !== undefined ? (
        <DraftSlCostRows est={slEst} sl={Number(sl)} tick={tick} />
      ) : null
    ) : tpEst && tier ? (
      <DraftTpProfitRows
        est={tpEst}
        tp={Number(tier.price)}
        share={draftRatioText(tier.ratio)}
        tick={tick}
      />
    ) : null;
  const popover =
    at && body
      ? createPortal(
          <PriceTagPopover anchor={at.anchor}>{body}</PriceTagPopover>,
          document.body,
        )
      : null;
  return { hover, popover };
}

function DraftSlCostRows({
  est,
  sl,
  tick,
}: {
  est: DraftSlEstimate;
  sl: number;
  tick: string | undefined;
}) {
  const rate = feeRateText(est.feeRate);
  return (
    <>
      <div className='mb-1.5 font-medium'>
        {t('perp-chart-draft-sl-cost-title', { price: fmtPrice(sl, tick) })}
      </div>
      <div className='flex flex-col gap-1'>
        <EstRow
          label={t('perp-chart-draft-sl-cost-loss')}
          value={-est.loss}
          tone
        />
        <EstRow
          label={t('perp-chart-draft-sl-cost-open-fee', { rate })}
          value={-est.openFee}
        />
        <EstRow
          label={t('perp-chart-tpsl-pnl-fee', { rate })}
          value={-est.closeFee}
        />
        {est.slippage !== undefined && (
          <EstRow
            label={t('perp-chart-draft-sl-cost-slippage')}
            value={-est.slippage}
          />
        )}
        <EstRow
          label={t('perp-chart-draft-sl-cost-total')}
          value={-est.total}
          strong
          tone
        />
      </div>
      {est.feeDefault && (
        <div className='mt-1.5 text-[10px] text-faint leading-snug'>
          {t('perp-chart-tpsl-pnl-default-fee')}
        </div>
      )}
    </>
  );
}

function DraftTpProfitRows({
  est,
  tp,
  share,
  tick,
}: {
  est: DraftTpEstimate;
  tp: number;
  share: string | undefined;
  tick: string | undefined;
}) {
  const rate = feeRateText(est.feeRate);
  const price = fmtPrice(tp, tick);
  return (
    <>
      <div className='mb-1.5 font-medium'>
        {share
          ? t('perp-chart-draft-tp-profit-title-share', { price, share })
          : t('perp-chart-draft-tp-profit-title', { price })}
      </div>
      <div className='flex flex-col gap-1'>
        <EstRow
          label={t('perp-chart-draft-tp-profit-gain')}
          value={est.profit}
          tone
        />
        <EstRow
          label={t('perp-chart-draft-sl-cost-open-fee', { rate })}
          value={-est.openFee}
        />
        <EstRow
          label={t('perp-chart-tpsl-pnl-fee', { rate })}
          value={-est.closeFee}
        />
        {est.slippage !== undefined && (
          <EstRow
            label={t('perp-chart-draft-sl-cost-slippage')}
            value={-est.slippage}
          />
        )}
        <EstRow
          label={t('perp-chart-draft-sl-cost-total')}
          value={est.total}
          strong
          tone
        />
      </div>
      {est.feeDefault && (
        <div className='mt-1.5 text-[10px] text-faint leading-snug'>
          {t('perp-chart-tpsl-pnl-default-fee')}
        </div>
      )}
    </>
  );
}
