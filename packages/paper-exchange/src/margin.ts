import { type PerpMarginMode, QTY_DP } from '@hoko/schemas';
import type { OrderSide, PositionSide } from './matching';
import {
  floorToLot,
  MAINTENANCE_TIERS,
  maintenanceMargin,
  maxNotionalForLeverage,
  PAPER_FEE_RATES,
  PAPER_MAX_ORDER_NOTIONAL,
  paperFee,
  roundMoney,
} from './rules';

export interface PaperPosition {
  side: PositionSide;
  qty: number;
  entryPrice: number;
  marginMode: PerpMarginMode;
  leverage: number;
  isolatedMargin: number;
}

export interface MarkedPosition {
  position: PaperPosition;
  markPrice: number;
}

function roundQty(n: number): number {
  const r = Number(n.toFixed(QTY_DP));
  return r === 0 ? 0 : r;
}

export function unrealizedPnl(pos: PaperPosition, markPrice: number): number {
  const diff =
    pos.side === 'long'
      ? markPrice - pos.entryPrice
      : pos.entryPrice - markPrice;
  return roundMoney(diff * pos.qty);
}

export function positionMaintenanceMargin(
  pos: PaperPosition,
  markPrice: number,
): number {
  return maintenanceMargin(pos.qty * markPrice);
}

export function positionInitialMargin(
  pos: PaperPosition,
  markPrice: number,
): number {
  return roundMoney((pos.qty * markPrice) / pos.leverage);
}

export function orderMarginReserve(
  qty: number,
  price: number,
  leverage: number,
): number {
  const notional = qty * price;
  return roundMoney(notional / leverage + paperFee(notional, 'taker'));
}

export interface AccountState {
  balance: number;
  isolatedMargin: number;
  crossWallet: number;
  crossUnrealizedPnl: number;
  crossEquity: number;
  crossMaintenanceMargin: number;
  crossInitialMargin: number;
  totalEquity: number;
  available: number;
  crossLiquidatable: boolean;
}

export function accountState(params: {
  balance: number;
  positions: readonly MarkedPosition[];
  openOrderMargin?: number;
}): AccountState {
  let isolatedMargin = 0;
  let crossUpnl = 0;
  let isoUpnl = 0;
  let crossMm = 0;
  let crossIm = 0;
  let hasCross = false;
  for (const { position, markPrice } of params.positions) {
    const upnl = unrealizedPnl(position, markPrice);
    if (position.marginMode === 'isolated') {
      isolatedMargin += position.isolatedMargin;
      isoUpnl += upnl;
      continue;
    }
    hasCross = true;
    crossUpnl += upnl;
    crossMm += positionMaintenanceMargin(position, markPrice);
    crossIm += positionInitialMargin(position, markPrice);
  }
  const crossWallet = roundMoney(params.balance - isolatedMargin);
  const crossEquity = roundMoney(crossWallet + crossUpnl);
  const available = roundMoney(
    Math.max(
      0,
      Math.min(crossWallet, crossEquity) -
        crossIm -
        (params.openOrderMargin ?? 0),
    ),
  );
  return {
    balance: params.balance,
    isolatedMargin: roundMoney(isolatedMargin),
    crossWallet,
    crossUnrealizedPnl: roundMoney(crossUpnl),
    crossEquity,
    crossMaintenanceMargin: roundMoney(crossMm),
    crossInitialMargin: roundMoney(crossIm),
    totalEquity: roundMoney(params.balance + crossUpnl + isoUpnl),
    available,
    crossLiquidatable: hasCross && crossEquity <= crossMm,
  };
}

export function isolatedLiquidatable(
  pos: PaperPosition,
  markPrice: number,
): boolean {
  return (
    pos.isolatedMargin + unrealizedPnl(pos, markPrice) <=
    positionMaintenanceMargin(pos, markPrice)
  );
}

function solveLiquidationPrice(
  side: PositionSide,
  qty: number,
  entryPrice: number,
  buffer: number,
): number | null {
  if (!(qty > 0)) return null;
  let lower = 0;
  for (const tier of MAINTENANCE_TIERS) {
    const p =
      side === 'long'
        ? (qty * entryPrice - buffer - tier.deduction) / (qty * (1 - tier.mmr))
        : (buffer + qty * entryPrice + tier.deduction) / (qty * (1 + tier.mmr));
    const notional = qty * p;
    if (p > 0 && notional > lower - 1e-9 && notional <= tier.maxNotional) {
      return p;
    }
    lower = tier.maxNotional;
  }
  return null;
}

