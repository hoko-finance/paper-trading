import { describe, expect, test } from 'bun:test';

async function read(rel: string): Promise<string> {
  return Bun.file(new URL(`../${rel}`, import.meta.url)).text();
}

const MARKET_ENV = 'packages/exchange-adapters/src/core/market-env.ts';
const BITGET_REST = 'packages/exchange-adapters/src/adapters/bitget/rest.ts';
const BITGET_WS = 'packages/exchange-adapters/src/adapters/bitget/ws-public.ts';
const PUBLISHER = 'apps/engine/src/market-data/publisher.ts';
const PERPS_PAGE = 'apps/web/src/pages/perps.tsx';
const MARKET_LIVE = 'apps/web/src/lib/market-live.ts';

describe('demo public market data must use the demo environment', () => {
  test('DEMO_PUBLIC includes bitget: WS switches to the wspap host, REST sends the paptrading header', async () => {
    const src = await read(MARKET_ENV);
    const entry = src.slice(src.indexOf('bitget: {'), src.indexOf('};'));
    expect(entry).toContain('wss://wspap.bitget.com/v3/ws/public');
    expect(entry).toContain("paptrading: '1'");
  });
});

describe('disconnect handling for the books incremental order book', () => {
  test('a gap always resubscribes for a fresh snapshot instead of dropping frames and continuing', async () => {
    const src = await read(BITGET_REST);
    const body = src.slice(src.indexOf('watchOrderBook('));
    const gap = body.indexOf("=== 'gap'");
    expect(gap).toBeGreaterThan(-1);
    const branch = body.slice(gap, gap + 600);
    expect(branch).toContain('cleanup?.()');
    expect(branch).toContain('createBitgetBookState()');
    expect(branch).toContain('connect');
  });

  test('subscription args use lowercase instType (not the same literal set as the uppercase category in REST)', async () => {
    const src = await read(BITGET_REST);
    expect(src).toContain('perpSymbolToBitgetInstType(ref.symbol)');
    const wsArg = src.slice(
      src.indexOf('private wsArg('),
      src.indexOf('watchTickers('),
    );
    expect(wsArg).not.toContain('perpSymbolToBitgetCategory');
  });
});

describe('engine fanout list', () => {
  test('demand keys allow bitget', async () => {
    const src = await read(PUBLISHER);
    const line = src
      .split('\n')
      .find((l) => l.includes('const DEMAND_EXCHANGES'));
    expect(line).toContain('bitget');
  });

  test('circuit-breaker marker covers bitget', async () => {
    const src = await read(PUBLISHER);
    const line = src
      .split('\n')
      .find((l) => l.includes('const STATUS_EXCHANGES'));
    expect(line).toContain('bitget');
  });

  test('watchStatus of bitget brings up the connection itself (otherwise the circuit-breaker marker is decoration)', async () => {
    const src = await read(BITGET_REST);
    const body = src.slice(src.indexOf('watchStatus('));
    const ensure = body.indexOf('ensureConnected()');
    const onStatus = body.indexOf('onStatus(');
    expect(ensure).toBeGreaterThan(-1);
    expect(ensure).toBeLessThan(onStatus);
  });

  test('order book depth per exchange: bitget books can give 10 levels, do not fall back to the common 5 levels', async () => {
    const src = await read(PUBLISHER);
    expect(src).toContain('bitget: 10');
    expect(src).toContain('bookDepthFor(ref.exchange)');
  });
});

describe('frontend subscription list is aligned with engine', () => {
  test('exchanges on public WS have a single list, and the perp page imports from it', async () => {
    const src = await read(MARKET_LIVE);
    const block = /export const WS_TICKER_EXCHANGES[\s\S]*?\]\)/.exec(src)?.[0];
    expect(block).toContain('okx');
    expect(block).toContain('bitget');
    const page = await read(PERPS_PAGE);
    expect(page).not.toContain('const WS_TICKER_EXCHANGES');
    expect(page).toContain('WS_TICKER_EXCHANGES');
  });
});

describe('connection-layer rate-limit conventions', () => {
  test('per-connection topic cap stays within the officially recommended 50 channels', async () => {
    const src = await read(BITGET_WS);
    const cap = Number(
      /const MAX_TOPICS_PER_CONN = (\d+)/.exec(src)?.[1] ?? Number.NaN,
    );
    expect(cap).toBeGreaterThan(0);
    expect(cap).toBeLessThan(50);
  });

  test('subscription message send rate leaves headroom for heartbeats (strictly < 10 per second per connection)', async () => {
    const src = await read(BITGET_WS);
    const perFlush = Number(
      /const MSGS_PER_FLUSH = (\d+)/.exec(src)?.[1] ?? Number.NaN,
    );
    const intervalMs = Number(
      /const FLUSH_INTERVAL_MS = (\d+)/.exec(src)?.[1] ?? Number.NaN,
    );
    expect((perFlush * 1000) / intervalMs).toBeLessThan(10);
  });
});
