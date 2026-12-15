import { describe, expect, test } from 'bun:test';
import { putMarketDataCredentials } from '@hoko/schemas';
import { verifyMarketDataCredentials } from './verify';

const alpaca = putMarketDataCredentials.parse({
  provider: 'alpaca',
  credentials: { keyId: 'PKTESTKEYID0000', secretKey: 'test-secret-value' },
});
const massive = putMarketDataCredentials.parse({
  provider: 'massive',
  credentials: { apiKey: 'massive-test-key' },
});

function stub(status: number | Error) {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const fetchImpl = async (url: string, init: RequestInit) => {
    calls.push({ url, headers: init.headers as Record<string, string> });
    if (status instanceof Error) throw status;
    return new Response('{"echo":"massive-test-key"}', { status });
  };
  return { calls, fetchImpl };
}

describe('verifyMarketDataCredentials (#2282)', () => {
  test('Alpaca: key pair in the APCA headers, an IEX bar (free on every plan)', async () => {
    const { calls, fetchImpl } = stub(200);
    expect(await verifyMarketDataCredentials(alpaca, fetchImpl)).toEqual({
      ok: true,
    });
    expect(calls[0]?.url).toContain('data.alpaca.markets/v2/stocks/SPY/bars');
    expect(calls[0]?.url).toContain('feed=iex');
    expect(calls[0]?.headers['APCA-API-KEY-ID']).toBe('PKTESTKEYID0000');
    expect(calls[0]?.headers['APCA-API-SECRET-KEY']).toBe('test-secret-value');
  });

  test('Massive: the key in a header, never in the URL', async () => {
    const { calls, fetchImpl } = stub(200);
    expect((await verifyMarketDataCredentials(massive, fetchImpl)).ok).toBe(
      true,
    );
    expect(calls[0]?.url).not.toContain('massive-test-key');
    expect(calls[0]?.headers.Authorization).toBe('Bearer massive-test-key');
  });

  test.each([401, 403])('%i → credentials_invalid', async (status) => {
    const { fetchImpl } = stub(status);
    expect(await verifyMarketDataCredentials(massive, fetchImpl)).toEqual({
      ok: false,
      error: 'credentials_invalid',
    });
  });

  test.each([
    [429],
    [500],
    [503],
    [new TypeError('fetch failed')],
    [new DOMException('timed out', 'TimeoutError')],
  ])(
    '%p → vendor_unreachable (a good key is never called wrong)',
    async (s) => {
      const { fetchImpl } = stub(s);
      expect(await verifyMarketDataCredentials(alpaca, fetchImpl)).toEqual({
        ok: false,
        error: 'vendor_unreachable',
      });
    },
  );
});
