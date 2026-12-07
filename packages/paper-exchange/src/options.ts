import { type InstrumentMeta, QTY_DP } from '@hoko/schemas';
import type { OrderSide } from './matching';
import {
  PAPER_COIN_CURRENCIES,
  type PaperCoinCurrency,
  roundMoney,
} from './rules';

export const PAPER_OPTION_FEE_RATES = {
  maker: 0.0002,
  taker: 0.0003,
} as const;

export const PAPER_OPTION_FEE_CAP = 0.125;

export const PAPER_OPTION_EXERCISE_FEE_RATE = 0.00015;

export type OptionLiquidity = keyof typeof PAPER_OPTION_FEE_RATES;

export function toPaperOptionInstrument(
  source: InstrumentMeta,
): InstrumentMeta | null {
  if (source.ref.marketType !== 'option' || !source.option) return null;
  if (source.option.settle !== 'coin') return null;
  if (source.status !== 'live') return null;
  if (optionSettleCurrency(source) === null) return null;
  return source;
}

export function optionSettleCurrency(
  meta: Pick<InstrumentMeta, 'settle'>,
): PaperCoinCurrency | null {
  const c = meta.settle.toUpperCase();
  return (PAPER_COIN_CURRENCIES as readonly string[]).includes(c)
    ? (c as PaperCoinCurrency)
    : null;
}

export function optionPremium(qty: number, price: number): number {
  return roundMoney(qty * price);
}

export function paperOptionFee(params: {
  qty: number;
  price: number;
  liquidity: OptionLiquidity;
}): number {
  const qty = Math.abs(params.qty);
  const byUnderlying = qty * PAPER_OPTION_FEE_RATES[params.liquidity];
  const cap = PAPER_OPTION_FEE_CAP * qty * Math.abs(params.price);
  return roundMoney(Math.min(byUnderlying, cap));
}

export function optionOrderReserve(qty: number, price: number): number {
  if (!(qty > 0) || !(price > 0)) return 0;
  return roundMoney(
    optionPremium(qty, price) +
      paperOptionFee({ qty, price, liquidity: 'taker' }),
  );
}

export type OptionRejectReason =
  | 'insufficient_balance'
  | 'no_position'
  | 'sell_exceeds_position';

export function checkOptionBuy(params: {
  available: number;
  qty: number;
  price: number;
  liquidity?: OptionLiquidity;
}): { ok: true; required: number } | { ok: false; reason: OptionRejectReason } {
  const { qty, price } = params;
  if (!(qty > 0) || !(price > 0)) return { ok: true, required: 0 };
  const required = roundMoney(
    optionPremium(qty, price) +
      paperOptionFee({ qty, price, liquidity: params.liquidity ?? 'taker' }),
  );
  return required > params.available
    ? { ok: false, reason: 'insufficient_balance' }
    : { ok: true, required };
}

export function checkOptionSell(params: {
  qty: number;
  positionQty: number;
  restingSellQty: number;
}): { ok: true } | { ok: false; reason: OptionRejectReason } {
  if (!(params.positionQty > 0)) return { ok: false, reason: 'no_position' };
  const room = params.positionQty - Math.max(0, params.restingSellQty);
  return params.qty > room + 1e-9
    ? { ok: false, reason: 'sell_exceeds_position' }
    : { ok: true };
}

export function optionSideAllowed(
  side: OrderSide,
  positionQty: number,
): boolean {
  return side === 'buy' || positionQty > 0;
}

export interface PaperOptionPosition {
  qty: number;
  entryPrice: number;
}

export interface OptionFillApplied {
  position: PaperOptionPosition | null;
  premium: number;
  realizedPnl: number;
}

export function applyOptionFill(
  position: PaperOptionPosition | null,
  fill: { side: OrderSide; qty: number; price: number },
): OptionFillApplied {
  const { qty, price } = fill;
  if (!(qty > 0) || !(price >= 0)) {
    throw new RangeError(`paper option fill: bad qty ${qty} / price ${price}`);
  }
  const premium = optionPremium(qty, price);
  if (fill.side === 'buy') {
    const held = position?.qty ?? 0;
    const total = roundQty(held + qty);
    const entryPrice =
      ((position?.entryPrice ?? 0) * held + price * qty) / total;
    return {
      position: { qty: total, entryPrice },
      premium: -premium,
      realizedPnl: 0,
    };
  }
  if (!position || qty > position.qty + 1e-9) {
    throw new RangeError(
      `paper option fill: sell ${qty} exceeds position ${position?.qty ?? 0}`,
    );
  }
  const rest = roundQty(position.qty - qty);
  return {
    position: rest > 0 ? { qty: rest, entryPrice: position.entryPrice } : null,
    premium,
    realizedPnl: roundMoney((price - position.entryPrice) * qty),
  };
}

export function optionMarkValue(qty: number, markPrice: number): number {
  return roundMoney(qty * markPrice);
}

export function optionUnrealizedPnl(
  position: PaperOptionPosition,
  markPrice: number,
): number {
  return roundMoney((markPrice - position.entryPrice) * position.qty);
}

export function optionPayoffPerCoin(params: {
  type: 'call' | 'put';
  strike: number;
  deliveryPrice: number;
}): number {
  const { strike, deliveryPrice: s } = params;
  if (!(s > 0) || !(strike > 0)) return 0;
  const intrinsic = params.type === 'call' ? s - strike : strike - s;
  return intrinsic > 0 ? intrinsic / s : 0;
}

export interface OptionSettlement {
  itm: boolean;
  gross: number;
  fee: number;
  net: number;
}

export function optionSettlement(params: {
  type: 'call' | 'put';
  strike: number;
  deliveryPrice: number;
  qty: number;
}): OptionSettlement {
  if (!(params.deliveryPrice > 0)) {
    throw new RangeError(
      `paper option settlement: delivery price ${params.deliveryPrice}`,
    );
  }
  const gross = roundMoney(params.qty * optionPayoffPerCoin(params));
  if (!(gross > 0)) return { itm: false, gross: 0, fee: 0, net: 0 };
  const fee = roundMoney(
    Math.min(
      params.qty * PAPER_OPTION_EXERCISE_FEE_RATE,
      PAPER_OPTION_FEE_CAP * gross,
    ),
  );
  return { itm: true, gross, fee, net: roundMoney(gross - fee) };
}

function roundQty(n: number): number {
  const r = Number(n.toFixed(QTY_DP));
  return r === 0 ? 0 : r;
}
