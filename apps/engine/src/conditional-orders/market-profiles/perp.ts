import type { InstrumentRef } from '@hoko/schemas';
import { decStr } from '../../lib/util';
import { perpLimitCloseBandPx, perpLimitClosePrice } from '../close-pricing';
import type { ConditionalRow, ExecOutcome } from '../executor';
import type {
  BreakevenPorts,
  CloseCtx,
  ClosePosition,
  CloseSides,
  FeedPorts,
  Halt,
  MarketProfile,
  PricedCloseCtx,
  QtyGrid,
} from '../market-profile';

type Trigger = Parameters<MarketProfile['currentPrice']>[2];
type Env = Parameters<MarketProfile['currentPrice']>[3];

function perpResolveSides(row: ConditionalRow): CloseSides | Halt {
  const spec = row.spec;
  const positionSide =
    spec.kind === 'tp' || spec.kind === 'sl' ? spec.positionSide : undefined;
  if (!positionSide) {
    console.error(
      `[ALERT][executor] perp leg missing positionSide id=${row.id} kind=${row.kind} symbol=${row.symbol}`,
    );
    return {
      halt: { ok: false, retriable: false, error: 'position_side_missing' },
    };
  }
  const closeSide =
    positionSide === 'long' ? ('sell' as const) : ('buy' as const);
  return { positionSide, closeSide };
}

function perpPickPosition(
  positions: ClosePosition[],
  row: ConditionalRow,
  sides: CloseSides,
): ClosePosition | undefined {
  const spec = row.spec;
  const specMarginMode =
    spec.kind === 'tp' || spec.kind === 'sl' ? spec.marginMode : undefined;
  return positions.find(
    (p) =>
      p.ref.symbol === row.symbol &&
      p.side === sides.positionSide &&
      (specMarginMode === undefined || p.marginMode === specMarginMode) &&
      Number(p.quantity) > 0,
  );
}

async function perpClearConflicts(ctx: CloseCtx): Promise<void> {
  const { ops, args } = ctx;
  const { row, account } = args;
  if (args.ratioPct >= 100 && row.groupId) {
    await ops.cancelSiblingCloseOrders(account, row, ctx.held);
  }
}

async function perpReservedQty(ctx: CloseCtx): Promise<number> {
  const { ops, args, sides } = ctx;
  return ops.reservedCloseQty(
    args.account.id,
    args.row.symbol,
    'perp',
    sides.closeSide,
  );
}

async function perpGridOf(ctx: PricedCloseCtx): Promise<QtyGrid | Halt> {
  const { ops, ref, marketEnv } = ctx;
  const grid = await ops.perpQtyGrid(ref, marketEnv);
  if (!grid) {
    return { halt: { ok: true, placed: false, reason: 'meta_unavailable' } };
  }
  if (grid.inverse) {
    return {
      halt: {
        ok: false,
        retriable: false,
        error: 'inverse_contract_not_supported',
      },
    };
  }
  return grid;
}

async function perpPriceAndPlace(
  ctx: PricedCloseCtx,
  qty: number,
): Promise<ExecOutcome> {
  const { ops, client, ref, args, pos, marketEnv } = ctx;
  const { row } = args;
  const { closeSide } = ctx.sides;
  const marginMode =
    pos.marginMode === 'isolated' ? ('isolated' as const) : ('cross' as const);
  if (args.execution.type === 'limit') {
    let base = args.premiumBasePx;
    if (!base) {
      base = await ops.perpRefPx(ref, marketEnv);
      if (!base) {
        return { ok: false, retriable: true, error: 'no_reference_price' };
      }
    }
    const price = perpLimitClosePrice({
      base: Number(base),
      execution: args.execution,
      closeSide,
      row,
    });
    if (!(price > 0)) {
      return { ok: false, retriable: false, error: 'invalid_limit_price' };
    }
    const raw = decStr(price);
    const band = await ops.priceBand(ref, marketEnv);
    const { px, bandClamped, priceRounding } = perpLimitCloseBandPx({
      price: raw,
      closeSide,
      band,
    });
    if (bandClamped) {
      console.log(
        `[audit] perp limit close clamped to price band id=${row.id} kind=${row.kind} symbol=${row.symbol} side=${closeSide} base=${base} raw=${raw} px=${px} maxBuy=${band?.maxBuy ?? '-'} minSell=${band?.minSell ?? '-'}`,
      );
    }
    return ops.placePerpCloseOrder(client, args, ref, qty, {
      side: closeSide,
      type: 'limit',
      px,
      tif: 'gtc',
      marginMode,
      priceRounding,
    });
  }
  return ops.placePerpCloseOrder(client, args, ref, qty, {
    side: closeSide,
    type: 'market',
    tif: 'ioc',
    marginMode,
  });
}

function perpRef(row: ConditionalRow): InstrumentRef {
  return { exchange: row.exchange, marketType: 'perp', symbol: row.symbol };
}

function perpSubscribeFeeds(
  feeds: FeedPorts,
  row: ConditionalRow,
  _trigger: Trigger,
  marketEnv: Env,
  onTick: () => void,
): Array<() => void> {
  return [feeds.bus.subscribeTicker(marketEnv, perpRef(row), onTick)];
}

function perpCurrentPrice(
  feeds: FeedPorts,
  row: ConditionalRow,
  trigger: Trigger,
  marketEnv: Env,
): number | undefined {
  const ref = perpRef(row);
  if (trigger.source === 'index') return feeds.perpIndexPrice(marketEnv, ref);
  const ticker = feeds.bus.lastTicker(marketEnv, ref);
  if (!ticker) return undefined;
  const price =
    trigger.source === 'mark'
      ? feeds.markOrLast(row.symbol, ticker)
      : trigger.source === 'last'
        ? Number(ticker.last)
        : 0;
  return price > 0 ? price : undefined;
}

async function perpBreakevenInputs(
  ports: BreakevenPorts,
  row: ConditionalRow,
): Promise<{ feePct: number; crossCheckPrice: number | undefined }> {
  return {
    feePct: await ports.perpBreakevenFee(row),
    crossCheckPrice: undefined,
  };
}

export const perpProfile: MarketProfile = {
  marketType: 'perp',
  closeLogTag: 'perp ',
  resolveSides: perpResolveSides,
  pickPosition: perpPickPosition,
  clearConflicts: perpClearConflicts,
  reservedQty: perpReservedQty,
  qtyGrid: perpGridOf,
  priceAndPlace: perpPriceAndPlace,
  noPositionExhausted: 'finalize',
  freezesBaseOnTerminalSource: true,
  reanchorAlignsToContractTick: true,
  positionLotSide: (row) =>
    row.spec.kind === 'tp' || row.spec.kind === 'sl'
      ? row.spec.positionSide
      : undefined,
  limitBaseFollowsTrigger: () => true,
  subscribeFeeds: perpSubscribeFeeds,
  currentPrice: perpCurrentPrice,
  isCloseChildOrder: (o) => o.reduceOnly === true,
  breakevenInputs: perpBreakevenInputs,
  breakevenClampsToEntry: false,
};
