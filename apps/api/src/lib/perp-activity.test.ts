import { describe, expect, test } from 'bun:test';
import type { Position, PositionTpsl } from '@hoko/schemas';
import { decodeCursor, encodeCursor, pageSize } from './keyset';
import { externalFillReduceOnly, matchPositionTpsl } from './perp-activity';

describe('cursor encoding/decoding', () => {
  test('round trip restores timestamp and id', () => {
    const ts = new Date(1_700_000_000_000);
    const id = '3f2a1c9e-0000-4000-8000-000000000001';
    const back = decodeCursor(encodeCursor(ts, id));
    expect(back?.ts?.getTime()).toBe(ts.getTime());
    expect(back?.id).toBe(id);
  });

  test('empty timestamp (NULLS LAST segment) stays null through a round trip', () => {
    const id = '3f2a1c9e-0000-4000-8000-000000000002';
    const back = decodeCursor(encodeCursor(null, id));
    expect(back?.ts).toBeNull();
    expect(back?.id).toBe(id);
  });

  test.each([
    ['非 base64', '!!!not-base64!!!'],
    ['缺分隔符', Buffer.from('nosep').toString('base64url')],
    ['缺 id', Buffer.from('123:').toString('base64url')],
    ['时间戳非数字', Buffer.from('abc:some-id').toString('base64url')],
    ['空串', ''],
  ])('malformed cursor (%s) is treated as no cursor', (_label, raw) => {
    expect(decodeCursor(raw)).toBeUndefined();
  });

  test('no cursor passed means no cursor', () => {
    expect(decodeCursor(undefined)).toBeUndefined();
  });
});

describe('page size clamping', () => {
  test('missing and invalid values fall back to the default', () => {
    expect(pageSize(undefined)).toBe(50);
    expect(pageSize(Number.NaN)).toBe(50);
    expect(pageSize(0)).toBe(50);
  });

  test('clamps to the lower and upper bounds', () => {
    expect(pageSize(1)).toBe(1);
    expect(pageSize(-10)).toBe(1);
    expect(pageSize(200)).toBe(200);
    expect(pageSize(10_000)).toBe(200);
  });

  test('fractions round down', () => {
    expect(pageSize(10.9)).toBe(10);
  });
});

interface Row {
  ts: number | null;
  id: string;
}

function orderRows(rows: Row[]): Row[] {
  return [...rows].sort((a, b) => {
    if (a.ts === null && b.ts !== null) return 1;
    if (b.ts === null && a.ts !== null) return -1;
    if (a.ts !== null && b.ts !== null && a.ts !== b.ts) return b.ts - a.ts;
    return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
  });
}

function queryPage(
  rows: Row[],
  cursor: Row | undefined,
  limit: number,
): { page: Row[]; next?: Row } {
  const ordered = orderRows(rows).filter((r) => {
    if (!cursor) return true;
    if (cursor.ts === null) return r.ts === null && r.id < cursor.id;
    if (r.ts === null) return true;
    return r.ts < cursor.ts || (r.ts === cursor.ts && r.id < cursor.id);
  });
  const page = ordered.slice(0, limit);
  const last = page.at(-1);
  return {
    page,
    ...(ordered.length > limit && last ? { next: last } : {}),
  };
}

function pageThrough(rows: Row[], limit: number): Row[] {
  const seen: Row[] = [];
  let cursor: Row | undefined;
  for (let guard = 0; guard < 1000; guard++) {
    const { page, next } = queryPage(rows, cursor, limit);
    seen.push(...page);
    if (!next) break;
    cursor = next;
  }
  return seen;
}

function makeRows(n: number, sameTsGroups = 1): Row[] {
  return Array.from({ length: n }, (_, i) => ({
    ts: 1_700_000_000_000 + Math.floor(i / sameTsGroups) * 1000,
    id: `id-${String(i).padStart(4, '0')}`,
  }));
}