export function isolatedLiquidationPrice(pos: PaperPosition): number | null {
  return solveLiquidationPrice(
    pos.side,
    pos.qty,
    pos.entryPrice,
    pos.isolatedMargin,
  );
}

export function crossLiquidationPrice(params: {
  position: PaperPosition;
  crossWallet: number;
  others: readonly MarkedPosition[];
}): number | null {
  let buffer = params.crossWallet;
  for (const { position, markPrice } of params.others) {
    if (position.marginMode !== 'cross') continue;
    buffer +=
      unrealizedPnl(position, markPrice) -
      positionMaintenanceMargin(position, markPrice);
  }
  const { side, qty, entryPrice } = params.position;
  return solveLiquidationPrice(side, qty, entryPrice, buffer);
}

export type OpenRejectReason =
  | 'invalid_leverage'
  | 'leverage_exceeds_tier'
  | 'insufficient_margin';

export function checkOpen(params: {
  available: number;
  openQty: number;
  price: number;
  leverage: number;
  maxLeverage: number;
  existingQty?: number;
  liquidity?: 'maker' | 'taker';
}): { ok: true; required: number } | { ok: false; reason: OpenRejectReason } {
  const { openQty, price, leverage } = params;
  if (!(leverage >= 1) || leverage > params.maxLeverage) {
    return { ok: false, reason: 'invalid_leverage' };
  }
  if (openQty <= 0) return { ok: true, required: 0 };
  const newNotional = ((params.existingQty ?? 0) + openQty) * price;
  if (newNotional > maxNotionalForLeverage(leverage)) {
    return { ok: false, reason: 'leverage_exceeds_tier' };
  }
  const notional = openQty * price;
  const required = roundMoney(
    notional / leverage + paperFee(notional, params.liquidity ?? 'taker'),
  );
  if (required > params.available) {
    return { ok: false, reason: 'insufficient_margin' };
  }
  return { ok: true, required };
}

export function maxOpenQty(params: {
  side: OrderSide;
  available: number;
  price: number;
  leverage: number;
  lotSize: string;
  position: { side: PositionSide; qty: number } | null;
}): number {
  const { side, available, price, leverage, position } = params;
  if (!(price > 0) || !(leverage >= 1)) return 0;
  const opposite =
    position !== null &&
    ((side === 'buy' && position.side === 'short') ||
      (side === 'sell' && position.side === 'long'));
  const closable = opposite ? position.qty : 0;
  const sameSideQty = position !== null && !opposite ? position.qty : 0;
  const perUnit = price / leverage + 2 * price * PAPER_FEE_RATES.taker;
  const byMargin = Math.max(0, available) / perUnit;
  const byTier = Math.max(
    0,
    maxNotionalForLeverage(leverage) / price - sameSideQty,
  );
  const fresh = Math.min(byMargin, byTier);
  const byOrderCap = PAPER_MAX_ORDER_NOTIONAL / price;
  return floorToLot(Math.min(closable + fresh, byOrderCap), params.lotSize);
}

export type MarginAdjustRejectReason =
  | 'not_isolated'
  | 'invalid_amount'
  | 'insufficient_available'
  | 'exceeds_reducible';

export function checkIsolatedMarginAdjust(params: {
  position: PaperPosition;
  markPrice: number;
  type: 'add' | 'reduce';
  amount: number;
  available: number;
}):
  | { ok: true; newMargin: number; maxAmount: number }
  | { ok: false; reason: MarginAdjustRejectReason; maxAmount: number } {
  const { position, markPrice, type, amount } = params;
  if (position.marginMode !== 'isolated') {
    return { ok: false, reason: 'not_isolated', maxAmount: 0 };
  }
  const maxAmount =
    type === 'add'
      ? roundMoney(Math.max(0, params.available))
      : roundMoney(
          Math.max(
            0,
            position.isolatedMargin +
              Math.min(0, unrealizedPnl(position, markPrice)) -
              positionInitialMargin(position, markPrice),
          ),
        );
  if (!(amount > 0)) return { ok: false, reason: 'invalid_amount', maxAmount };
  if (amount > maxAmount) {
    return {
      ok: false,
      reason: type === 'add' ? 'insufficient_available' : 'exceeds_reducible',
      maxAmount,
    };
  }
  const newMargin = roundMoney(
    position.isolatedMargin + (type === 'add' ? amount : -amount),
  );
  return { ok: true, newMargin, maxAmount };
}

export interface FillApplied {
  position: PaperPosition | null;
  realizedPnl: number;
  closedQty: number;
  openedQty: number;
  isolatedMarginDelta: number;
}

