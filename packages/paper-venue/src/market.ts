import {
  InvalidOrderError,
  type PublicMarketClient,
} from '@hoko/exchange-adapters';
import type { PaperCoinCurrency } from '@hoko/paper-exchange';
import {
  triggerPrice as tickerTriggerPrice,
  toPaperInstrument,
  toPaperOptionInstrument,
} from '@hoko/paper-exchange';
import type { InstrumentMeta, InstrumentRef, OrderBook } from '@hoko/schemas';
import type { PaperMarketType, PaperSource } from './store';

export const PAPER_BOOK_DEPTH = 400;

const BOOK_DEPTH: Record<PaperSource, number> = {
  okx: PAPER_BOOK_DEPTH,
  bitget: PAPER_BOOK_DEPTH,
  deribit: 1000,
};

export const PAPER_INSTRUMENT_TTL_MS = 5 * 60_000;

export interface PaperMarket {
  instrument(source: PaperSource, symbol: string): Promise<InstrumentMeta>;
  optionInstrument(
    source: PaperSource,
    symbol: string,
  ): Promise<InstrumentMeta>;
  orderBook(
    source: PaperSource,
    symbol: string,
    marketType?: PaperMarketType,
  ): Promise<OrderBook>;
  markPrice(
    source: PaperSource,
    symbol: string,
    marketType?: PaperMarketType,
  ): Promise<number | undefined>;
  lastPrice(
    source: PaperSource,
    symbol: string,
    marketType?: PaperMarketType,
  ): Promise<number | undefined>;
  indexPrice(
    source: PaperSource,
    coin: PaperCoinCurrency,
  ): Promise<number | undefined>;
  deliveryPrice(
    source: PaperSource,
    symbol: string,
    expiryTs: number,
  ): Promise<number | undefined>;
}

export function perpRef(source: PaperSource, symbol: string): InstrumentRef {
  return { exchange: source, marketType: 'perp', symbol };
}

export function paperRef(
  source: PaperSource,
  symbol: string,
  marketType: PaperMarketType = 'perp',
): InstrumentRef {
  return { exchange: source, marketType, symbol };
}

export async function paperOptionInstruments(
  client: PublicMarketClient,
): Promise<InstrumentMeta[]> {
  const list = await client.getInstruments('option');
  return list.filter((m) => toPaperOptionInstrument(m) !== null);
}

export async function paperPerpInstruments(
  client: PublicMarketClient,
): Promise<InstrumentMeta[]> {
  const list = await client.getInstruments('perp');
  const out: InstrumentMeta[] = [];
  for (const meta of list) {
    const paper = toPaperInstrument(meta);
    if (paper) out.push(paper);
  }
  return out;
}

export function createPaperMarket(
  clients: Record<PaperSource, PublicMarketClient>,
  opts: { now?: () => number; ttlMs?: number } = {},
): PaperMarket {
  const now = opts.now ?? Date.now;
  const ttl = opts.ttlMs ?? PAPER_INSTRUMENT_TTL_MS;
  type Key = `${PaperMarketType}:${PaperSource}`;
  const cache = new Map<
    Key,
    { at: number; bySymbol: Map<string, InstrumentMeta> }
  >();
  const inflight = new Map<Key, Promise<Map<string, InstrumentMeta>>>();
  const loaders: Record<
    PaperMarketType,
    (c: PublicMarketClient) => Promise<InstrumentMeta[]>
  > = { perp: paperPerpInstruments, option: paperOptionInstruments };

  const load = (marketType: PaperMarketType, source: PaperSource) => {
    const key: Key = `${marketType}:${source}`;
    const running = inflight.get(key);
    if (running) return running;
    const task = loaders[marketType](clients[source])
      .then((list) => {
        const bySymbol = new Map(list.map((m) => [m.ref.symbol, m]));
        cache.set(key, { at: now(), bySymbol });
        return bySymbol;
      })
      .finally(() => inflight.delete(key));
    inflight.set(key, task);
    return task;
  };

  const lookup = async (
    marketType: PaperMarketType,
    source: PaperSource,
    symbol: string,
  ) => {
    const hit = cache.get(`${marketType}:${source}`);
    let bySymbol = hit && now() - hit.at < ttl ? hit.bySymbol : undefined;
    if (!bySymbol?.has(symbol)) bySymbol = await load(marketType, source);
    const meta = bySymbol.get(symbol);
    if (!meta) {
      throw new InvalidOrderError(
        source,
        'INSTRUMENT_NOT_FOUND',
        `paper: ${source} ${symbol} is not a paper-tradable ${marketType}`,
      );
    }
    return meta;
  };

  const ticker = (
    source: PaperSource,
    symbol: string,
    marketType: PaperMarketType,
  ) => clients[source].getTicker(paperRef(source, symbol, marketType));

  return {
    instrument: (source, symbol) => lookup('perp', source, symbol),
    optionInstrument: (source, symbol) => lookup('option', source, symbol),
    orderBook: (source, symbol, marketType = 'perp') =>
      clients[source].getOrderBook(
        paperRef(source, symbol, marketType),
        BOOK_DEPTH[source],
      ),
    async markPrice(source, symbol, marketType = 'perp') {
      return tickerTriggerPrice(
        await ticker(source, symbol, marketType),
        'mark',
      );
    },
    async lastPrice(source, symbol, marketType = 'perp') {
      return tickerTriggerPrice(
        await ticker(source, symbol, marketType),
        'last',
      );
    },
    async indexPrice(source, coin) {
      const n = Number(await clients[source].getIndexPrice(coin));
      return n > 0 ? n : undefined;
    },
    async deliveryPrice(source, symbol, expiryTs) {
      const read = clients[source].getOptionDeliveryPrice;
      if (!read) return undefined;
      const n = Number(
        await read.call(
          clients[source],
          paperRef(source, symbol, 'option'),
          expiryTs,
        ),
      );
      return n > 0 ? n : undefined;
    },
  };
}