describe('keyset pagination invariants', () => {
  test('paging through all pages covers the whole set exactly, no repeats or gaps', () => {
    const rows = makeRows(137);
    const seen = pageThrough(rows, 20);
    expect(seen.map((r) => r.id)).toEqual(orderRows(rows).map((r) => r.id));
  });

  test('multiple rows with the same timestamp are neither repeated nor skipped', () => {
    const rows = makeRows(80, 8);
    const seen = pageThrough(rows, 10);
    expect(new Set(seen.map((r) => r.id)).size).toBe(rows.length);
    expect(seen.map((r) => r.id)).toEqual(orderRows(rows).map((r) => r.id));
  });

  test('rows with NULL timestamps sort last and are still reachable (plan orders may have no creation time)', () => {
    const rows: Row[] = [
      ...makeRows(15),
      { ts: null, id: 'id-null-1' },
      { ts: null, id: 'id-null-2' },
      { ts: null, id: 'id-null-3' },
    ];
    const seen = pageThrough(rows, 4);
    expect(seen.map((r) => r.id)).toEqual(orderRows(rows).map((r) => r.id));
    expect(seen.slice(-3).map((r) => r.id)).toEqual([
      'id-null-3',
      'id-null-2',
      'id-null-1',
    ]);
  });

  test('new rows inserted at the head mid-pagination: already paged parts do not repeat', () => {
    const rows = makeRows(50);
    const limit = 10;

    const firstPage = queryPage(rows, undefined, limit);
    expect(firstPage.next).toBeDefined();

    const withNew = [
      ...rows,
      ...Array.from({ length: 5 }, (_, i) => ({
        ts: 1_800_000_000_000 + i,
        id: `id-new-${i}`,
      })),
    ];

    const secondPage = queryPage(withNew, firstPage.next, limit);
    const firstIds = new Set(firstPage.page.map((r) => r.id));
    for (const r of secondPage.page) {
      expect(firstIds.has(r.id)).toBe(false);
    }
    expect(secondPage.page.some((r) => r.id.startsWith('id-new'))).toBe(false);
  });

  test('empty set and short page both end cleanly (no next page that turns out empty)', () => {
    expect(queryPage([], undefined, 20).next).toBeUndefined();
    const few = makeRows(3);
    const p = queryPage(few, undefined, 20);
    expect(p.page).toHaveLength(3);
    expect(p.next).toBeUndefined();
  });

  test('an exact multiple of the page size leaves no empty next page', () => {
    const rows = makeRows(20);
    const p = queryPage(rows, undefined, 20);
    expect(p.page).toHaveLength(20);
    expect(p.next).toBeUndefined();
  });
});

describe('cursor precision contract (milliseconds)', () => {
  test('the cursor carries whole milliseconds only: JS Date has no sub-millisecond, so the DB column must match', () => {
    const ts = new Date(1_700_000_000_123);
    expect(ts.getTime() % 1).toBe(0);
    const back = decodeCursor(encodeCursor(ts, 'id-1'));
    expect(back?.ts?.getTime()).toBe(1_700_000_000_123);
  });

  test('tie-break breaks when column values carry microseconds (which is why the column must be millisecond precision)', () => {
    const a = { ts: 1_700_000_000_123.5, id: 'id-b' };
    const b = { ts: 1_700_000_000_123.3, id: 'id-a' };
    const cursorTs = Math.trunc(a.ts);
    const matched = b.ts < cursorTs || (b.ts === cursorTs && b.id < a.id);
    expect(matched).toBe(false);
    const bMs = { ts: Math.trunc(b.ts), id: b.id };
    expect(bMs.ts === cursorTs && bMs.id < a.id).toBe(true);
  });
});

