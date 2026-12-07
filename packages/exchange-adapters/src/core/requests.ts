import type { Decimal, ExchangeId, InstrumentRef } from '@hoko/schemas';
import type { NativeTriggerPriceSource } from './capabilities';
import { InvalidOrderError } from './errors';

export interface PlaceOrderRequest {
  ref: InstrumentRef;
  side: 'buy' | 'sell';
  type: 'market' | 'limit';
  quantity: Decimal;
  price?: Decimal;
  timeInForce?: 'gtc' | 'ioc' | 'fok' | 'postOnly';
  reduceOnly?: boolean;
  positionSide?: 'long' | 'short';
  marginMode?: 'cross' | 'isolated' | 'cash';
  clientOrderId: string;
  priceRounding?: 'nearest' | 'down' | 'up';
  attached?: {
    takeProfit?: AttachedTpSl;
    stopLoss?: AttachedTpSl;
  };
}

export interface AttachedTpSl {
  triggerPrice: Decimal;
  source: NativeTriggerPriceSource;
  execution: 'market' | 'limit';
  price?: Decimal;
}

export function attachedLimitPrice(
  exchange: ExchangeId,
  leg: 'tp' | 'sl',
  spec: AttachedTpSl,
): Decimal {
  if (spec.price === undefined || !(Number(spec.price) > 0)) {
    throw new InvalidOrderError(
      exchange,
      'UNKNOWN',
      `attached ${leg}: limit execution requires a positive price`,
    );
  }
  return spec.price;
}

export interface AmendAttachedTpslRequest {
  ref: InstrumentRef;
  orderId: string;
  side: 'buy' | 'sell';
  reduceOnly?: boolean;
  positionSide?: 'long' | 'short';
  takeProfit?: AttachedTpSl | 'remove';
  stopLoss?: AttachedTpSl | 'remove';
}

export function isRemovalOnlyAttachedTpsl(
  req: Pick<AmendAttachedTpslRequest, 'takeProfit' | 'stopLoss'>,
): boolean {
  return (
    (req.takeProfit === undefined || req.takeProfit === 'remove') &&
    (req.stopLoss === undefined || req.stopLoss === 'remove')
  );
}

export interface AmendOrderRequest {
  ref: InstrumentRef;
  orderId?: string;
  clientOrderId?: string;
  newPrice?: Decimal;
  newQuantity?: Decimal;
  priceRounding?: 'nearest' | 'down' | 'up';
}

export interface PlaceConditionalOrderRequest {
  ref: InstrumentRef;
  side: 'buy' | 'sell';
  quantity: Decimal;
  trigger: {
    source: NativeTriggerPriceSource;
    price: Decimal;
    direction: 'risesTo' | 'fallsTo';
  };
  execution: { type: 'market' | 'limit'; price?: Decimal };
  trailingOffset?: Decimal;
  reduceOnly?: boolean;
  marginMode?: 'cross' | 'isolated' | 'cash';
  positionSide?: 'long' | 'short';
  attached?: {
    takeProfit?: AttachedTpSl;
    stopLoss?: AttachedTpSl;
  };
  clientOrderId: string;
}

export interface AmendConditionalOrderRequest {
  ref: InstrumentRef;
  conditionalOrderId: string;
  newTriggerPrice?: Decimal;
  newPrice?: Decimal;
  newQuantity?: Decimal;
  quantity: Decimal;
  execution: 'market' | 'limit';
  newExecution?: 'market' | 'limit';
  newTriggerSource?: NativeTriggerPriceSource;
  triggerDirection?: 'risesTo' | 'fallsTo';
}

export interface AmendConditionalAttachedTpslRequest {
  ref: InstrumentRef;
  conditionalOrderId: string;
  side: 'buy' | 'sell';
  reduceOnly?: boolean;
  positionSide?: 'long' | 'short';
  takeProfit?: AttachedTpSl | 'remove';
  stopLoss?: AttachedTpSl | 'remove';
}

export interface CancelPositionTpslRequest {
  ref: InstrumentRef;
  orderId: string;
  legs?: ('takeProfit' | 'stopLoss')[];
}

export interface AmendPositionTpslRequest {
  ref: InstrumentRef;
  orderId: string;
  takeProfit?: AmendPositionTpslLeg;
  stopLoss?: AmendPositionTpslLeg;
  quantity?: Decimal;
}

export interface AmendPositionTpslLeg {
  triggerPrice?: Decimal;
  price?: Decimal;
  execution?: 'market' | 'limit';
  triggerSource?: NativeTriggerPriceSource;
}

export interface ConditionalOrder {
  ref: InstrumentRef;
  conditionalOrderId: string;
  clientOrderId: string;
  status: 'active' | 'triggered' | 'canceled' | 'failed';
  request: PlaceConditionalOrderRequest;
  unknownFields?: Array<'side' | 'reduceOnly'>;
  paused?: boolean;
  triggeredOrderId?: string;
  attached?: {
    takeProfit?: AttachedTpSl;
    stopLoss?: AttachedTpSl;
  };
  createdTs?: number;
}
