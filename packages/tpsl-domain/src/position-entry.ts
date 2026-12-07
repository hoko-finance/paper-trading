import type { Db } from '@hoko/db';
import { schema } from '@hoko/db';
import type { MarketType, Position } from '@hoko/schemas';
import { and, eq } from 'drizzle-orm';

const { optionPositions, perpPositions } = schema;

export interface PositionCloseBasis {
  entryPrice: number;
  leverage?: number;
}

export async function positionCloseBasis(
  db: Db,
  params: {
    exchangeAccountId: string;
    marketType: MarketType;
    symbol: string;
    side?: 'long' | 'short' | undefined;
    notAfter?: number | undefined;
  },
): Promise<PositionCloseBasis | undefined> {
  try {
    if (params.marketType === 'option') {
      const row = await db.query.optionPositions.findFirst({
        columns: { data: true, syncedAt: true },
        where: and(
          eq(optionPositions.exchangeAccountId, params.exchangeAccountId),
          eq(optionPositions.symbol, params.symbol),
          ...(params.side ? [eq(optionPositions.side, params.side)] : []),
        ),
      });
      if (staleForClose(row?.syncedAt, params.notAfter)) return undefined;
      return basisOf(row?.data);
    }
    if (params.marketType !== 'perp') return undefined;
    const rows = await db.query.perpPositions.findMany({
      columns: { data: true, syncedAt: true },
      where: and(
        eq(perpPositions.exchangeAccountId, params.exchangeAccountId),
        eq(perpPositions.symbol, params.symbol),
        ...(params.side ? [eq(perpPositions.side, params.side)] : []),
      ),
    });
    if (rows.length !== 1) return undefined;
    if (staleForClose(rows[0]?.syncedAt, params.notAfter)) return undefined;
    return basisOf(rows[0]?.data);
  } catch {
    return undefined;
  }
}

function staleForClose(
  syncedAt: Date | null | undefined,
  notAfter: number | undefined,
): boolean {
  if (notAfter === undefined || !syncedAt) return false;
  return syncedAt.getTime() > notAfter;
}

function basisOf(data: Position | undefined): PositionCloseBasis | undefined {
  const raw = data?.entryPrice;
  if (raw === undefined || raw === null || raw === '') return undefined;
  const n = Number(raw);
  if (!(Number.isFinite(n) && n > 0)) return undefined;
  const lev = data?.leverage;
  return typeof lev === 'number' && Number.isFinite(lev) && lev > 0
    ? { entryPrice: n, leverage: lev }
    : { entryPrice: n };
}