describe('plan order snapshot: unreadable ≠ none at all', () => {
  test('returns undefined when reading the claim ledger fails, with an undefined guard before writing the snapshot', async () => {
    const src = await Bun.file(
      new URL('./perp-activity.ts', import.meta.url),
    ).text();
    const fn = src.slice(
      src.indexOf('async function buildPlanRows'),
      src.indexOf('// ---------- 游标分页 ----------'),
    );
    expect(fn).toContain('resolvePlanLedger');
    expect(fn).toMatch(/catch[\s\S]{0,200}return undefined;/);
    expect(src).toContain('if (planRows && !planDeferred) {');
    expect(src).not.toContain('if (planRows) {');
    const rec = src.slice(
      src.indexOf('async function reconcileOrders'),
      src.indexOf('async function syncFills'),
    );
    expect(rec).toContain("patchedSince('orders', account.id, readAt)");
    expect(rec).toMatch(/if \(match\) \{\s*if \(staleForFields\) continue;/);
  });
});

describe('full sync: no syncable account ≠ no account bound at all', () => {
  test('the okx fallback lock sits inside accounts.length === 0', async () => {
    const src = await Bun.file(
      new URL('./perp-activity.ts', import.meta.url),
    ).text();
    const fn = src.slice(
      src.indexOf('export async function syncAllPerpActivity'),
      src.indexOf('// ---------- 定时兜底 ----------'),
    );
    expect(fn).toMatch(
      /if \(accounts\.length === 0\) \{[\s\S]{0,120}syncPerpActivity\(userId, 'okx'/,
    );
    expect(fn).toContain("error: 'exchange_not_supported'");
    const stale = src.slice(
      src.indexOf('function syncIfStale'),
      src.indexOf('export async function syncAllPerpActivity'),
    );
    expect(stale).toContain('if (accounts.length === 0) {');
  });
});

describe('matchPositionTpsl (protection leg pairing: [] and null are different things)', () => {
  const pos = (
    symbol: string,
    side: 'long' | 'short',
    marginMode: 'cross' | 'isolated' = 'cross',
  ): Position =>
    ({
      ref: { exchange: 'okx', marketType: 'perp', symbol },
      side,
      quantity: '1',
      entryPrice: '100',
      markPrice: '100',
      unrealizedPnl: '0',
      marginMode,
      ts: 0,
    }) as Position;

  const group = (
    symbol: string,
    positionSide: 'long' | 'short' | undefined,
  ): PositionTpsl => ({
    symbol,
    ...(positionSide ? { positionSide } : {}),
    legs: [
      {
        leg: 'stopLoss',
        orderId: 'a1',
        triggerPrice: '90',
        source: 'mark',
        execution: 'market',
      },
    ],
  });

  test('read succeeded but no leg matched this position → [] ("genuinely unprotected", the whole point of this change)', () => {
    const out = matchPositionTpsl([pos('BTC-USDT-PERP', 'long')], []);
    expect(out.get('BTC-USDT-PERP|long')).toEqual([]);
  });

  test('hedge mode: pairs exactly by positionSide, never attaching to the opposite-side position', () => {
    const out = matchPositionTpsl(
      [pos('BTC-USDT-PERP', 'long'), pos('BTC-USDT-PERP', 'short')],
      [group('BTC-USDT-PERP', 'short')],
    );
    expect(out.get('BTC-USDT-PERP|short')).toHaveLength(1);
    expect(out.get('BTC-USDT-PERP|long')).toEqual([]);
  });

  test('net mode (exchange returns no posSide): claims only when the contract has a single position', () => {
    const out = matchPositionTpsl(
      [pos('BTC-USDT-PERP', 'long')],
      [group('BTC-USDT-PERP', undefined)],
    );
    expect(out.get('BTC-USDT-PERP|long')).toHaveLength(1);
  });

  test('no direction + multiple positions on the contract → all null (unknown), never guessing one', () => {
    const out = matchPositionTpsl(
      [pos('BTC-USDT-PERP', 'long'), pos('BTC-USDT-PERP', 'short')],
      [group('BTC-USDT-PERP', undefined)],
    );
    expect(out.get('BTC-USDT-PERP|long')).toBeNull();
    expect(out.get('BTC-USDT-PERP|short')).toBeNull();
  });

  test('multiple rows with the same symbol and direction (cross + isolated coexisting) → null, the leg is not drawn on either', () => {
    const out = matchPositionTpsl(
      [
        pos('BTC-USDT-PERP', 'long', 'cross'),
        pos('BTC-USDT-PERP', 'long', 'isolated'),
      ],
      [group('BTC-USDT-PERP', 'long')],
    );
    expect(out.get('BTC-USDT-PERP|long')).toBeNull();
  });

  test('leg exists but the position is closed → no position row is fabricated', () => {
    const out = matchPositionTpsl([], [group('ETH-USDT-PERP', 'long')]);
    expect(out.size).toBe(0);
  });
});

describe('force sync does not piggyback on the in-flight round (#369)', () => {
  test.each([
    ['syncPerpActivity', 'async function doSync'],
    ['syncPerpPositions', 'function startPositionsFastLane'],
  ])(
    'force is checked first in the in-flight branch of %s',
    async (name, until) => {
      const src = await Bun.file(
        new URL('./perp-activity.ts', import.meta.url),
      ).text();
      const fn = src.slice(
        src.indexOf(`export async function ${name}`),
        src.indexOf(until),
      );
      expect(fn.length).toBeGreaterThan(200);
      expect(fn).toMatch(
        /if \(running\) \{[\s\S]{0,400}if \(!opts\?\.force\) return running;/,
      );
      expect(fn).toMatch(/return queueAfter\(/);
      expect(fn).not.toMatch(/if \(running\) return running;/);
    },
  );

  test('the in-flight registration clears only its own entry (a shot started after waiting on the in-flight one would collide with the new round)', async () => {
    const src = await Bun.file(
      new URL('./perp-activity.ts', import.meta.url),
    ).text();
    const fn = src.slice(
      src.indexOf('export async function syncPerpActivity'),
      src.indexOf('async function doSync'),
    );
    expect(fn).toContain(
      'if (inflight.get(account.id) === task) inflight.delete(account.id);',
    );
    expect(fn).not.toMatch(
      /\.finally\(\(\) => \{\s*inflight\.delete\(account\.id\);\s*\}\)/,
    );
  });
});

describe('externalFillReduceOnly: hedge mode takes the exchange’s open/close', () => {
  test('hedge mode: close → reduce-only, open → not', () => {
    expect(externalFillReduceOnly('hedge', 'close')).toBe(true);
    expect(externalFillReduceOnly('hedge', 'open')).toBe(false);
  });

  test('hedge mode without an effect stays unknown (never guess false)', () => {
    expect(externalFillReduceOnly('hedge', undefined)).toBeNull();
  });

  test('one-way mode leaves it to the ledger’s netting rule', () => {
    expect(externalFillReduceOnly('one_way', 'close')).toBeNull();
    expect(externalFillReduceOnly('one_way', 'open')).toBeNull();
  });

  test('position mode never read → unknown; "hedge" must come from the exchange', () => {
    expect(externalFillReduceOnly(null, 'close')).toBeNull();
    expect(externalFillReduceOnly(undefined, 'close')).toBeNull();
  });
});
