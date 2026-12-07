import type {
  AccountModeBlocker,
  ApiKeyCheckResult,
  Balance,
  Candle,
  CandleInterval,
  ChartInterval,
  Decimal,
  ExchangeId,
  Fill,
  FundingRate,
  InstrumentMeta,
  InstrumentRef,
  MarketType,
  OptionChain,
  OptionQuote,
  OptionSettle,
  OptionUnderlying,
  Order,
  OrderBook,
  Position,
  PositionTpsl,
  ReferenceCandleType,
  Ticker,
} from '@hoko/schemas';
import type {
  AmendAttachedTpslRequest,
  AmendConditionalAttachedTpslRequest,
  AmendConditionalOrderRequest,
  AmendOrderRequest,
  AmendPositionTpslRequest,
  CancelPositionTpslRequest,
  ConditionalOrder,
  PlaceConditionalOrderRequest,
  PlaceOrderRequest,
} from './requests';
import type { ConnectionStatus, Subscription } from './subscription';

export interface IndexPrice {
  underlying: OptionUnderlying;
  price: Decimal;
  ts: number;
}

export interface PriceLimit {
  maxBuy?: Decimal;
  minSell?: Decimal;
}

export interface PublicMarketClient {
  readonly exchange: ExchangeId;

  getInstruments(type: MarketType): Promise<InstrumentMeta[]>;
  getTicker(ref: InstrumentRef): Promise<Ticker>;
  getTickers(type: MarketType): Promise<Ticker[]>;
  getOrderBook(ref: InstrumentRef, depth?: number): Promise<OrderBook>;
  getCandles(
    ref: InstrumentRef,
    interval: ChartInterval,
    limit?: number,
    opts?: { before?: number },
  ): Promise<Candle[]>;
  getReferenceCandles?(
    type: ReferenceCandleType,
    ref: InstrumentRef,
    interval: ChartInterval,
    limit?: number,
    opts?: { before?: number },
  ): Promise<Candle[]>;
  getFundingRate(ref: InstrumentRef): Promise<FundingRate>;
  getPriceLimit?(ref: InstrumentRef): Promise<PriceLimit>;
  getIndexPrice(underlying: OptionUnderlying): Promise<Decimal>;
  getFillIndexPrice?(args: {
    symbol: string;
    fillId: string;
    ts: number;
  }): Promise<Decimal | undefined>;
  getOptionDeliveryPrice?(
    ref: InstrumentRef,
    expiryTs: number,
  ): Promise<Decimal | undefined>;
  getOptionExpiries(
    underlying: OptionUnderlying,
    settle?: OptionSettle,
  ): Promise<number[]>;
  getOptionChain(
    underlying: OptionUnderlying,
    expiryTs: number,
    settle?: OptionSettle,
  ): Promise<OptionChain>;

  watchTickers(refs: InstrumentRef[]): Subscription<Ticker>;
  watchOrderBook(ref: InstrumentRef, depth?: number): Subscription<OrderBook>;
  watchCandles?(
    ref: InstrumentRef,
    interval: CandleInterval,
  ): Subscription<Candle>;
  watchOptionQuotes(
    underlying: OptionUnderlying,
    expiryTs: number,
  ): Subscription<OptionQuote>;
  watchIndexPrices(underlyings: OptionUnderlying[]): Subscription<IndexPrice>;
  watchStatus(): Subscription<ConnectionStatus>;
  watchCandleStatus?(): Subscription<ConnectionStatus>;

  close(): Promise<void>;
}

export interface TradingEligibility {
  eligible: boolean;
  mode?: string;
  switchable?: boolean;
  blockedReason?: string;
  blockedCodes?: AccountModeBlocker[];
}

export interface AccountMarginSummary {
  available?: Decimal;
  equityUsd?: Decimal;
  walletBalance?: Decimal;
}

export interface MaxAvailableSize {
  buy?: Decimal;
  sell?: Decimal;
}

export interface PerpMaxOpenQuery {
  marginMode: 'cross' | 'isolated';
  orderType: 'market' | 'limit';
  price?: Decimal;
  leverage: { long: number; short: number };
}

export interface PerpMaxOpenSize {
  buy?: Decimal;
  sell?: Decimal;
}

export interface OptionSettlementRecord {
  symbol: string;
  side?: 'long' | 'short';
  quantity?: Decimal;
  settlementPrice?: Decimal;
  indexPrice?: Decimal;
  pnl: Decimal;
  pnlCurrency: string;
  exchangeRecordId: string;
  ts: number;
  raw?: unknown;
}

export interface FundingPayment {
  ref: InstrumentRef;
  recordId: string;
  amount: string;
  currency: string;
  ts: number;
}

export interface PositionHistoryRecord {
  ref: InstrumentRef;
  recordKey: string;
  side: 'long' | 'short';
  marginMode: 'cross' | 'isolated';
  closed: boolean;
  openedAt: number;
  updatedAt: number;
  openQuantity?: Decimal;
  closedQuantity?: Decimal;
  openAvgPrice?: Decimal;
  closeAvgPrice?: Decimal;
  pnl: Decimal;
  fee: Decimal;
  funding: Decimal;
  liquidationPenalty?: Decimal;
  netPnl?: Decimal;
  currency: string;
}

export interface AccountTransfer {
  recordId: string;
  amount: string;
  currency: string;
  ts: number;
  usdValue?: string;
}

