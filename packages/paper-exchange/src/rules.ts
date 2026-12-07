import { type InstrumentMeta, snapDecimals } from '@hoko/schemas';

export const PAPER_QUOTE = 'USDT';

export const PAPER_INITIAL_BALANCE = 10_000;

export const PAPER_COIN_CURRENCIES = ['BTC', 'ETH'] as const;
export type PaperCoinCurrency = (typeof PAPER_COIN_CURRENCIES)[number];

export const PAPER_CURRENCIES = [
  PAPER_QUOTE,
  ...PAPER_COIN_CURRENCIES,
] as const;
export type PaperCurrency = (typeof PAPER_CURRENCIES)[number];

export const PAPER_INITIAL_COIN_BALANCES: Readonly<
  Record<PaperCoinCurrency, number>
> = { BTC: 10, ETH: 100 };

export function isPaperCurrency(c: string): c is PaperCurrency {
  return (PAPER_CURRENCIES as readonly string[]).includes(c);
}

export const PAPER_FEE_RATES = { maker: 0.0002, taker: 0.0005 } as const;
export type Liquidity = keyof typeof PAPER_FEE_RATES;

export const MONEY_DP = 8;

export const PAPER_MAJOR_BASES = ['BTC', 'ETH'] as const;
export const PAPER_MAJOR_MAX_LEVERAGE = 100;
export const PAPER_DEFAULT_MAX_LEVERAGE = 50;

export const PAPER_MAX_ORDER_NOTIONAL = 1_000_000;

export const PAPER_LIQUIDITY_WINDOW_MS = 5_000;

export const MAINTENANCE_TIERS: readonly MaintenanceTier[] = buildTiers([
  { maxNotional: 50_000, mmr: 0.004, maxLeverage: 100 },
  { maxNotional: 250_000, mmr: 0.005, maxLeverage: 75 },
  { maxNotional: 1_000_000, mmr: 0.01, maxLeverage: 50 },
  { maxNotional: 5_000_000, mmr: 0.025, maxLeverage: 20 },
  { maxNotional: 20_000_000, mmr: 0.05, maxLeverage: 10 },
  { maxNotional: Number.POSITIVE_INFINITY, mmr: 0.1, maxLeverage: 5 },
]);

export interface MaintenanceTier {
  maxNotional: number;
  mmr: number;
  deduction: number;
  maxLeverage: number;
}

function buildTiers(
  rows: { maxNotional: number; mmr: number; maxLeverage: number }[],
): MaintenanceTier[] {
  const out: MaintenanceTier[] = [];
  let deduction = 0;
  let prev: { maxNotional: number; mmr: number } | undefined;
  for (const row of rows) {
    if (prev) deduction += prev.maxNotional * (row.mmr - prev.mmr);
    out.push({ ...row, deduction });
    prev = row;
  }
  return out;
}

export function maintenanceTier(notional: number): MaintenanceTier {
  const abs = Math.abs(notional);
  for (const tier of MAINTENANCE_TIERS) {
    if (abs <= tier.maxNotional) return tier;
  }
  return MAINTENANCE_TIERS[MAINTENANCE_TIERS.length - 1] as MaintenanceTier;
}

export function maintenanceMargin(notional: number): number {
  const abs = Math.abs(notional);
  if (!(abs > 0)) return 0;
  const tier = maintenanceTier(abs);
  return roundMoney(abs * tier.mmr - tier.deduction);
}

export function maxNotionalForLeverage(leverage: number): number {
  let max = 0;
  for (const tier of MAINTENANCE_TIERS) {
    if (tier.maxLeverage >= leverage) max = tier.maxNotional;
  }
  return max;
}

export function paperMaxLeverage(
  base: string,
  sourceMaxLeverage?: number,
): number {
  const own = (PAPER_MAJOR_BASES as readonly string[]).includes(
    base.toUpperCase(),
  )
    ? PAPER_MAJOR_MAX_LEVERAGE
    : PAPER_DEFAULT_MAX_LEVERAGE;
  if (sourceMaxLeverage === undefined || !(sourceMaxLeverage >= 1)) return own;
  return Math.min(own, Math.floor(sourceMaxLeverage));
}

export function toPaperInstrument(
  source: InstrumentMeta,
): InstrumentMeta | null {
  if (source.ref.marketType !== 'perp' || !source.perp) return null;
  if (source.perp.inverse) return null;
  if (source.settle.toUpperCase() !== PAPER_QUOTE) return null;
  if (source.status !== 'live') return null;
  const { priceBand: _band, ...perp } = source.perp;
  return {
    ...source,
    contractMultiplier: '1',
    perp: {
      ...perp,
      maxLeverage: paperMaxLeverage(source.base, source.perp.maxLeverage),
    },
  };
}

export function paperFee(notional: number, liquidity: Liquidity): number {
  return roundMoney(Math.abs(notional) * PAPER_FEE_RATES[liquidity]);
}

export function roundMoney(n: number): number {
  const r = Number(n.toFixed(MONEY_DP));
  return r === 0 ? 0 : r;
}

export function floorToLot(qty: number, lotSize: number | string): number {
  const lot = Number(lotSize);
  if (!(lot > 0) || !(qty > 0)) return 0;
  const steps = Math.floor(qty / lot + 1e-9);
  return snapDecimals(steps * lot, lotSize);
}

export function isOnLot(qty: number, lotSize: number | string): boolean {
  const lot = Number(lotSize);
  if (!(lot > 0)) return true;
  const steps = qty / lot;
  return Math.abs(steps - Math.round(steps)) < 1e-9;
}

export function tickAt(
  instrument: Pick<InstrumentMeta, 'tickSize' | 'tickSizeSteps'>,
  price: number,
): string {
  let tick = instrument.tickSize;
  let best = Number.NEGATIVE_INFINITY;
  for (const step of instrument.tickSizeSteps ?? []) {
    const above = Number(step.abovePrice);
    if (price > above && above > best) {
      best = above;
      tick = step.tickSize;
    }
  }
  return tick;
}

export function isOnTick(
  instrument: Pick<InstrumentMeta, 'tickSize' | 'tickSizeSteps'>,
  price: number,
): boolean {
  const tick = Number(tickAt(instrument, price));
  if (!(tick > 0)) return true;
  const steps = price / tick;
  return Math.abs(steps - Math.round(steps)) < 1e-9;
}
