import type {
  Candle,
  ChartInterval,
  Fill,
  NormalizedRejectReason,
  Order,
  Position,
} from '@hoko/schemas';
import { optionTickStepIndex } from '@hoko/schemas';
import type {
  AccountTransfer,
  OptionSettlementRecord,
} from '../../core/clients';
import {
  InvalidOrderError,
  OrderGoneError,
  UnsupportedError,
} from '../../core/errors';
import type { PlaceOrderRequest } from '../../core/requests';

export function dec(n: number): string {
  const s = n
    .toFixed(8)
    .replace(/(\.\d*?)0+$/, '$1')
    .replace(/\.$/, '');
  return s === '-0' ? '0' : s;
}

export function deribitDateToUnified(date: string): string {
  return date.length === 6 ? `0${date}` : date;
}

export function deribitOptionNameToSymbol(name: string): string {
  const [base, date, strike, cp] = name.split('-');
  if (!base || !date || !strike || !cp)
    throw new Error(`invalid deribit option name: ${name}`);
  return `${base}-${deribitDateToUnified(date)}-${strike.replace('d', '.')}-${cp}`;
}

export function symbolToDeribitOptionName(symbol: string): string {
  const [base, date, strike, cp] = symbol.split('-');
  if (!base || !date || !strike || !cp)
    throw new Error(`invalid option symbol: ${symbol}`);
  return `${base}-${date.replace(/^0/, '')}-${strike.replace('.', 'd')}-${cp}`;
}

export function refToDeribitInstrumentName(ref: {
  marketType: string;
  symbol: string;
}): string {
  if (ref.marketType === 'option') return symbolToDeribitOptionName(ref.symbol);
  if (ref.marketType === 'perp') {
    const m = /^([A-Z]+)-(USD|USDC|USDT)-PERP$/.exec(ref.symbol);
    if (!m?.[1] || !m[2]) {
      throw new Error(`invalid deribit perp symbol: ${ref.symbol}`);
    }
    return m[2] === 'USD' ? `${m[1]}-PERPETUAL` : `${m[1]}_${m[2]}-PERPETUAL`;
  }
  throw new Error(`deribit instrument mapping: ${ref.marketType} unsupported`);
}

export function deribitPerpNameToSymbol(name: string): string {
  const m = /^([A-Z]+)(?:_(USDC|USDT))?-PERPETUAL$/.exec(name);
  if (!m?.[1]) throw new Error(`invalid deribit perpetual name: ${name}`);
  return `${m[1]}-${m[2] ?? 'USD'}-PERP`;
}

export function deribitIndexName(currency: string): string {
  const ccy = currency.toLowerCase();
  return ccy === 'btc' || ccy === 'eth' ? `${ccy}_usd` : `${ccy}_usdc`;
}

export function deribitCurrencyForSymbol(symbol: string): string {
  const head = symbol.split('-')[0] ?? '';
  const [base, linear] = head.split('_');
  return linear ?? base ?? '';
}

export interface DeribitInstMeta {
  tickSize: number;
  tickSizeSteps: { above_price: number; tick_size: number }[];
  minTradeAmount: number;
}

export function deribitTickFor(meta: DeribitInstMeta, price: number): number {
  const steps = meta.tickSizeSteps.map((s) => ({
    abovePrice: s.above_price,
    tickSize: s.tick_size,
  }));
  const i = optionTickStepIndex(steps, price, meta.tickSize);
  return i < 0
    ? meta.tickSize
    : (meta.tickSizeSteps[i]?.tick_size ?? meta.tickSize);
}

export function roundToDeribitTick(
  price: string,
  meta: DeribitInstMeta,
  mode: 'nearest' | 'down' | 'up' = 'nearest',
): string {
  const v = Number(price);
  const tick = deribitTickFor(meta, v);
  if (!(tick > 0) || !Number.isFinite(v)) return price;
  const steps = Number((v / tick).toFixed(9));
  const rounded =
    mode === 'nearest'
      ? Math.round(steps)
      : mode === 'up'
        ? Math.ceil(steps)
        : Math.floor(steps);
  return dec(rounded * tick);
}

