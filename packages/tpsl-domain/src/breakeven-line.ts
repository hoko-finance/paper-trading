import type { Db, Tx } from '@hoko/db';
import { schema } from '@hoko/db';
import { lotsOpenFeeRate } from '@hoko/schemas';
import { and, eq, gt } from 'drizzle-orm';

const { positionLots } = schema;

export type BreakevenLotQuery =
  | { by: 'lot'; lotId: string }
  | { by: 'order'; orderId: string }
  | {
      by: 'position';
      marketType: 'option' | 'perp';
      exchangeAccountId: string;
      symbol: string;
      side: 'long' | 'short';
      marginMode?: 'cross' | 'isolated' | undefined;
    };

export async function breakevenLotsOpenRate(
  handle: Db | Tx,
  basis: BreakevenLotQuery,
  ccys: string | readonly string[],
): Promise<number | undefined> {
  const lots =
    basis.by === 'lot'
      ? await handle.query.positionLots.findMany({
          where: eq(positionLots.id, basis.lotId),
        })
      : basis.by === 'order'
        ? await handle.query.positionLots.findMany({
            where: eq(positionLots.orderId, basis.orderId),
          })
        : await handle.query.positionLots.findMany({
            where: and(
              eq(positionLots.exchangeAccountId, basis.exchangeAccountId),
              eq(positionLots.marketType, basis.marketType),
              eq(positionLots.symbol, basis.symbol),
              eq(positionLots.side, basis.side),
              ...(basis.marginMode
                ? [eq(positionLots.marginMode, basis.marginMode)]
                : []),
              gt(positionLots.remainingQty, '0'),
            ),
          });
  return lotsOpenFeeRate(lots, ccys);
}
