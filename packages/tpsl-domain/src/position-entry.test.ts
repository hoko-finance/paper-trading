import { describe, expect, test } from 'bun:test';
import type { Db } from '@hoko/db';
import { positionCloseBasis } from './position-entry';

type Row = { data: unknown; syncedAt: Date };

function fakeDb(rows: Row[]): Db {
  return {
    query: {
      perpPositions: { findMany: async () => rows },
      optionPositions: { findFirst: async () => rows[0] },
    },
  } as unknown as Db;
}

const T = Date.UTC(2026, 8, 17, 12, 0, 0);
const base = {
  exchangeAccountId: 'acct-1',
  symbol: 'BTC-USDT-PERP',
  side: 'long' as const,
};
const perp = { ...base, marketType: 'perp' as const };

describe('positionCloseBasis snapshot freshness check', () => {
  test('snapshot older than this close: takes its average price', async () => {
    const db = fakeDb([
      { data: { entryPrice: '60000' }, syncedAt: new Date(T - 30_000) },
    ]);
    await expect(
      positionCloseBasis(db, { ...perp, notAfter: T }),
    ).resolves.toEqual({ entryPrice: 60000 });
  });

  test('snapshot newer than this close: omitted — it may already include this close', async () => {
    const db = fakeDb([
      { data: { entryPrice: '64000' }, syncedAt: new Date(T + 5_000) },
    ]);
    await expect(
      positionCloseBasis(db, { ...perp, notAfter: T }),
    ).resolves.toBeUndefined();
  });

  test('no fill time given: no freshness check (old call sites still work)', async () => {
    const db = fakeDb([
      { data: { entryPrice: '64000' }, syncedAt: new Date(T + 5_000) },
    ]);
    await expect(positionCloseBasis(db, perp)).resolves.toEqual({
      entryPrice: 64000,
    });
  });

  test('options use the same check', async () => {
    const db = fakeDb([
      { data: { entryPrice: '100' }, syncedAt: new Date(T + 1) },
    ]);
    await expect(
      positionCloseBasis(db, {
        exchangeAccountId: 'acct-1',
        marketType: 'option',
        symbol: 'BTC_USDC-26DEC25-100000-C',
        side: 'long',
        notAfter: T,
      }),
    ).resolves.toBeUndefined();
  });

  test('two coexisting perp rows: no guessing', async () => {
    const db = fakeDb([
      { data: { entryPrice: '60000' }, syncedAt: new Date(T - 1) },
      { data: { entryPrice: '61000' }, syncedAt: new Date(T - 1) },
    ]);
    await expect(
      positionCloseBasis(db, { ...perp, notAfter: T }),
    ).resolves.toBeUndefined();
  });

  test('snapshot with leverage: returned too; non-positive treated as absent', async () => {
    await expect(
      positionCloseBasis(
        fakeDb([
          {
            data: { entryPrice: '60000', leverage: 10 },
            syncedAt: new Date(T - 1),
          },
        ]),
        { ...perp, notAfter: T },
      ),
    ).resolves.toEqual({ entryPrice: 60000, leverage: 10 });
    await expect(
      positionCloseBasis(
        fakeDb([
          {
            data: { entryPrice: '60000', leverage: 0 },
            syncedAt: new Date(T - 1),
          },
        ]),
        { ...perp, notAfter: T },
      ),
    ).resolves.toEqual({ entryPrice: 60000 });
  });
});