export type ConditionalOrderState =
  | 'live'
  | 'triggered'
  | 'canceled'
  | 'unknown';

export interface ConditionalOrderChildren {
  state: ConditionalOrderState;
  childOrderIds: string[];
}

export interface PerpLeverageSetting {
  long?: number;
  short?: number;
  perSide: boolean;
  reduceOnlySupported?: boolean;
  planReduceOnlySupported?: boolean;
}

export type PerpPositionMode = 'one_way' | 'hedge';

export type PositionChange =
  | {
      kind: 'update';
      ref: InstrumentRef;
      ts: number;
      quantity: string;
    }
  | { kind: 'resync'; ts: number };

export interface PrivateTradingClient {
  readonly exchange: ExchangeId;

  verifyCredentials(): Promise<ApiKeyCheckResult>;

  getBalances(): Promise<Balance[]>;
  getAccountMargin?(): Promise<AccountMarginSummary>;
  getPositions(type?: MarketType): Promise<Position[]>;
  setLeverage(
    ref: InstrumentRef,
    leverage: number,
    marginMode: 'cross' | 'isolated',
    posSide?: 'long' | 'short',
  ): Promise<void>;
  adjustPositionMargin?(
    ref: InstrumentRef,
    params: {
      positionSide: 'long' | 'short';
      type: 'add' | 'reduce';
      amount: string;
    },
  ): Promise<void>;
  getLeverage?(
    ref: InstrumentRef,
    marginMode: 'cross' | 'isolated',
  ): Promise<PerpLeverageSetting>;
  getPerpPositionMode?(): Promise<PerpPositionMode | undefined>;
  planReduceOnlySupported?(): Promise<boolean | undefined>;
  getMaxAvailable?(
    ref: InstrumentRef,
    opts?: { marginMode?: 'cross' | 'isolated' | 'cash' },
  ): Promise<MaxAvailableSize | undefined>;
  getPerpMaxOpen?(
    ref: InstrumentRef,
    query: PerpMaxOpenQuery,
  ): Promise<PerpMaxOpenSize | undefined>;

  placeOrder(req: PlaceOrderRequest): Promise<Order>;
  amendOrder(req: AmendOrderRequest): Promise<void>;
  amendAttachedTpsl?(req: AmendAttachedTpslRequest): Promise<void>;
  cancelOrder(
    ref: InstrumentRef,
    id: { orderId?: string; clientOrderId?: string },
  ): Promise<void>;
  getOrder(
    ref: InstrumentRef,
    id: { orderId?: string; clientOrderId?: string },
  ): Promise<Order>;
  getOpenOrders(type?: MarketType): Promise<Order[]>;
  getFills(params: {
    since: number;
    until?: number;
    type?: MarketType;
    deep?: boolean;
  }): Promise<Fill[]>;
  getOrderHistory?(params: {
    since: number;
    type?: MarketType;
    deep?: boolean;
  }): Promise<Order[]>;
  getOptionSettlements?(params: {
    since: number;
  }): Promise<OptionSettlementRecord[]>;
  getFundingHistory?(params: {
    since: number;
    type?: MarketType;
    strict?: boolean;
  }): Promise<FundingPayment[]>;
  getPositionHistory?(params: {
    since: number;
    signal?: AbortSignal;
  }): Promise<PositionHistoryRecord[]>;
  getAccountTransfers?(params: {
    since: number;
    currencies?: readonly string[];
  }): Promise<AccountTransfer[]>;

  placeConditionalOrder(
    req: PlaceConditionalOrderRequest,
  ): Promise<ConditionalOrder>;
  cancelConditionalOrder(
    ref: InstrumentRef,
    conditionalOrderId: string,
  ): Promise<void>;
  amendConditionalOrder?(req: AmendConditionalOrderRequest): Promise<void>;
  amendConditionalAttachedTpsl?(
    req: AmendConditionalAttachedTpslRequest,
  ): Promise<void>;
  amendPositionTpsl?(req: AmendPositionTpslRequest): Promise<void>;
  cancelPositionTpsl?(req: CancelPositionTpslRequest): Promise<void>;
  getOpenConditionalOrders(type?: MarketType): Promise<ConditionalOrder[]>;
  getConditionalOrderState?(
    ref: InstrumentRef,
    conditionalOrderId: string,
  ): Promise<ConditionalOrderState>;
  getConditionalOrderChildren?(
    ref: InstrumentRef,
    conditionalOrderId: string,
  ): Promise<ConditionalOrderChildren>;
  getPositionTpsl?(type?: MarketType): Promise<PositionTpsl[]>;
  getAttachedTpslState?(
    ref: InstrumentRef,
    orderId: string,
  ): Promise<{ takeProfit?: boolean; stopLoss?: boolean }>;

  getTakerFeeRate?(ref: InstrumentRef): Promise<number | undefined>;

  getTradingEligibility?(type: MarketType): Promise<TradingEligibility>;
  switchAccountMode?(type: MarketType): Promise<void>;

  watchOrders(): Subscription<Order>;
  watchFills(): Subscription<Fill>;
  watchPositions(): Subscription<Position>;
  watchBalances(): Subscription<Balance>;
  watchStatus(): Subscription<ConnectionStatus>;
  watchPositionChanges?(): Subscription<PositionChange>;

  close(): Promise<void>;
}
