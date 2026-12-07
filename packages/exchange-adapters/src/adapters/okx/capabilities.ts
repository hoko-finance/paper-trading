import { optionUnderlyingsOf } from '@hoko/schemas';
import { DAYS_MS, type ExchangeCapabilities } from '../../core/capabilities';

export const okxCapabilities: ExchangeCapabilities = {
  marketTypes: ['spot', 'perp', 'option'],
  optionUnderlyings: optionUnderlyingsOf('okx'),
  orders: {
    timeInForce: ['gtc', 'ioc', 'fok', 'postOnly'],
    amend: true,
    attachedTpSl: { perp: true, option: false },
    amendAttachedTpSl: true,
    optionReduceOnly: false,
  },
  conditional: {
    stopMarket: true,
    stopLimit: true,
    trailingStop: false,
    triggerPriceSources: ['last', 'mark', 'index'],
    attachedTpSl: true,
    amend: true,
    amendAttachedTpSl: true,
  },
  perp: {
    marginModes: ['cross', 'isolated'],
    hedgeMode: true,
  },
  broker: { mechanism: 'clientOrderIdPrefix' },
  copyTrading: { nativeApi: true },
  accountStream: { orders: true, fills: true, positions: true, balances: true },
  history: {
    fillsWindowMs: 3 * DAYS_MS,
    fillsDeepWindowMs: 90 * DAYS_MS,
    orderHistory: true,
    orderHistoryWindowMs: 7 * DAYS_MS,
    orderHistoryDeepWindowMs: 90 * DAYS_MS,
  },
};
