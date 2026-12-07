import type {
  AmendPerpPlanOrderTpslRequest,
  ExchangeId,
  PerpPlanOrder,
} from '@hoko/schemas';
import { snapToStep } from '@/lib/grid';
import { decStr } from '@/lib/perp-format';
import type { AccountScoped } from '@/lib/trade-account';

type PlanTpslOrder = Pick<
  PerpPlanOrder,
  'planOrderId' | 'symbol' | 'tpTriggerPrice' | 'slTriggerPrice'
> & { accountId: string };

export interface PlanTpslPatch {
  snappedTp: number;
  snappedSl: number;
  changedTp: boolean;
  changedSl: boolean;
  invalid: boolean;
  dirty: boolean;
  req?: AccountScoped<AmendPerpPlanOrderTpslRequest>;
}

export function planTpslPatch(args: {
  order: PlanTpslOrder;
  exchange: ExchangeId;
  tp: string;
  sl: string;
  tickSize: number;
  priceDp: number;
}): PlanTpslPatch {
  const { order: o, tickSize, priceDp } = args;
  const snapPx = (v: string) => {
    const n = Number(v);
    return n > 0 && tickSize > 0 ? snapToStep(n, tickSize, priceDp) : n;
  };
  const snappedTp = snapPx(args.tp);
  const snappedSl = snapPx(args.sl);
  const changedTp =
    snappedTp > 0 &&
    (o.tpTriggerPrice === undefined || snappedTp !== Number(o.tpTriggerPrice));
  const changedSl =
    snappedSl > 0 &&
    (o.slTriggerPrice === undefined || snappedSl !== Number(o.slTriggerPrice));
  const invalid = !changedTp && !changedSl;
  const dirty =
    args.tp !== (o.tpTriggerPrice ?? '') ||
    args.sl !== (o.slTriggerPrice ?? '');
  return {
    snappedTp,
    snappedSl,
    changedTp,
    changedSl,
    invalid,
    dirty,
    ...(invalid
      ? {}
      : {
          req: {
            exchange: args.exchange,
            accountId: o.accountId,
            symbol: o.symbol,
            planOrderId: o.planOrderId,
            ...(changedTp
              ? { takeProfitTriggerPrice: decStr(snappedTp, priceDp || 8) }
              : {}),
            ...(changedSl
              ? { stopLossTriggerPrice: decStr(snappedSl, priceDp || 8) }
              : {}),
          },
        }),
  };
}

export function planTpslLegRequest(args: {
  order: PlanTpslOrder;
  exchange: ExchangeId;
  side: 'tp' | 'sl';
  price: string;
  tickSize: number;
  priceDp: number;
}): AccountScoped<AmendPerpPlanOrderTpslRequest> | undefined {
  const { order: o, side, price } = args;
  return planTpslPatch({
    order: o,
    exchange: args.exchange,
    tp: side === 'tp' ? price : (o.tpTriggerPrice ?? ''),
    sl: side === 'sl' ? price : (o.slTriggerPrice ?? ''),
    tickSize: args.tickSize,
    priceDp: args.priceDp,
  }).req;
}