export function validateDeribitAmount(
  quantity: string,
  meta: DeribitInstMeta,
): string {
  const amount = Number(quantity);
  const step = meta.minTradeAmount;
  const onGrid =
    step > 0 && Math.abs(amount / step - Math.round(amount / step)) < 1e-6;
  if (!(amount > 0) || !onGrid) {
    throw new InvalidOrderError(
      'deribit',
      'QTY_NOT_REPRESENTABLE',
      `quantity ${quantity} is not representable (step=${step})`,
    );
  }
  if (amount < step) {
    throw new InvalidOrderError(
      'deribit',
      'MIN_SIZE_NOT_MET',
      `quantity ${quantity} below min trade amount ${step}`,
    );
  }
  return dec(amount);
}

const TIF_TO_DERIBIT: Record<string, string> = {
  gtc: 'good_til_cancelled',
  ioc: 'immediate_or_cancel',
  fok: 'fill_or_kill',
  postOnly: 'good_til_cancelled',
};

export function buildDeribitOrderParams(
  req: PlaceOrderRequest,
  instrumentName: string,
  meta: DeribitInstMeta,
): Record<string, string> {
  if (req.attached?.takeProfit || req.attached?.stopLoss) {
    throw new InvalidOrderError(
      'deribit',
      'UNKNOWN',
      'deribit does not support attached tp/sl on orders',
    );
  }
  const amount = validateDeribitAmount(req.quantity, meta);
  const tif = TIF_TO_DERIBIT[req.timeInForce ?? 'gtc'] ?? 'good_til_cancelled';
  if (req.type === 'limit' && !(Number(req.price) > 0)) {
    throw new InvalidOrderError(
      'deribit',
      'PRICE_OUT_OF_RANGE',
      `limit order requires positive price, got ${req.price}`,
    );
  }
  return {
    instrument_name: instrumentName,
    amount,
    type: req.type,
    label: req.clientOrderId,
    ...(req.type === 'limit'
      ? {
          price: roundToDeribitTick(
            req.price as string,
            meta,
            req.priceRounding,
          ),
          time_in_force: tif,
        }
      : {}),
    ...(req.timeInForce === 'postOnly'
      ? { post_only: 'true', reject_post_only: 'true' }
      : {}),
    ...(req.reduceOnly ? { reduce_only: 'true' } : {}),
  };
}

export const DERIBIT_ORDER_REJECT_REASONS: Record<
  string,
  NormalizedRejectReason
> = {
  '10009': 'INSUFFICIENT_BALANCE',
  '10039': 'INSUFFICIENT_BALANCE',
  '10002': 'MIN_SIZE_NOT_MET',
  '10032': 'MIN_SIZE_NOT_MET',
  '10021': 'QTY_NOT_REPRESENTABLE',
  '10027': 'QTY_NOT_REPRESENTABLE',
  '10005': 'PRICE_OUT_OF_RANGE',
  '10006': 'PRICE_OUT_OF_RANGE',
  '10007': 'PRICE_OUT_OF_RANGE',
  '10011': 'PRICE_OUT_OF_RANGE',
  '10026': 'PRICE_OUT_OF_RANGE',
  '10043': 'PRICE_OUT_OF_RANGE',
  '11054': 'PRICE_OUT_OF_RANGE',
  '10012': 'INSTRUMENT_SUSPENDED',
  '10019': 'INSTRUMENT_SUSPENDED',
  '10020': 'INSTRUMENT_SUSPENDED',
  '10041': 'INSTRUMENT_SUSPENDED',
  '11037': 'INSTRUMENT_SUSPENDED',
  '11046': 'INSTRUMENT_SUSPENDED',
  '13019': 'INSTRUMENT_SUSPENDED',
  '13020': 'INSTRUMENT_SUSPENDED',
};

export const DERIBIT_ACK_UNKNOWN_CODES = new Set([
  '10001',
  '10040',
  '10047',
  '11031',
  '11051',
  '11094',
  '13008',
  '13025',
  '13028',
  '13503',
  '13888',
]);

export const DERIBIT_ORDER_GONE_CODES = new Set(['10004', '10010', '11044']);

export function deribitTradeRejectError(
  raw: {
    code?: string;
    message?: string;
    reason?: string;
  },
  opts?: { placement?: boolean },
): Error | null {
  if (!raw.code) return null;
  const detail = `${raw.code}: ${raw.message ?? ''}${raw.reason ? ` — ${raw.reason}` : ''}`;
  if (DERIBIT_ORDER_GONE_CODES.has(raw.code)) {
    return new OrderGoneError('deribit', `deribit order gone ${detail}`, raw);
  }
  const reason = DERIBIT_ORDER_REJECT_REASONS[raw.code];
  if (reason) {
    return new InvalidOrderError(
      'deribit',
      reason,
      `deribit order rejected ${detail}`,
      raw,
    );
  }
  if (opts?.placement && !DERIBIT_ACK_UNKNOWN_CODES.has(raw.code)) {
    return new InvalidOrderError(
      'deribit',
      'UNKNOWN',
      `deribit order rejected ${detail}`,
      raw,
    );
  }
  return null;
}

