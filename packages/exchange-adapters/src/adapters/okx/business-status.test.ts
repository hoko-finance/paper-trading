import { describe, expect, test } from 'bun:test';
import type { ConnectionStatus } from '../../core/subscription';
import { OkxPublicMarketClient } from './rest';

function fakeExchange() {
  const server = Bun.serve({
    port: 0,
    fetch: (req, srv) => {
      if (new URL(req.url).pathname === '/ws/v5/business') {
        return new Response('nope', { status: 400 });
      }
      return srv.upgrade(req)
        ? undefined
        : new Response('nope', { status: 400 });
    },
    websocket: { message() {} },
  });
  return {
    url: `ws://127.0.0.1:${server.port}/ws/v5/public`,
    stop: () => server.stop(true),
  };
}

async function until(cond: () => boolean, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error('until: timed out');
    await Bun.sleep(10);
  }
}

function collect(sub: AsyncIterable<ConnectionStatus>): ConnectionStatus[] {
  const seen: ConnectionStatus[] = [];
  void (async () => {
    for await (const s of sub) seen.push(s);
  })();
  return seen;
}

describe('OKX business connection status (#632)', () => {
  test('business down makes watchCandleStatus report disconnected; public watchStatus unaffected', async () => {
    const ex = fakeExchange();
    const client = new OkxPublicMarketClient({ endpoints: { ws: ex.url } });
    try {
      const publicSeen = collect(client.watchStatus());
      const candleSeen = collect(client.watchCandleStatus());
      const idx = client.watchIndexPrices(['BTC']);
      const candles = client.watchCandles(
        { exchange: 'okx', marketType: 'perp', symbol: 'BTC-USDT-PERP' },
        '1m',
      );

      await until(() => publicSeen.at(-1)?.state === 'connected', 2_000);
      await until(
        () => candleSeen.some((s) => s.state === 'disconnected'),
        8_000,
      );

      expect(publicSeen.at(-1)?.state).toBe('connected');
      expect(publicSeen.some((s) => s.state === 'disconnected')).toBe(false);

      idx.unsubscribe();
      candles.unsubscribe();
    } finally {
      await client.close();
      ex.stop();
    }
  }, 10_000);
});