export function applyFill(
  prev: PaperPosition | null,
  fill: { side: OrderSide; qty: number; price: number },
  opts: { marginMode: PerpMarginMode; leverage: number },
): FillApplied {
  const fillSide: PositionSide = fill.side === 'buy' ? 'long' : 'short';
  const marginMode = prev?.marginMode ?? opts.marginMode;
  const leverage = prev?.leverage ?? opts.leverage;
  const lockFor = (qty: number) =>
    marginMode === 'isolated' ? roundMoney((qty * fill.price) / leverage) : 0;

  if (prev === null || prev.side === fillSide) {
    const qty = roundQty((prev?.qty ?? 0) + fill.qty);
    const entryPrice = prev
      ? (prev.qty * prev.entryPrice + fill.qty * fill.price) / qty
      : fill.price;
    const locked = lockFor(fill.qty);
    return {
      position: {
        side: fillSide,
        qty,
        entryPrice,
        marginMode,
        leverage,
        isolatedMargin: roundMoney((prev?.isolatedMargin ?? 0) + locked),
      },
      realizedPnl: 0,
      closedQty: 0,
      openedQty: fill.qty,
      isolatedMarginDelta: locked,
    };
  }

  const closedQty = Math.min(prev.qty, fill.qty);
  const diff =
    prev.side === 'long'
      ? fill.price - prev.entryPrice
      : prev.entryPrice - fill.price;
  const realizedPnl = roundMoney(diff * closedQty);
  const remaining = roundQty(prev.qty - closedQty);
  const released =
    marginMode === 'isolated'
      ? remaining > 0
        ? roundMoney((prev.isolatedMargin * closedQty) / prev.qty)
        : prev.isolatedMargin
      : 0;
  if (remaining > 0) {
    return {
      position: {
        ...prev,
        qty: remaining,
        isolatedMargin: roundMoney(prev.isolatedMargin - released),
      },
      realizedPnl,
      closedQty,
      openedQty: 0,
      isolatedMarginDelta: -released,
    };
  }
  const openedQty = roundQty(fill.qty - closedQty);
  if (openedQty <= 0) {
    return {
      position: null,
      realizedPnl,
      closedQty,
      openedQty: 0,
      isolatedMarginDelta: -released,
    };
  }
  const locked = lockFor(openedQty);
  return {
    position: {
      side: fillSide,
      qty: openedQty,
      entryPrice: fill.price,
      marginMode,
      leverage,
      isolatedMargin: locked,
    },
    realizedPnl,
    closedQty,
    openedQty,
    isolatedMarginDelta: roundMoney(locked - released),
  };
}

export interface LiquidationSettlement {
  realizedPnl: number;
  fee: number;
  absorbed: number;
}

export function settleIsolatedLiquidation(
  pos: PaperPosition,
  markPrice: number,
): LiquidationSettlement {
  const pnl = unrealizedPnl(pos, markPrice);
  const fullFee = paperFee(pos.qty * markPrice, 'taker');
  const realizedPnl = Math.max(pnl, -pos.isolatedMargin);
  const fee = roundMoney(
    Math.min(fullFee, Math.max(0, pos.isolatedMargin + realizedPnl)),
  );
  const absorbed = roundMoney(realizedPnl - pnl + (fullFee - fee));
  return { realizedPnl: roundMoney(realizedPnl), fee, absorbed };
}

export function settleCrossLiquidation(params: {
  crossWallet: number;
  positions: readonly MarkedPosition[];
}): { perPosition: LiquidationSettlement[]; absorbed: number } {
  const perPosition: LiquidationSettlement[] = params.positions.map(
    ({ position, markPrice }) => ({
      realizedPnl: unrealizedPnl(position, markPrice),
      fee: paperFee(position.qty * markPrice, 'taker'),
      absorbed: 0,
    }),
  );
  const after =
    params.crossWallet +
    perPosition.reduce((s, p) => s + p.realizedPnl - p.fee, 0);
  let shortfall = roundMoney(Math.max(0, -after));
  const total = shortfall;
  for (const p of perPosition) {
    if (shortfall <= 0) break;
    const waive = Math.min(p.fee, shortfall);
    p.fee = roundMoney(p.fee - waive);
    p.absorbed = roundMoney(p.absorbed + waive);
    shortfall = roundMoney(shortfall - waive);
  }
  for (const p of perPosition) {
    if (shortfall <= 0) break;
    if (p.realizedPnl >= 0) continue;
    const waive = Math.min(-p.realizedPnl, shortfall);
    p.realizedPnl = roundMoney(p.realizedPnl + waive);
    p.absorbed = roundMoney(p.absorbed + waive);
    shortfall = roundMoney(shortfall - waive);
  }
  return { perPosition, absorbed: total };
}