export interface DeribitRawError {
  code: number;
  message: string;
  data?: { reason?: string; param?: string; params?: string[] };
}

export function deribitErrorRaw(error: DeribitRawError): {
  code: string;
  message: string;
  reason?: string;
} {
  const params =
    error.data?.params ?? (error.data?.param ? [error.data.param] : []);
  const bits = [
    error.data?.reason,
    params.length ? `(${params.join(', ')})` : undefined,
  ].filter(Boolean);
  return {
    code: String(error.code),
    message: error.message,
    ...(bits.length ? { reason: bits.join(' ') } : {}),
  };
}

export interface DeribitOrderRaw {
  order_id: string;
  instrument_name: string;
  label?: string;
  direction: 'buy' | 'sell';
  price?: number | string;
  amount: number;
  filled_amount?: number;
  average_price?: number;
  order_state: string;
  order_type: string;
  reduce_only?: boolean;
  post_only?: boolean;
  creation_timestamp: number;
  last_update_timestamp: number;
}

const ORDER_STATUS: Record<string, Order['status']> = {
  open: 'open',
  filled: 'filled',
  cancelled: 'canceled',
  rejected: 'rejected',
};

export function mapDeribitOrder(raw: DeribitOrderRaw): Order | null {
  if (raw.instrument_name.split('-').length !== 4) return null;
  const status = ORDER_STATUS[raw.order_state];
  if (!status) return null;
  const filled = raw.filled_amount ?? 0;
  return {
    ref: {
      exchange: 'deribit',
      marketType: 'option',
      symbol: deribitOptionNameToSymbol(raw.instrument_name),
    },
    orderId: raw.order_id,
    clientOrderId: raw.label ?? '',
    side: raw.direction === 'sell' ? 'sell' : 'buy',
    type: raw.order_type === 'market' ? 'market' : 'limit',
    ...(typeof raw.price === 'number' && raw.price > 0
      ? { price: dec(raw.price) }
      : {}),
    quantity: dec(raw.amount),
    filledQuantity: dec(filled),
    ...(raw.average_price ? { avgFillPrice: dec(raw.average_price) } : {}),
    status: status === 'open' && filled > 0 ? 'partiallyFilled' : status,
    reduceOnly: raw.reduce_only ?? false,
    createdTs: raw.creation_timestamp,
    updatedTs: raw.last_update_timestamp,
  };
}

export interface DeribitTradeRaw {
  trade_id: string;
  order_id: string;
  instrument_name: string;
  label?: string;
  direction: 'buy' | 'sell';
  price: number;
  amount: number;
  fee?: number;
  fee_currency?: string;
  liquidity?: string;
  timestamp: number;
  liquidation?: string;
  order_type?: string;
  index_price?: number;
}

export function mapDeribitTrade(raw: DeribitTradeRaw): Fill | null {
  if (raw.instrument_name.split('-').length !== 4) return null;
  if (!raw.trade_id || !Number.isFinite(raw.timestamp)) return null;
  const fee = Number(raw.fee);
  return {
    ref: {
      exchange: 'deribit',
      marketType: 'option',
      symbol: deribitOptionNameToSymbol(raw.instrument_name),
    },
    fillId: raw.trade_id,
    orderId: raw.order_id,
    ...(raw.label ? { clientOrderId: raw.label } : {}),
    side: raw.direction === 'sell' ? 'sell' : 'buy',
    price: dec(raw.price),
    quantity: dec(raw.amount),
    fee: Number.isFinite(fee) ? dec(fee) : '0',
    feeCurrency:
      raw.fee_currency ||
      deribitCurrencyForSymbol(deribitOptionNameToSymbol(raw.instrument_name)),
    liquidity: raw.liquidity === 'M' ? 'maker' : 'taker',
    ...(raw.liquidation || raw.order_type === 'liquidation'
      ? { kind: 'liquidation' as const }
      : {}),
    ...(Number(raw.index_price) > 0
      ? { indexPrice: dec(raw.index_price as number) }
      : {}),
    ts: raw.timestamp,
  };
}

