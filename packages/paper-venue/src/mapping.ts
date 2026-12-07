import type { ConditionalOrder } from '@hoko/exchange-adapters';
import {
  PAPER_COIN_CURRENCIES,
  type PaperCoinCurrency,
} from '@hoko/paper-exchange';
import {
  type Fill,
  type NormalizedRejectReason,
  type Order,
  PERP_RULES_DEFAULT_TRIGGER_SOURCE,
  type PositionTpslLeg,
} from '@hoko/schemas';

const MISSING_TRIGGER_SOURCE = PERP_RULES_DEFAULT_TRIGGER_SOURCE;

import { formatDecimal } from '@hoko/schemas';
import { paperRef, perpRef } from './market';
import type { StoredPaperFill, StoredPaperOrder } from './store';

const dec = (n: number) => formatDecimal(n);

export function isOrderView(o: StoredPaperOrder): boolean {
  return o.kind === 'regular' || o.triggeredAt !== null;
}

const REJECT_REASONS: Record<string, NormalizedRejectReason> = {
  insufficient_margin: 'INSUFFICIENT_BALANCE',
  invalid_leverage: 'LEVERAGE_EXCEEDED',
  leverage_exceeds_tier: 'LEVERAGE_EXCEEDED',
  insufficient_depth: 'MAX_SIZE_EXCEEDED',
  empty_book: 'MAX_SIZE_EXCEEDED',
  notional_cap: 'MAX_SIZE_EXCEEDED',
  reduce_only_no_position: 'REDUCE_ONLY_CONFLICT',
};

export function toSchemaOrder(
  o: StoredPaperOrder,
  parentClientOrderId?: string,
): Order {
  const triggered = o.kind !== 'regular';
  const algoClientOrderId = !triggered
    ? undefined
    : o.kind === 'attached_tpsl'
      ? parentClientOrderId
      : o.clientOrderId;
  const reject =
    o.status === 'rejected'
      ? (REJECT_REASONS[o.statusReason ?? ''] ?? 'UNKNOWN')
      : undefined;
  return {
    ref: paperRef(o.source, o.symbol, o.marketType),
    orderId: o.id,
    clientOrderId: triggered ? '' : o.clientOrderId,
    side: o.side,
    type: o.orderType,
    ...(o.price !== null ? { price: dec(o.price) } : {}),
    quantity: dec(o.quantity ?? o.filledQuantity),
    filledQuantity: dec(o.filledQuantity),
    ...(o.avgFillPrice !== null ? { avgFillPrice: dec(o.avgFillPrice) } : {}),
    status: o.status,
    ...(reject ? { rejectReason: reject } : {}),
    reduceOnly: o.reduceOnly,
    marginMode: o.marginMode,
    createdTs: (o.triggeredAt ?? o.createdAt).getTime(),
    updatedTs: o.updatedAt.getTime(),
    ...(algoClientOrderId ? { algoClientOrderId } : {}),
    kind: triggered ? 'trigger' : 'normal',
    ...(o.tpslRole ? { triggerLeg: o.tpslRole } : {}),
  };
}

export function toSchemaFill(
  f: StoredPaperFill,
  order: StoredPaperOrder | undefined,
): Fill {
  const regular = order?.kind === 'regular';
  const currency = fillCurrency(f);
  return {
    ref: paperRef(f.source, f.symbol, f.marketType),
    fillId: f.id,
    orderId: f.orderId,
    ...(regular && order ? { clientOrderId: order.clientOrderId } : {}),
    side: f.side,
    price: dec(f.price),
    quantity: dec(f.qty),
    fee: dec(f.fee),
    feeCurrency: currency,
    liquidity: f.liquidity,
    ...(order ? { kind: regular ? 'normal' : 'trigger' } : {}),
    ...(f.realizedPnl !== 0
      ? { realizedPnl: dec(f.realizedPnl), realizedPnlCurrency: currency }
      : {}),
    ts: f.ts.getTime(),
  };
}

function fillCurrency(f: Pick<StoredPaperFill, 'marketType' | 'symbol'>) {
  return f.marketType === 'option'
    ? (paperOptionCurrencyOf(f.symbol) ?? 'USDT')
    : 'USDT';
}

export function paperOptionCurrencyOf(
  symbol: string,
): PaperCoinCurrency | null {
  const head = symbol.split('-')[0]?.toUpperCase() ?? '';
  return (PAPER_COIN_CURRENCIES as readonly string[]).includes(head)
    ? (head as PaperCoinCurrency)
    : null;
}

const DIRECTION = { rise: 'risesTo', fall: 'fallsTo' } as const;

export function toConditionalOrder(o: StoredPaperOrder): ConditionalOrder {
  const status: ConditionalOrder['status'] =
    o.triggeredAt !== null
      ? 'triggered'
      : o.status === 'canceled' || o.status === 'expired'
        ? 'canceled'
        : o.status === 'rejected'
          ? 'failed'
          : 'active';
  return {
    ref: perpRef(o.source, o.symbol),
    conditionalOrderId: o.id,
    clientOrderId: o.clientOrderId,
    status,
    request: {
      ref: perpRef(o.source, o.symbol),
      side: o.side,
      quantity: dec(o.quantity ?? 0),
      trigger: {
        source: o.triggerSource ?? MISSING_TRIGGER_SOURCE,
        price: dec(o.triggerPrice ?? 0),
        direction: DIRECTION[o.triggerDirection ?? 'rise'],
      },
      execution: {
        type: o.orderType,
        ...(o.price !== null ? { price: dec(o.price) } : {}),
      },
      reduceOnly: o.reduceOnly,
      marginMode: o.marginMode,
      clientOrderId: o.clientOrderId,
    },
    createdTs: o.createdAt.getTime(),
  };
}

export function toPositionTpslLeg(
  leg: StoredPaperOrder,
  parent: StoredPaperOrder,
): PositionTpslLeg {
  const qty = Math.min(
    leg.quantity ?? parent.filledQuantity,
    parent.filledQuantity,
  );
  return {
    leg: leg.tpslRole === 'tp' ? 'takeProfit' : 'stopLoss',
    orderId: parent.id,
    triggerPrice: dec(leg.triggerPrice ?? 0),
    source: leg.triggerSource ?? MISSING_TRIGGER_SOURCE,
    execution: leg.orderType,
    ...(leg.orderType === 'limit' && leg.price !== null
      ? { orderPrice: dec(leg.price) }
      : {}),
    quantity: dec(qty),
    clientOrderId: parent.clientOrderId,
    createdTs: leg.createdAt.getTime(),
    scope: 'order',
  };
}
