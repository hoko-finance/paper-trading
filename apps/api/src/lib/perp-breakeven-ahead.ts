import type { PrivateTradingClient } from '@hoko/exchange-adapters';
import type { ExchangeId } from '@hoko/schemas';
import {
  breakevenFloorOnGrid,
  breakevenTriggerPrice,
  groupHeldFloor,
  ladderTarget,
  perpBreakevenFeePct,
  perpBreakevenHold,
  perpBreakevenLine,
  stopLineCrossed,
  withHeldFloor,
} from '@hoko/schemas';
import { breakevenLotsOpenRate } from '@hoko/tpsl-domain';
import { db } from './db';
import { withTimeout } from './option-order';
import type { PositionScope } from './perp-backstop';

const TAKER_FEE_TIMEOUT_MS = 5_000;

export async function perpBreakevenAhead(args: {
  client: Pick<PrivateTradingClient, 'getTakerFeeRate'>;
  exchange: ExchangeId;
  scope: PositionScope;
  avgPrice: number;
  tickSize: number;
  heldRows: readonly { spec: unknown; state: unknown }[];
  price: number | undefined;
  ladderRungs?: readonly { price: number; filled: boolean }[] | undefined;
}): Promise<{
  line: number;
  held: number;
  hold: boolean;
  effective: number;
  refuse: 'line' | 'floor' | undefined;
}> {
  const favorableUp = args.scope.side === 'long';
  const quoteCcy = args.scope.symbol.split('-')[1] ?? '';
  const [openRate, closeRate] = await Promise.all([
    breakevenLotsOpenRate(
      db,
      {
        by: 'position',
        marketType: 'perp',
        exchangeAccountId: args.scope.accountId,
        symbol: args.scope.symbol,
        side: args.scope.side,
        marginMode: args.scope.marginMode,
      },
      quoteCcy,
    ).catch(() => undefined),
    takerRate(args.client, args.exchange, args.scope.symbol),
  ]);
  const held = groupHeldFloor(args.heldRows, favorableUp);
  const feePct = perpBreakevenFeePct({ openRate, closeRate });
  const rung = args.ladderRungs
    ? ladderTarget({
        rungs: args.ladderRungs,
        anchor: args.avgPrice,
        favorableUp,
        tick: args.tickSize,
        breakeven: breakevenTriggerPrice(args.avgPrice, 0, feePct, favorableUp),
      })
    : undefined;
  const line = Number(
    rung && rung.rung >= 2
      ? breakevenFloorOnGrid(
          withHeldFloor(held, rung.line, favorableUp),
          favorableUp,
          args.tickSize,
        )
      : perpBreakevenLine({
          anchor: args.avgPrice,
          current: held,
          feePct,
          favorableUp,
          tick: args.tickSize,
        }),
  );
  const hold = perpBreakevenHold({
    current: held,
    next: line,
    price: args.price,
    favorableUp,
  });
  const effective = hold ? held : line;
  const crossed =
    args.price !== undefined &&
    stopLineCrossed({ line: effective, price: args.price, favorableUp });
  return {
    line,
    held,
    hold,
    effective,
    refuse: !crossed ? undefined : hold ? 'floor' : 'line',
  };
}

async function takerRate(
  client: Pick<PrivateTradingClient, 'getTakerFeeRate'>,
  exchange: ExchangeId,
  symbol: string,
): Promise<number | undefined> {
  if (!client.getTakerFeeRate) return undefined;
  try {
    return await withTimeout(
      client.getTakerFeeRate({ exchange, marketType: 'perp', symbol }),
      TAKER_FEE_TIMEOUT_MS,
    );
  } catch {
    return undefined;
  }
}