export interface DeribitSettlementRaw {
  id?: number;
  type: string;
  timestamp: number;
  instrument_name?: string | null;
  currency?: string;
  change?: number;
  amount?: number;
  contracts?: number;
  price?: number;
  mark_price?: number;
  side?: string;
  position?: number;
  cashflow?: number;
  index_price?: number;
  settlement_price?: number;
}

const DERIBIT_TRANSFER_TYPES = new Set(['deposit', 'withdrawal', 'transfer']);

export function mapDeribitTransfer(
  raw: DeribitSettlementRaw,
): AccountTransfer | null {
  if (!DERIBIT_TRANSFER_TYPES.has(raw.type)) return null;
  const change = raw.change;
  if (typeof change !== 'number' || !Number.isFinite(change) || change === 0)
    return null;
  if (raw.id === undefined || !raw.currency) return null;
  if (!Number.isFinite(raw.timestamp) || raw.timestamp <= 0) return null;
  return {
    recordId: String(raw.id),
    amount: dec(change),
    currency: raw.currency,
    ts: raw.timestamp,
  };
}

const DERIBIT_SETTLEMENT_TYPES = new Set(['expiry', 'delivery']);

export function mapDeribitSettlement(
  raw: DeribitSettlementRaw,
): OptionSettlementRecord | null {
  if (!DERIBIT_SETTLEMENT_TYPES.has(raw.type)) return null;
  const name = raw.instrument_name;
  if (name?.split('-').length !== 4) return null;
  if (!Number.isFinite(raw.timestamp) || raw.timestamp <= 0) return null;
  if (raw.change === undefined || !Number.isFinite(raw.change)) return null;

  const symbol = deribitOptionNameToSymbol(name);
  const qty = raw.amount ?? raw.contracts;
  const side =
    raw.side === 'close sell'
      ? ('long' as const)
      : raw.side === 'close buy'
        ? ('short' as const)
        : undefined;
  const settlePrice = raw.price ?? raw.mark_price;
  return {
    symbol,
    ...(side ? { side } : {}),
    ...(qty !== undefined && Number.isFinite(qty) && qty !== 0
      ? { quantity: dec(Math.abs(qty)) }
      : {}),
    ...(settlePrice !== undefined && Number.isFinite(settlePrice)
      ? { settlementPrice: dec(settlePrice) }
      : {}),
    ...(Number(raw.index_price) > 0
      ? { indexPrice: dec(raw.index_price as number) }
      : {}),
    pnl: dec(raw.change),
    pnlCurrency: raw.currency || deribitCurrencyForSymbol(symbol),
    exchangeRecordId: `${name}:${raw.timestamp}`,
    ts: raw.timestamp,
    raw,
  };
}

export interface DeribitPositionRaw {
  instrument_name: string;
  kind?: string;
  direction: 'buy' | 'sell' | 'zero';
  size: number;
  average_price?: number;
  mark_price?: number;
  floating_profit_loss?: number;
  realized_profit_loss?: number;
  index_price?: number;
}

export function mapDeribitPosition(
  raw: DeribitPositionRaw,
  ts: number,
  contractSize?: number,
): Position | null {
  if (raw.kind && raw.kind !== 'option') return null;
  if (raw.instrument_name.split('-').length !== 4) return null;
  const size = raw.size;
  if (!Number.isFinite(size) || size === 0) return null;

  const symbol = deribitOptionNameToSymbol(raw.instrument_name);
  const linear = (symbol.split('-')[0] ?? '').includes('_');
  const pnl = raw.floating_profit_loss ?? 0;
  const idx = raw.index_price ?? 0;
  const uplUsd = linear
    ? dec(pnl)
    : idx > 0
      ? (pnl * idx).toFixed(2)
      : undefined;
  const realized = raw.realized_profit_loss;
  const realizedOk = realized !== undefined && Number.isFinite(realized);
  const realizedUsd = !realizedOk
    ? undefined
    : linear
      ? dec(realized)
      : idx > 0
        ? (realized * idx).toFixed(2)
        : undefined;

  return {
    ref: { exchange: 'deribit', marketType: 'option', symbol },
    side: raw.direction === 'sell' || size < 0 ? 'short' : 'long',
    quantity: dec(Math.abs(size)),
    ...(contractSize !== undefined && contractSize > 0
      ? { contracts: dec(Math.abs(size) / contractSize) }
      : {}),
    ...(idx > 0 ? { notionalUsd: (Math.abs(size) * idx).toFixed(2) } : {}),
    entryPrice: dec(raw.average_price ?? 0),
    markPrice: dec(raw.mark_price ?? 0),
    unrealizedPnl: dec(pnl),
    ...(uplUsd !== undefined ? { unrealizedPnlUsd: uplUsd } : {}),
    ...(realizedOk ? { realizedPnl: dec(realized) } : {}),
    ...(realizedUsd !== undefined ? { realizedPnlUsd: realizedUsd } : {}),
    marginMode: 'cross',
    ts,
  };
}

