import type { PriceLimit, PrivateTradingClient } from '@hoko/exchange-adapters';
import type {
  ConditionalTrigger,
  InstrumentRef,
  LegTrigger,
} from '@hoko/schemas';
import type { AccountRow, MarketEnv } from '../lib/clients';
import type { PriceBus } from '../market-data/price-bus';
import type { BOOK_UNAVAILABLE } from './close-pricing';
import type {
  ConditionalRow,
  ExecOutcome,
  ExecuteCloseArgs,
  OrderRow,
} from './executor';
import { optionProfile } from './market-profiles/option';
import { perpProfile } from './market-profiles/perp';

export interface MarketProfile {
  readonly marketType: 'option' | 'perp';

  readonly closeLogTag: '' | 'perp ';
  resolveSides(row: ConditionalRow): CloseSides | Halt;
  pickPosition(
    positions: ClosePosition[],
    row: ConditionalRow,
    sides: CloseSides,
  ): ClosePosition | undefined;
  clearConflicts(ctx: CloseCtx): Promise<void>;
  reservedQty(ctx: CloseCtx): Promise<number>;
  qtyGrid(ctx: PricedCloseCtx): Promise<QtyGrid | Halt>;
  priceAndPlace(ctx: PricedCloseCtx, qty: number): Promise<ExecOutcome>;

  readonly noPositionExhausted: 'finalize' | 'keep_monitoring';
  readonly freezesBaseOnTerminalSource: boolean;
  readonly reanchorAlignsToContractTick: boolean;
  positionLotSide(
    row: Pick<ConditionalRow, 'spec'>,
  ): 'long' | 'short' | undefined;
  limitBaseFollowsTrigger(
    source: (ConditionalTrigger | LegTrigger)['source'] | undefined,
  ): boolean;
  subscribeFeeds(
    feeds: FeedPorts,
    row: ConditionalRow,
    trigger: ConditionalTrigger | LegTrigger,
    marketEnv: MarketEnv,
    onTick: () => void,
  ): Array<() => void>;
  currentPrice(
    feeds: FeedPorts,
    row: ConditionalRow,
    trigger: ConditionalTrigger | LegTrigger,
    marketEnv: MarketEnv,
  ): number | undefined;
  isCloseChildOrder(o: Pick<OrderRow, 'side' | 'reduceOnly'>): boolean;
  breakevenInputs(
    ports: BreakevenPorts,
    row: ConditionalRow,
  ): Promise<{ feePct: number; crossCheckPrice: number | undefined }>;
  readonly breakevenClampsToEntry: boolean;
}

export function marketProfileOf(row: {
  marketType: ConditionalRow['marketType'] | OrderRow['marketType'];
}): MarketProfile {
  return row.marketType === 'perp' ? perpProfile : optionProfile;
}

export type Halt = { halt: ExecOutcome };

export function isHalt<T extends object>(v: T | Halt): v is Halt {
  return 'halt' in v;
}

export type ClosePosition = Awaited<
  ReturnType<PrivateTradingClient['getPositions']>
>[number];

export type CloseSides = {
  positionSide: 'long' | 'short';
  closeSide: 'buy' | 'sell';
};

export type QtyGrid = { step: number; minBase: number };

export interface CloseOps {
  cancelSellConflicts(
    client: PrivateTradingClient,
    ref: InstrumentRef,
    row: ConditionalRow,
    account: AccountRow,
    held?: () => boolean,
  ): Promise<number>;
  cancelSiblingCloseOrders(
    account: AccountRow,
    row: ConditionalRow,
    held?: () => boolean,
  ): Promise<number>;
  scanForeignSellReserved(
    client: PrivateTradingClient,
    ref: InstrumentRef,
    accountId: string,
  ): Promise<number>;
  reservedCloseQty(
    accountId: string,
    symbol: string,
    marketType: 'option' | 'perp',
    side?: 'buy' | 'sell',
  ): Promise<number>;
  closeQtyGrid(
    ref: InstrumentRef,
    marketEnv: MarketEnv,
    fallbackExpiryTs?: number,
  ): Promise<QtyGrid | undefined>;
  perpQtyGrid(
    ref: InstrumentRef,
    marketEnv: MarketEnv,
  ): Promise<(QtyGrid & { inverse: boolean }) | undefined>;
  book(
    ref: InstrumentRef,
    marketEnv: MarketEnv,
  ): Promise<
    | { bids: [string, string][]; asks: [string, string][] }
    | typeof BOOK_UNAVAILABLE
  >;
  bookTop(
    ref: InstrumentRef,
    marketEnv: MarketEnv,
    side: 'bids' | 'asks',
  ): Promise<string | undefined | typeof BOOK_UNAVAILABLE>;
  priceBand(
    ref: InstrumentRef,
    marketEnv: MarketEnv,
  ): Promise<PriceLimit | undefined>;
  perpRefPx(
    ref: InstrumentRef,
    marketEnv: MarketEnv,
  ): Promise<string | undefined>;
  placeSell(
    client: PrivateTradingClient,
    args: ExecuteCloseArgs,
    ref: InstrumentRef,
    qty: number,
    px: string,
    tif: 'gtc' | 'ioc',
    posMarginMode?: 'cross' | 'isolated' | 'cash',
    priceRounding?: 'nearest' | 'down' | 'up',
  ): Promise<ExecOutcome>;
  placePerpCloseOrder(
    client: PrivateTradingClient,
    args: ExecuteCloseArgs,
    ref: InstrumentRef,
    qty: number,
    order: {
      side: 'buy' | 'sell';
      type: 'market' | 'limit';
      px?: string;
      tif: 'gtc' | 'ioc';
      marginMode: 'cross' | 'isolated';
      priceRounding?: 'down' | 'up';
    },
  ): Promise<ExecOutcome>;
}

export type CloseCtx = {
  ops: CloseOps;
  client: PrivateTradingClient;
  ref: InstrumentRef;
  args: ExecuteCloseArgs;
  sides: CloseSides;
  pos: ClosePosition;
  held: () => boolean;
};

export type PricedCloseCtx = CloseCtx & { marketEnv: MarketEnv };

export type FeedPorts = {
  bus: Pick<
    PriceBus,
    'subscribeTicker' | 'subscribeIndex' | 'lastTicker' | 'lastIndex'
  >;
  markOrLast(
    symbol: string,
    ticker: { markPrice?: string; last?: string },
  ): number;
  perpIndexPrice(marketEnv: MarketEnv, ref: InstrumentRef): number | undefined;
};

export type BreakevenPorts = {
  perpBreakevenFee(row: ConditionalRow): Promise<number>;
  optionBreakevenFee(row: ConditionalRow): Promise<number>;
  optionBreakevenMarkPrice(row: ConditionalRow): Promise<number | undefined>;
};
