import type { MarketType, OptionUnderlying } from '@hoko/schemas';

export type NativeTriggerPriceSource = 'last' | 'mark' | 'index';

export interface ExchangeCapabilities {
  marketTypes: MarketType[];
  optionUnderlyings?: OptionUnderlying[];

  orders: {
    timeInForce: Array<'gtc' | 'ioc' | 'fok' | 'postOnly'>;
    amend: boolean;
    attachedTpSl: { perp: boolean; option: boolean };
    amendAttachedTpSl?: boolean;
    optionReduceOnly: boolean;
  };

  conditional: {
    stopMarket: boolean;
    stopLimit: boolean;
    trailingStop: boolean;
    triggerPriceSources: NativeTriggerPriceSource[];
    attachedTpSl?: boolean;
    amend?: boolean;
    amendAttachedTpSl?: boolean;
  };

  perp?: {
    marginModes: Array<'cross' | 'isolated'>;
    hedgeMode: boolean;
  };

  broker: {
    mechanism:
      | 'clientOrderIdPrefix'
      | 'orderParam'
      | 'header'
      | 'accountLevel'
      | 'none';
  };

  copyTrading?: { nativeApi: boolean };

  accountStream: {
    orders: boolean;
    fills: boolean;
    positions: boolean;
    balances: boolean;
  };

  history: {
    fillsWindowMs: number;
    fillsDeepWindowMs?: number;
    querySpanMs?: number;
    orderHistory: boolean;
    orderHistoryWindowMs?: number;
    orderHistoryDeepWindowMs?: number;
  };
}

export const DAYS_MS = 86_400_000;