export const DERIBIT_CHART_RESOLUTION: Partial<
  Record<ChartInterval, { resolution: string; stepMs: number; group: number }>
> = {
  '1m': { resolution: '1', stepMs: 60_000, group: 1 },
  '3m': { resolution: '3', stepMs: 3 * 60_000, group: 1 },
  '5m': { resolution: '5', stepMs: 5 * 60_000, group: 1 },
  '10m': { resolution: '10', stepMs: 10 * 60_000, group: 1 },
  '15m': { resolution: '15', stepMs: 15 * 60_000, group: 1 },
  '30m': { resolution: '30', stepMs: 30 * 60_000, group: 1 },
  '1H': { resolution: '60', stepMs: 3_600_000, group: 1 },
  '2H': { resolution: '120', stepMs: 2 * 3_600_000, group: 1 },
  '3H': { resolution: '180', stepMs: 3 * 3_600_000, group: 1 },
  '4H': { resolution: '60', stepMs: 3_600_000, group: 4 },
  '6H': { resolution: '360', stepMs: 6 * 3_600_000, group: 1 },
  '12H': { resolution: '720', stepMs: 12 * 3_600_000, group: 1 },
  '1D': { resolution: '1D', stepMs: 86_400_000, group: 1 },
};

export function deribitChartResolution(interval: ChartInterval): {
  resolution: string;
  stepMs: number;
  group: number;
} {
  const r = DERIBIT_CHART_RESOLUTION[interval];
  if (!r)
    throw new UnsupportedError(
      'deribit',
      'candles',
      `deribit has no chart resolution for ${interval}`,
    );
  return r;
}

export function deribitChartWindow(
  interval: ChartInterval,
  limit: number,
  before: number | undefined,
  now: number,
): { start: number; end: number } {
  const { stepMs, group } = deribitChartResolution(interval);
  const bucket = stepMs * group;
  const end = before === undefined ? now : before - 1;
  const raw = end - limit * bucket;
  return { start: Math.floor(raw / bucket) * bucket, end };
}

export interface DeribitChartData {
  status?: string;
  ticks?: number[];
  open?: number[];
  high?: number[];
  low?: number[];
  close?: number[];
  volume?: number[];
}

export function mapDeribitChartData(
  raw: DeribitChartData,
  interval: ChartInterval,
  before: number | undefined,
): Candle[] {
  if (raw.status !== 'ok' || !raw.ticks) return [];
  const { stepMs, group } = deribitChartResolution(interval);
  const bucket = stepMs * group;
  const out: {
    ts: number;
    o: number;
    h: number;
    l: number;
    c: number;
    v: number;
  }[] = [];
  raw.ticks.forEach((t, i) => {
    const o = raw.open?.[i];
    const h = raw.high?.[i];
    const l = raw.low?.[i];
    const c = raw.close?.[i];
    if (
      o === undefined ||
      h === undefined ||
      l === undefined ||
      c === undefined
    )
      return;
    const v = raw.volume?.[i] ?? 0;
    const ts = group > 1 ? Math.floor(t / bucket) * bucket : t;
    if (before !== undefined && ts >= before) return;
    const last = out[out.length - 1];
    if (last && last.ts === ts) {
      last.h = Math.max(last.h, h);
      last.l = Math.min(last.l, l);
      last.c = c;
      last.v += v;
    } else {
      out.push({ ts, o, h, l, c, v });
    }
  });
  return out.map((b) => ({
    ts: b.ts,
    open: dec(b.o),
    high: dec(b.h),
    low: dec(b.l),
    close: dec(b.c),
    volume: dec(b.v),
  }));
}
