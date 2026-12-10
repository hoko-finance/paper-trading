import { schema } from '@hoko/db';
import {
  grossClosePnl,
  isUsdCurrency,
  isUsdQuoted,
  POSITION_SNAPSHOT_SKEW_MS,
} from '@hoko/position-risk';
import {
  formatDecimal,
  type InstrumentRef,
  type MarketType,
  type Position,
  parseOptionExpiryTs,
  QTY_DP,
} from '@hoko/schemas';
import {
  and,
  asc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  ne,
  notInArray,
  or,
  sql,
} from 'drizzle-orm';
import { closeGroupKeyRefreshSql, closeGroupKeySql } from './close-group-key';
import { db } from './db';
import { withLock } from './lock';

const {
  exchangeAccounts,
  fills,
  optionPositions,
  optionSettlements,
  orders,
  perpPositions,
  positionLotCloses,
  positionLots,
  tradeNotes,
} = schema;

export interface ProjectionFill {
  id: string;
  ts: number;
  side: 'buy' | 'sell';
  qty: number;
  price: number;
  fee: number;
  feeCurrency: string | null;
  orderId: string | null;
  templateId?: string | null;
  source: 'hoko' | 'external';
  reduceOnly: boolean | null;
  marginMode: MarginMode | null;
  simulated: boolean;
  indexPrice?: number | null;
}

export type MarginMode = 'cross' | 'isolated';

export interface ProjectionLot {
  id: string;
  side: 'long' | 'short';
  marginMode: MarginMode;
  openedAt: number;
  openQty: number;
  remainingQty: number;
  entryPrice: number | null;
  entryFee: number;
  feeCurrency: string | null;
  source: 'hoko' | 'external' | 'genesis';
  isNew?: boolean;
  orderId?: string | null;
  templateId?: string | null;
  openFillId?: string | null;
  simulated?: boolean;
}

export interface ProjectionClose {
  lotId: string;
  closeFillId: string | null;
  closeKind?: 'fill' | 'settlement' | 'reconcile';
  settlementId?: string | null;
  closeOrderId?: string | null;
  qty: number;
  closePrice: number | null;
  fee: number;
  feeCurrency: string | null;
  realizedPnlUsd: number | null;
  feeUsd: number | null;
  pnlBasis: 'attributed' | 'unknown';
  coin?: CoinPnl;
  closedAt: number;
  side: 'long' | 'short';
  simulated: boolean;
}

export interface ProjectionResult {
  lots: ProjectionLot[];
  closes: ProjectionClose[];
  warnings: string[];
  reclaimed?: { closeId: string; remainingQty: number }[];
}

export interface ReconciledClose {
  id: string;
  lotId: string;
  side: 'long' | 'short';
  marginMode: MarginMode;
  qty: number;
  closedAt: number;
  lotOpenedAt: number;
  lotOpenQty: number;
  lotEntryPrice: number | null;
  lotEntryFee: number;
  lotFeeCurrency: string | null;
  simulated: boolean;
}

export function qtyTolerance(total: number): number {
  return Math.max(1e-8, Math.abs(total) * 1e-6);
}

function fifoOrder(a: ProjectionLot, b: ProjectionLot): number {
  return a.openedAt - b.openedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

function prorate(total: number, part: number, whole: number): number {
  if (!(whole > 0)) return 0;
  return (total * part) / whole;
}

interface PnlInputs {
  usdQuoted: boolean;
  lotSide: 'long' | 'short';
  entryPrice: number | null;
  closePrice: number | null;
  qty: number;
  entryFeeShare: number;
  entryFeeCurrency: string | null;
  closeFeeShare: number;
  closeFeeCurrency: string | null;
  coin?: { currency: string; usdRate: number | null };
}

export interface CoinPnl {
  pnl: number;
  currency: string;
  usdRate: number;
}

export function realizedPnl(args: PnlInputs): {
  realizedPnlUsd: number | null;
  feeUsd: number | null;
  pnlBasis: 'attributed' | 'unknown';
  coin?: CoinPnl;
} {
  const unknown = {
    realizedPnlUsd: null,
    feeUsd: null,
    pnlBasis: 'unknown' as const,
  };
  const coin =
    !args.usdQuoted &&
    args.coin &&
    args.coin.usdRate !== null &&
    Number.isFinite(args.coin.usdRate) &&
    args.coin.usdRate > 0
      ? { currency: args.coin.currency, usdRate: args.coin.usdRate }
      : undefined;
  if (!args.usdQuoted && !coin) return unknown;
  if (args.entryPrice === null || args.closePrice === null) return unknown;
  if (!Number.isFinite(args.entryPrice) || !Number.isFinite(args.closePrice)) {
    return unknown;
  }
  const isZero = (amount: number) => Math.abs(amount) < 1e-12;
  const isCoinFee = (ccy: string | null) =>
    coin !== undefined && ccy !== null && ccy === coin.currency;
  const feeUsable = (amount: number, ccy: string | null) =>
    isZero(amount) || isUsdCurrency(ccy) || isCoinFee(ccy);
  if (!feeUsable(args.entryFeeShare, args.entryFeeCurrency)) return unknown;
  if (!feeUsable(args.closeFeeShare, args.closeFeeCurrency)) return unknown;

  const gross = grossClosePnl({
    positionSide: args.lotSide,
    entryPrice: args.entryPrice,
    closePrice: args.closePrice,
    qty: args.qty,
  });
  if (!coin) {
    const feeUsd = args.entryFeeShare + args.closeFeeShare;
    return {
      realizedPnlUsd: gross - feeUsd,
      feeUsd,
      pnlBasis: 'attributed',
    };
  }
  const feeToUsd = (amount: number, ccy: string | null) =>
    isZero(amount) ? 0 : isCoinFee(ccy) ? amount * coin.usdRate : amount;
  const feeUsd =
    feeToUsd(args.entryFeeShare, args.entryFeeCurrency) +
    feeToUsd(args.closeFeeShare, args.closeFeeCurrency);
  const realizedPnlUsd = gross * coin.usdRate - feeUsd;
  return {
    realizedPnlUsd,
    feeUsd,
    pnlBasis: 'attributed',
    coin: {
      pnl: realizedPnlUsd / coin.usdRate,
      currency: coin.currency,
      usdRate: coin.usdRate,
    },
  };
}

export function coinPremiumCurrency(
  marketType: MarketType,
  symbol: string,
  usdQuoted: boolean,
): string | undefined {
  if (marketType !== 'option' || usdQuoted) return undefined;
  const head = symbol.split('-')[0] ?? '';
  return /^[A-Z0-9]+$/.test(head) ? head : undefined;
}

function coinArg(
  currency: string | undefined,
  fill: { indexPrice?: number | null },
): Pick<PnlInputs, 'coin'> {
  return currency
    ? { coin: { currency, usdRate: fill.indexPrice ?? null } }
    : {};
}

export function reattributeFillClose(args: {
  usdQuoted: boolean;
  positionMode: 'one_way' | 'hedge' | null | undefined;
  coinCurrency?: string;
  qty: number;
  fill: {
    side: 'buy' | 'sell';
    price: number;
    qty: number;
    fee: number;
    feeCurrency: string | null;
    reduceOnly: boolean | null;
    marginMode: MarginMode | null;
    indexPrice?: number | null;
  };
  lot: {
    side: 'long' | 'short';
    marginMode: MarginMode;
    source: 'hoko' | 'external' | 'genesis';
    entryPrice: number | null;
    openQty: number;
    entryFee: number;
    feeCurrency: string | null;
  };
}): { realizedPnlUsd: number; feeUsd: number; coin?: CoinPnl } | null {
  const { fill, lot } = args;
  if (!fill.marginMode || fill.marginMode !== lot.marginMode) return null;
  const directionKnown =
    fill.reduceOnly === true || args.positionMode === 'one_way';
  if (!directionKnown) return null;
  if (lot.side !== (fill.side === 'buy' ? 'short' : 'long')) return null;
  if (lot.source === 'genesis') return null;
  const pnl = realizedPnl({
    usdQuoted: args.usdQuoted,
    lotSide: lot.side,
    entryPrice: lot.entryPrice,
    closePrice: fill.price,
    qty: args.qty,
    entryFeeShare: prorate(lot.entryFee, args.qty, lot.openQty),
    entryFeeCurrency: lot.feeCurrency,
    closeFeeShare: prorate(fill.fee, args.qty, fill.qty),
    closeFeeCurrency: fill.feeCurrency,
    ...coinArg(args.coinCurrency, fill),
  });
  if (
    pnl.pnlBasis !== 'attributed' ||
    pnl.realizedPnlUsd === null ||
    pnl.feeUsd === null
  ) {
    return null;
  }
  return {
    realizedPnlUsd: pnl.realizedPnlUsd,
    feeUsd: pnl.feeUsd,
    ...(pnl.coin ? { coin: pnl.coin } : {}),
  };
}

const MARGIN_MODE_ORDER: readonly MarginMode[] = ['cross', 'isolated'];

export function resolveFillMarginMode(args: {
  fill: { marginMode: MarginMode | null };
  candidates: Iterable<MarginMode>;
}): { mode: MarginMode; ambiguous: boolean } {
  if (args.fill.marginMode)
    return { mode: args.fill.marginMode, ambiguous: false };
  const seen = new Set<MarginMode>(args.candidates);
  if (seen.size === 1) {
    const [only] = seen;
    return { mode: only ?? 'cross', ambiguous: false };
  }
  if (seen.size === 0) return { mode: 'cross', ambiguous: false };
  const first = MARGIN_MODE_ORDER.find((m) => seen.has(m)) ?? 'cross';
  return { mode: first, ambiguous: true };
}

export function reclaimReconciledCloses(args: {
  fill: ProjectionFill;
  closing: 'long' | 'short';
  mode: MarginMode | undefined;
  remaining: number;
  candidates: ReconciledClose[];
  usdQuoted: boolean;
  coinCurrency?: string;
  ambiguous: boolean;
}): {
  closes: ProjectionClose[];
  remaining: number;
  touched: ReconciledClose[];
} {
  const { fill } = args;
  const tol = qtyTolerance(fill.qty);
  let remaining = args.remaining;
  const closes: ProjectionClose[] = [];
  const touched: ReconciledClose[] = [];
  const eligible = args.candidates
    .filter(
      (c) =>
        c.side === args.closing &&
        (args.mode === undefined || c.marginMode === args.mode) &&
        c.closedAt >= fill.ts &&
        c.qty > qtyTolerance(c.lotOpenQty),
    )
    .sort((a, b) =>
      a.lotOpenedAt !== b.lotOpenedAt
        ? a.lotOpenedAt - b.lotOpenedAt
        : a.lotId < b.lotId
          ? -1
          : a.lotId > b.lotId
            ? 1
            : 0,
    );
  for (const c of eligible) {
    if (remaining <= tol) break;
    const take = Math.min(c.qty, remaining);
    if (!(take > 0)) continue;
    c.qty -= take;
    remaining -= take;
    touched.push(c);
    const entryFeeShare = prorate(c.lotEntryFee, take, c.lotOpenQty);
    const closeFeeShare = prorate(fill.fee, take, fill.qty);
    const pnl = realizedPnl({
      usdQuoted: args.usdQuoted,
      lotSide: c.side,
      entryPrice: c.lotEntryPrice,
      closePrice: fill.price,
      qty: take,
      entryFeeShare,
      entryFeeCurrency: c.lotFeeCurrency,
      closeFeeShare,
      closeFeeCurrency: fill.feeCurrency,
      ...coinArg(args.coinCurrency, fill),
    });
    closes.push({
      lotId: c.lotId,
      closeFillId: fill.id,
      closeOrderId: fill.orderId,
      qty: take,
      closePrice: fill.price,
      fee: entryFeeShare + closeFeeShare,
      feeCurrency: fill.feeCurrency ?? c.lotFeeCurrency,
      closedAt: fill.ts,
      side: c.side,
      simulated: c.simulated,
      ...pnl,
      ...(args.ambiguous
        ? {
            realizedPnlUsd: null,
            feeUsd: null,
            pnlBasis: 'unknown' as const,
            coin: undefined,
          }
        : {}),
    });
  }
  return { closes, remaining, touched };
}

export function projectFills(args: {
  openLots: ProjectionLot[];
  batch: ProjectionFill[];
  usdQuoted: boolean;
  coinCurrency?: string;
  newId: () => string;
  hedged?: boolean;
  snapshotMarginModes?: Iterable<MarginMode>;
  reconciledCloses?: ReconciledClose[];
}): ProjectionResult {
  const lots: ProjectionLot[] = args.openLots.map((l) => ({ ...l }));
  const reconciled: ReconciledClose[] = (args.reconciledCloses ?? []).map(
    (c) => ({ ...c }),
  );
  const reclaimedIds = new Set<string>();
  const touched = new Set<string>();
  const closes: ProjectionClose[] = [];
  const warnings: string[] = [];
  const snapshotModes = new Set<MarginMode>(args.snapshotMarginModes ?? []);

  const openLotsOf = (side: 'long' | 'short', mode: MarginMode | undefined) =>
    lots
      .filter(
        (l) =>
          l.side === side &&
          l.remainingQty > 0 &&
          (mode === undefined || l.marginMode === mode),
      )
      .sort(fifoOrder);

  for (const fill of args.batch) {
    if (!(fill.qty > 0)) continue;
    const tol = qtyTolerance(fill.qty);
    const opening = fill.side === 'buy' ? 'long' : 'short';
    const closing = fill.side === 'buy' ? 'short' : 'long';
    let remaining = fill.qty;

    const liveLots = lots.filter((l) => l.remainingQty > 0);
    const closingModes = liveLots
      .filter((l) => l.side === closing)
      .map((l) => l.marginMode);
    const resolved = resolveFillMarginMode({
      fill,
      candidates:
        snapshotModes.size || closingModes.length
          ? [...snapshotModes, ...closingModes]
          : liveLots.filter((l) => l.side === opening).map((l) => l.marginMode),
    });
    const mode = resolved.mode;
    const modeAmbiguous = resolved.ambiguous;
    if (modeAmbiguous) {
      warnings.push(
        `fill ${fill.id} has no margin mode and both cross/isolated are present; closes marked pnl_basis=unknown, remainder opened as ${mode}`,
      );
    }

    const openingOnly = args.hedged === true && fill.reduceOnly === false;
    const ambiguous =
      (args.hedged === true && fill.reduceOnly === null) || modeAmbiguous;
    if (args.hedged === true && fill.reduceOnly === null) {
      warnings.push(
        `hedge-mode fill ${fill.id} has no reduceOnly flag; direction unattributable, closes marked pnl_basis=unknown`,
      );
    }

    for (const lot of openingOnly
      ? []
      : openLotsOf(closing, modeAmbiguous ? undefined : mode)) {
      if (remaining <= tol) break;
      const take = Math.min(lot.remainingQty, remaining);
      if (!(take > 0)) continue;
      lot.remainingQty -= take;
      if (lot.remainingQty <= qtyTolerance(lot.openQty)) lot.remainingQty = 0;
      touched.add(lot.id);
      remaining -= take;

      const entryFeeShare = prorate(lot.entryFee, take, lot.openQty);
      const closeFeeShare = prorate(fill.fee, take, fill.qty);
      const pnl = realizedPnl({
        usdQuoted: args.usdQuoted,
        lotSide: lot.side,
        entryPrice: lot.entryPrice,
        closePrice: fill.price,
        qty: take,
        entryFeeShare,
        entryFeeCurrency: lot.feeCurrency,
        closeFeeShare,
        closeFeeCurrency: fill.feeCurrency,
        ...coinArg(args.coinCurrency, fill),
      });
      closes.push({
        lotId: lot.id,
        closeFillId: fill.id,
        closeOrderId: fill.orderId,
        qty: take,
        closePrice: fill.price,
        fee: entryFeeShare + closeFeeShare,
        feeCurrency: fill.feeCurrency ?? lot.feeCurrency,
        closedAt: fill.ts,
        side: lot.side,
        simulated: lot.simulated ?? fill.simulated,
        ...pnl,
        ...(ambiguous
          ? {
              realizedPnlUsd: null,
              feeUsd: null,
              pnlBasis: 'unknown' as const,
              coin: undefined,
            }
          : {}),
      });
    }

    if (remaining <= tol) continue;

    if (!openingOnly && reconciled.length) {
      const r = reclaimReconciledCloses({
        fill,
        closing,
        mode: modeAmbiguous ? undefined : mode,
        remaining,
        candidates: reconciled,
        usdQuoted: args.usdQuoted,
        coinCurrency: args.coinCurrency,
        ambiguous,
      });
      if (r.closes.length) {
        closes.push(...r.closes);
        for (const c of r.touched) reclaimedIds.add(c.id);
        warnings.push(
          `late fill ${fill.id} reclaimed ${remaining - r.remaining} from reconcile close(s) ${r.touched.map((c) => c.id).join(',')} (reconcile ran before the fill was visible upstream)`,
        );
      }
      remaining = r.remaining;
      if (remaining <= tol) continue;
    }

    if (fill.reduceOnly === true) {
      const genesisId = args.newId();
      lots.push({
        id: genesisId,
        side: closing,
        marginMode: mode,
        openedAt: fill.ts,
        openQty: remaining,
        remainingQty: 0,
        entryPrice: null,
        entryFee: 0,
        feeCurrency: null,
        source: 'genesis',
        isNew: true,
        orderId: null,
        templateId: null,
        openFillId: null,
        simulated: fill.simulated,
      });
      closes.push({
        lotId: genesisId,
        closeFillId: fill.id,
        closeOrderId: fill.orderId,
        qty: remaining,
        closePrice: fill.price,
        fee: prorate(fill.fee, remaining, fill.qty),
        feeCurrency: fill.feeCurrency,
        realizedPnlUsd: null,
        feeUsd: null,
        pnlBasis: 'unknown',
        closedAt: fill.ts,
        side: closing,
        simulated: fill.simulated,
      });
      warnings.push(
        `reduce-only fill ${fill.id} exceeded ledger by ${remaining}; seeded genesis lot ${genesisId} (cost basis unknown)`,
      );
      continue;
    }

    if (remaining > tol) {
      let toAbsorb = remaining;
      const absorbable = lots
        .filter(
          (l) =>
            l.side === opening &&
            l.marginMode === mode &&
            l.source === 'genesis' &&
            l.remainingQty > 0 &&
            l.openedAt >= fill.ts &&
            l.remainingQty >= l.openQty - qtyTolerance(l.openQty),
        )
        .sort(fifoOrder);
      for (const g of absorbable) {
        if (toAbsorb <= tol) break;
        const take = Math.min(g.remainingQty, toAbsorb);
        if (!(take > 0)) continue;
        g.openQty = Math.max(0, g.openQty - take);
        g.remainingQty = Math.max(0, g.remainingQty - take);
        if (g.remainingQty <= qtyTolerance(fill.qty)) g.remainingQty = 0;
        touched.add(g.id);
        toAbsorb -= take;
        warnings.push(
          `opening fill ${fill.id} absorbed ${take} from genesis lot ${g.id} seeded at ${g.openedAt} (reconcile ran before the fill was visible upstream)`,
        );
      }
    }

    const id = args.newId();
    lots.push({
      id,
      side: opening,
      marginMode: mode,
      openedAt: fill.ts,
      openQty: remaining,
      remainingQty: remaining,
      entryPrice: fill.price,
      entryFee: prorate(fill.fee, remaining, fill.qty),
      feeCurrency: fill.feeCurrency,
      source: fill.source,
      isNew: true,
      orderId: fill.orderId,
      templateId: fill.templateId ?? null,
      openFillId: fill.id,
      simulated: fill.simulated,
    });
  }

  return {
    lots: lots.filter((l) => l.isNew || touched.has(l.id)),
    closes,
    warnings,
    reclaimed: reconciled
      .filter((c) => reclaimedIds.has(c.id))
      .map((c) => ({ closeId: c.id, remainingQty: c.qty })),
  };
}

export function reconcileAgainstSnapshot(args: {
  openLots: ProjectionLot[];
  snapshotQty: number;
  at: number;
  newId: () => string;
  label: string;
  side: 'long' | 'short';
  marginMode: MarginMode;
  simulated: boolean;
}): ProjectionResult {
  const lots: ProjectionLot[] = args.openLots.map((l) => ({ ...l }));
  const touched = new Set<string>();
  const closes: ProjectionClose[] = [];
  const warnings: string[] = [];

  const ledgerQty = lots.reduce((n, l) => n + l.remainingQty, 0);
  const tol = qtyTolerance(Math.max(args.snapshotQty, ledgerQty));
  const diff = ledgerQty - args.snapshotQty;

  if (Math.abs(diff) <= tol) return { lots: [], closes: [], warnings: [] };

  if (diff > 0) {
    let remaining = diff;
    const writeOffOrder = (a: ProjectionLot, b: ProjectionLot): number => {
      const ga = a.source === 'genesis' ? 0 : 1;
      const gb = b.source === 'genesis' ? 0 : 1;
      return ga - gb || fifoOrder(a, b);
    };
    for (const lot of lots
      .filter((l) => l.remainingQty > 0)
      .sort(writeOffOrder)) {
      if (remaining <= tol) break;
      const take = Math.min(lot.remainingQty, remaining);
      lot.remainingQty -= take;
      if (lot.remainingQty <= qtyTolerance(lot.openQty)) lot.remainingQty = 0;
      touched.add(lot.id);
      remaining -= take;
      closes.push({
        lotId: lot.id,
        closeFillId: null,
        closeKind: 'reconcile',
        qty: take,
        closePrice: null,
        fee: 0,
        feeCurrency: null,
        realizedPnlUsd: null,
        feeUsd: null,
        pnlBasis: 'unknown',
        closedAt: args.at,
        side: lot.side,
        simulated: lot.simulated ?? args.simulated,
      });
    }
    warnings.push(
      `[reconcile] ${args.label} ledger ${ledgerQty} > snapshot ${args.snapshotQty}; force-closed ${diff - remaining} as pnl_basis=unknown`,
    );
  } else {
    const shortfall = -diff;
    const id = args.newId();
    lots.push({
      id,
      side: args.side,
      marginMode: args.marginMode,
      openedAt: args.at,
      openQty: shortfall,
      remainingQty: shortfall,
      entryPrice: null,
      entryFee: 0,
      feeCurrency: null,
      source: 'genesis',
      isNew: true,
      orderId: null,
      templateId: null,
      openFillId: null,
      simulated: args.simulated,
    });
    warnings.push(
      `[reconcile] ${args.label} ledger ${ledgerQty} < snapshot ${args.snapshotQty}; seeded genesis lot ${id} qty=${shortfall} (cost basis unknown)`,
    );
  }

  return {
    lots: lots.filter((l) => l.isNew || touched.has(l.id)),
    closes,
    warnings,
  };
}

const FILL_BATCH_SIZE = 500;

const MAX_BATCHES = 20;

export const LOT_LOCK_TTL_MS = 60_000;

export function lotLockKey(accountId: string): string {
  return `lock:position-lots:${accountId}`;
}

export interface LotProjectionOutcome {
  consumed: number;
  lotsOpened: number;
  closesRecorded: number;
  reconciled: number;
  caughtUp: boolean;
  skipped?: boolean;
}

type AccountRow = typeof exchangeAccounts.$inferSelect;
type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

function refOf(
  exchange: AccountRow['exchange'],
  marketType: MarketType,
  symbol: string,
): InstrumentRef {
  return { exchange, marketType, symbol };
}

function num(v: string | null): number {
  const n = Number(v ?? '');
  return Number.isFinite(n) ? n : 0;
}

function toProjectionLot(row: typeof positionLots.$inferSelect): ProjectionLot {
  return {
    id: row.id,
    side: row.side,
    marginMode: row.marginMode,
    openedAt: row.openedAt.getTime(),
    openQty: num(row.openQty),
    remainingQty: num(row.remainingQty),
    entryPrice: row.entryPrice === null ? null : num(row.entryPrice),
    entryFee: num(row.entryFee),
    feeCurrency: row.feeCurrency,
    source: row.source,
    simulated: row.simulated,
  };
}

function coinColumns(coin: CoinPnl | undefined): {
  realizedPnlCcy: string | null;
  pnlCcy: string | null;
  pnlUsdRate: string | null;
} {
  return coin
    ? {
        realizedPnlCcy: dec(coin.pnl, 12),
        pnlCcy: coin.currency,
        pnlUsdRate: dec(coin.usdRate),
      }
    : { realizedPnlCcy: null, pnlCcy: null, pnlUsdRate: null };
}

function dec(n: number, dp = 12): string {
  if (!Number.isFinite(n)) return '0';
  return formatDecimal(n, dp);
}

async function applyProjection(
  tx: DbTx,
  ctx: {
    userId: string;
    accountId: string;
    exchange: AccountRow['exchange'];
    marketType: MarketType;
    symbol: string;
    simulated: boolean;
  },
  result: ProjectionResult,
): Promise<{ opened: number; closed: number }> {
  const newLots = result.lots.filter((l) => l.isNew);
  const newLotClosedAt = new Map<string, number>();
  for (const c of result.closes) {
    newLotClosedAt.set(
      c.lotId,
      Math.max(newLotClosedAt.get(c.lotId) ?? 0, c.closedAt),
    );
  }
  if (newLots.length) {
    await tx
      .insert(positionLots)
      .values(
        newLots.map((l) => ({
          id: l.id,
          userId: ctx.userId,
          exchangeAccountId: ctx.accountId,
          exchange: ctx.exchange,
          marketType: ctx.marketType,
          symbol: ctx.symbol,
          side: l.side,
          marginMode: l.marginMode,
          simulated: l.simulated ?? ctx.simulated,
          source: l.source,
          openQty: dec(l.openQty, QTY_DP),
          remainingQty: dec(l.remainingQty, QTY_DP),
          entryPrice: l.entryPrice === null ? null : dec(l.entryPrice),
          entryFee: dec(l.entryFee),
          feeCurrency: l.feeCurrency,
          openFillId: l.openFillId ?? null,
          orderId: l.orderId ?? null,
          templateId: l.templateId ?? null,
          openedAt: new Date(l.openedAt),
          closedAt:
            l.remainingQty > 0
              ? null
              : new Date(newLotClosedAt.get(l.id) ?? l.openedAt),
        })),
      )
      .onConflictDoNothing();
  }

  for (const lot of result.lots.filter((l) => !l.isNew)) {
    const at = newLotClosedAt.get(lot.id);
    if (lot.source === 'genesis' && !(lot.openQty > 0)) {
      await tx.delete(positionLots).where(eq(positionLots.id, lot.id));
      continue;
    }
    await tx
      .update(positionLots)
      .set({
        openQty: dec(lot.openQty, QTY_DP),
        remainingQty: dec(lot.remainingQty, QTY_DP),
        closedAt: lot.remainingQty > 0 ? null : new Date(at ?? Date.now()),
      })
      .where(eq(positionLots.id, lot.id));
  }

  if (result.closes.length) {
    await tx
      .insert(positionLotCloses)
      .values(
        result.closes.map((c) => ({
          lotId: c.lotId,
          userId: ctx.userId,
          exchangeAccountId: ctx.accountId,
          exchange: ctx.exchange,
          marketType: ctx.marketType,
          symbol: ctx.symbol,
          side: c.side,
          simulated: c.simulated,
          closeFillId: c.closeFillId,
          closeKind: c.closeKind ?? 'fill',
          settlementId: c.settlementId ?? null,
          closeOrderId: c.closeOrderId ?? null,
          qty: dec(c.qty, QTY_DP),
          closePrice: c.closePrice === null ? null : dec(c.closePrice),
          fee: dec(c.fee),
          feeCurrency: c.feeCurrency,
          realizedPnlUsd:
            c.realizedPnlUsd === null ? null : dec(c.realizedPnlUsd, 8),
          feeUsd: c.feeUsd === null ? null : dec(c.feeUsd, 8),
          ...coinColumns(c.coin),
          pnlBasis: c.pnlBasis,
          closedAt: new Date(c.closedAt),
          closeGroupKey: closeGroupKeySql({
            closeOrderId: c.closeOrderId ?? null,
            exchangeAccountId: ctx.accountId,
            settlementId: c.settlementId ?? null,
            closeFillId: c.closeFillId,
            symbol: ctx.symbol,
            side: c.side,
            closedAtMs: c.closedAt,
          }),
        })),
      )
      .onConflictDoNothing();
  }

  for (const r of result.reclaimed ?? []) {
    if (r.remainingQty <= qtyTolerance(0)) {
      await tx
        .delete(positionLotCloses)
        .where(
          and(
            eq(positionLotCloses.id, r.closeId),
            eq(positionLotCloses.closeKind, 'reconcile'),
          ),
        );
    } else {
      await tx
        .update(positionLotCloses)
        .set({ qty: dec(r.remainingQty, QTY_DP) })
        .where(
          and(
            eq(positionLotCloses.id, r.closeId),
            eq(positionLotCloses.closeKind, 'reconcile'),
          ),
        );
    }
  }

  for (const w of result.warnings) {
    console.warn(
      `[audit] position-lots account=${ctx.accountId} symbol=${ctx.symbol} ${w}`,
    );
  }

  return { opened: newLots.length, closed: result.closes.length };
}

async function loadOpenLots(
  tx: DbTx,
  accountId: string,
  symbol: string,
): Promise<ProjectionLot[]> {
  const rows = await tx
    .select()
    .from(positionLots)
    .where(
      and(
        eq(positionLots.exchangeAccountId, accountId),
        eq(positionLots.symbol, symbol),
        gt(sql`${positionLots.remainingQty}::numeric`, 0),
      ),
    )
    .orderBy(asc(positionLots.openedAt), asc(positionLots.id));
  return rows.map(toProjectionLot);
}

async function loadReconciledCloses(
  tx: DbTx,
  accountId: string,
  symbol: string,
  since: Date,
): Promise<ReconciledClose[]> {
  const rows = await tx
    .select({
      id: positionLotCloses.id,
      lotId: positionLotCloses.lotId,
      side: positionLotCloses.side,
      qty: positionLotCloses.qty,
      closedAt: positionLotCloses.closedAt,
      simulated: positionLotCloses.simulated,
      marginMode: positionLots.marginMode,
      lotOpenedAt: positionLots.openedAt,
      lotOpenQty: positionLots.openQty,
      lotEntryPrice: positionLots.entryPrice,
      lotEntryFee: positionLots.entryFee,
      lotFeeCurrency: positionLots.feeCurrency,
    })
    .from(positionLotCloses)
    .innerJoin(positionLots, eq(positionLots.id, positionLotCloses.lotId))
    .where(
      and(
        eq(positionLotCloses.exchangeAccountId, accountId),
        eq(positionLotCloses.symbol, symbol),
        eq(positionLotCloses.closeKind, 'reconcile'),
        gte(positionLotCloses.closedAt, since),
      ),
    );
  return rows.map(toReconciledClose);
}

function toReconciledClose(r: {
  id: string;
  lotId: string;
  side: 'long' | 'short';
  qty: string;
  closedAt: Date;
  simulated: boolean;
  marginMode: MarginMode;
  lotOpenedAt: Date;
  lotOpenQty: string;
  lotEntryPrice: string | null;
  lotEntryFee: string;
  lotFeeCurrency: string | null;
}): ReconciledClose {
  return {
    id: r.id,
    lotId: r.lotId,
    side: r.side,
    marginMode: r.marginMode,
    qty: num(r.qty),
    closedAt: r.closedAt.getTime(),
    lotOpenedAt: r.lotOpenedAt.getTime(),
    lotOpenQty: num(r.lotOpenQty),
    lotEntryPrice: r.lotEntryPrice === null ? null : num(r.lotEntryPrice),
    lotEntryFee: num(r.lotEntryFee),
    lotFeeCurrency: r.lotFeeCurrency,
    simulated: r.simulated,
  };
}

function snapshotMarginModes(
  snapshots: readonly { qty: number; marginMode: MarginMode }[],
): Set<MarginMode> {
  return new Set(snapshots.filter((s) => s.qty > 0).map((s) => s.marginMode));
}

export function hedgedFor(
  accountPositionMode: 'one_way' | 'hedge' | null | undefined,
  snapshots: readonly {
    side: 'long' | 'short';
    qty: number;
    marginMode: MarginMode;
  }[],
): boolean {
  if (accountPositionMode === 'hedge') return true;
  if (accountPositionMode === 'one_way') return false;
  return isHedged(snapshots);
}

async function consumeBatch(account: AccountRow): Promise<{
  consumed: number;
  opened: number;
  closed: number;
  latestFillTs: Map<string, number>;
}> {
  return db.transaction(async (tx) => {
    const [fresh] = await tx
      .select({
        ts: exchangeAccounts.lotsCursorTs,
        fillId: exchangeAccounts.lotsCursorFillId,
        positionMode: exchangeAccounts.perpPositionMode,
      })
      .from(exchangeAccounts)
      .where(eq(exchangeAccounts.id, account.id));
    const cursorTs = fresh?.ts ?? null;
    const cursorId = fresh?.fillId ?? null;
    const positionMode = fresh?.positionMode ?? account.perpPositionMode;

    const after =
      cursorTs && cursorId
        ? or(
            gt(fills.ts, cursorTs),
            and(eq(fills.ts, cursorTs), gt(fills.id, cursorId)),
          )
        : undefined;

    const batch = await tx
      .select({
        id: fills.id,
        ts: fills.ts,
        side: fills.side,
        symbol: fills.symbol,
        marketType: fills.marketType,
        quantity: fills.quantity,
        price: fills.price,
        fee: fills.fee,
        feeCurrency: fills.feeCurrency,
        orderId: fills.orderId,
        source: fills.source,
        reduceOnly: fills.reduceOnly,
        marginMode: fills.marginMode,
        simulated: fills.simulated,
        indexPrice: fills.indexPrice,
      })
      .from(fills)
      .where(
        and(eq(fills.exchangeAccountId, account.id), ...(after ? [after] : [])),
      )
      .orderBy(asc(fills.ts), asc(fills.id))
      .limit(FILL_BATCH_SIZE);

    if (batch.length === 0) {
      return { consumed: 0, opened: 0, closed: 0, latestFillTs: new Map() };
    }
    const latestFillTs = new Map<string, number>();
    for (const f of batch) {
      const key = `${f.marketType}:${f.symbol}`;
      latestFillTs.set(
        key,
        Math.max(latestFillTs.get(key) ?? 0, f.ts.getTime()),
      );
    }

    const orderIds = [
      ...new Set(batch.map((f) => f.orderId).filter((v): v is string => !!v)),
    ];
    const templateByOrder = new Map<string, string | null>(
      orderIds.length
        ? (
            await tx
              .select({
                id: schema.orders.id,
                templateId: schema.orders.templateId,
              })
              .from(schema.orders)
              .where(inArray(schema.orders.id, orderIds))
          ).map((o) => [o.id, o.templateId])
        : [],
    );

    let opened = 0;
    let closed = 0;
    const bySymbol = new Map<string, typeof batch>();
    for (const f of batch) {
      const list = bySymbol.get(f.symbol) ?? [];
      list.push(f);
      bySymbol.set(f.symbol, list);
    }

    for (const [symbol, group] of bySymbol) {
      const first = group[0];
      if (!first) continue;
      const marketType = first.marketType;
      const openLots = await loadOpenLots(tx, account.id, symbol);
      const snapshots = await loadSnapshots(tx, account.id, marketType, symbol);
      const usdQuoted = isUsdQuoted(
        refOf(account.exchange, marketType, symbol),
      );
      const reconciledCloses = await loadReconciledCloses(
        tx,
        account.id,
        symbol,
        first.ts,
      );
      const result = projectFills({
        openLots,
        batch: group.map((f) => ({
          id: f.id,
          ts: f.ts.getTime(),
          side: f.side,
          qty: num(f.quantity),
          price: num(f.price),
          fee: num(f.fee),
          feeCurrency: f.feeCurrency,
          orderId: f.orderId,
          templateId: f.orderId
            ? (templateByOrder.get(f.orderId) ?? null)
            : null,
          source: f.source,
          reduceOnly: f.reduceOnly,
          marginMode: f.marginMode,
          simulated: f.simulated,
          indexPrice: f.indexPrice === null ? null : num(f.indexPrice),
        })),
        usdQuoted,
        coinCurrency: coinPremiumCurrency(marketType, symbol, usdQuoted),
        newId: () => crypto.randomUUID(),
        hedged: hedgedFor(
          marketType === 'perp' ? positionMode : null,
          snapshots,
        ),
        snapshotMarginModes: snapshotMarginModes(snapshots),
        reconciledCloses,
      });
      const applied = await applyProjection(
        tx,
        {
          userId: account.userId,
          accountId: account.id,
          exchange: account.exchange,
          marketType,
          symbol,
          simulated: account.simulated,
        },
        result,
      );
      opened += applied.opened;
      closed += applied.closed;
    }

    const last = batch[batch.length - 1];
    if (last) {
      await tx
        .update(exchangeAccounts)
        .set({ lotsCursorTs: last.ts, lotsCursorFillId: last.id })
        .where(eq(exchangeAccounts.id, account.id));
    }
    return { consumed: batch.length, opened, closed, latestFillTs };
  });
}

export function isHedged(
  snapshots: readonly {
    side: 'long' | 'short';
    qty: number;
    marginMode: MarginMode;
  }[],
): boolean {
  const tol = 1e-12;
  return MARGIN_MODE_ORDER.some(
    (mode) =>
      snapshots.some(
        (s) => s.marginMode === mode && s.side === 'long' && s.qty > tol,
      ) &&
      snapshots.some(
        (s) => s.marginMode === mode && s.side === 'short' && s.qty > tol,
      ),
  );
}

async function snapshotsRebuilt(
  tx: DbTx,
  accountId: string,
): Promise<Record<'perp' | 'option', boolean>> {
  const [row] = await tx
    .select({
      perpsSyncedAt: exchangeAccounts.perpsSyncedAt,
      perpsPositionsSyncedAt: exchangeAccounts.perpsPositionsSyncedAt,
      optionsSyncedAt: exchangeAccounts.optionsSyncedAt,
    })
    .from(exchangeAccounts)
    .where(eq(exchangeAccounts.id, accountId));
  return {
    perp: Boolean(row?.perpsPositionsSyncedAt ?? row?.perpsSyncedAt),
    option: Boolean(row?.optionsSyncedAt),
  };
}

async function loadSnapshots(
  tx: DbTx,
  accountId: string,
  marketType: MarketType,
  symbol?: string,
): Promise<
  {
    symbol: string;
    side: 'long' | 'short';
    qty: number;
    marginMode: MarginMode;
  }[]
> {
  if (marketType === 'perp') {
    const rows = await tx
      .select()
      .from(perpPositions)
      .where(
        and(
          eq(perpPositions.exchangeAccountId, accountId),
          ...(symbol ? [eq(perpPositions.symbol, symbol)] : []),
        ),
      );
    return rows.map((r) => ({
      symbol: r.symbol,
      side: r.side,
      qty: Number((r.data as Position).quantity) || 0,
      marginMode: r.marginMode,
    }));
  }
  if (marketType === 'option') {
    const rows = await tx
      .select()
      .from(optionPositions)
      .where(
        and(
          eq(optionPositions.exchangeAccountId, accountId),
          ...(symbol ? [eq(optionPositions.symbol, symbol)] : []),
        ),
      );
    return rows.map((r) => ({
      symbol: r.symbol,
      side: r.side,
      qty: Number((r.data as Position).quantity) || 0,
      marginMode: 'cross' as const,
    }));
  }
  return [];
}

const INFLIGHT_GRACE_MS = 30_000;

export async function unsettledFillQty(
  accountId: string,
  marketType: MarketType,
  symbol: string,
): Promise<number> {
  const map = await unsettledFillQtyBySymbol(db, accountId);
  return map.get(`${marketType}:${symbol}`) ?? 0;
}

async function unsettledFillQtyBySymbol(
  tx: DbTx | typeof db,
  accountId: string,
): Promise<Map<string, number>> {
  const cutoff = new Date(Date.now() - INFLIGHT_GRACE_MS);
  const recent = await tx
    .select({
      id: orders.id,
      symbol: orders.symbol,
      marketType: orders.marketType,
      filledQuantity: orders.filledQuantity,
    })
    .from(orders)
    .where(
      and(
        eq(orders.exchangeAccountId, accountId),
        gt(orders.updatedAt, cutoff),
        gt(sql`${orders.filledQuantity}::numeric`, 0),
      ),
    );
  const residuals = new Map<string, number>();
  if (!recent.length) return residuals;

  const captured = new Map<string, number>();
  const fillRows = await tx
    .select({ orderId: fills.orderId, quantity: fills.quantity })
    .from(fills)
    .where(
      and(
        eq(fills.exchangeAccountId, accountId),
        inArray(
          fills.orderId,
          recent.map((o) => o.id),
        ),
      ),
    );
  for (const f of fillRows) {
    if (!f.orderId) continue;
    captured.set(
      f.orderId,
      (captured.get(f.orderId) ?? 0) + (Number(f.quantity) || 0),
    );
  }

  for (const o of recent) {
    const filled = Number(o.filledQuantity) || 0;
    const residual = Math.max(0, filled - (captured.get(o.id) ?? 0));
    if (residual <= qtyTolerance(filled)) continue;
    const key = `${o.marketType}:${o.symbol}`;
    residuals.set(key, (residuals.get(key) ?? 0) + residual);
  }
  return residuals;
}

async function reconcileAccount(
  account: AccountRow,
  staleSnapshotKeys: ReadonlySet<string> = new Set(),
): Promise<number> {
  return db.transaction(async (tx) => {
    let changed = 0;
    const unsettled = await unsettledFillQtyBySymbol(tx, account.id);
    const rebuilt = await snapshotsRebuilt(tx, account.id);
    for (const marketType of ['perp', 'option'] as const) {
      const lotRows = await tx
        .select()
        .from(positionLots)
        .where(
          and(
            eq(positionLots.exchangeAccountId, account.id),
            eq(positionLots.marketType, marketType),
            gt(sql`${positionLots.remainingQty}::numeric`, 0),
          ),
        );
      if (!rebuilt[marketType]) {
        if (lotRows.length > 0) {
          console.warn(
            `[audit] position-lots account=${account.id} [reconcile] skipped ${marketType}: snapshot not rebuilt since mirrors were dropped`,
          );
        }
        continue;
      }
      const snapshots = await loadSnapshots(tx, account.id, marketType);

      const keys = new Map<
        string,
        { symbol: string; side: 'long' | 'short'; marginMode: MarginMode }
      >();
      for (const s of snapshots) {
        keys.set(`${s.symbol}:${s.side}:${s.marginMode}`, {
          symbol: s.symbol,
          side: s.side,
          marginMode: s.marginMode,
        });
      }
      for (const l of lotRows) {
        keys.set(`${l.symbol}:${l.side}:${l.marginMode}`, {
          symbol: l.symbol,
          side: l.side,
          marginMode: l.marginMode,
        });
      }

      for (const { symbol, side, marginMode } of keys.values()) {
        if (staleSnapshotKeys.has(`${marketType}:${symbol}`)) {
          console.warn(
            `[audit] position-lots account=${account.id} symbol=${symbol} [reconcile] skipped ${marketType}/${symbol}/${side}: fill consumed this round postdates the position snapshot`,
          );
          continue;
        }
        if (marketType === 'option') {
          if (withinSettlementGrace(symbol, Date.now())) {
            const settledRow = await tx
              .select({ id: optionSettlements.id })
              .from(optionSettlements)
              .where(
                and(
                  eq(optionSettlements.exchangeAccountId, account.id),
                  eq(optionSettlements.symbol, symbol),
                ),
              )
              .limit(1);
            if (settledRow.length === 0) {
              console.warn(
                `[audit] position-lots account=${account.id} symbol=${symbol} [reconcile] holding ${marketType}/${symbol}/${side}: expired, awaiting settlement record`,
              );
              continue;
            }
          }
        }
        const inFlight = unsettled.get(`${marketType}:${symbol}`) ?? 0;
        if (inFlight > 0) {
          console.warn(
            `[audit] position-lots account=${account.id} symbol=${symbol} [reconcile] skipped ${marketType}/${symbol}/${side}: ${inFlight} filled qty not yet captured in fills`,
          );
          continue;
        }
        const snapshotQty = snapshots
          .filter(
            (s) =>
              s.symbol === symbol &&
              s.side === side &&
              s.marginMode === marginMode,
          )
          .reduce((n, s) => n + s.qty, 0);
        const openLots = lotRows
          .filter(
            (l) =>
              l.symbol === symbol &&
              l.side === side &&
              l.marginMode === marginMode,
          )
          .map(toProjectionLot);
        const result = reconcileAgainstSnapshot({
          openLots,
          snapshotQty,
          at: Date.now(),
          newId: () => crypto.randomUUID(),
          label: `${marketType}/${symbol}/${side}/${marginMode}`,
          side,
          marginMode,
          simulated: account.simulated,
        });
        if (!result.lots.length && !result.closes.length) continue;
        changed += result.lots.length + result.closes.length;
        await applyProjection(
          tx,
          {
            userId: account.userId,
            accountId: account.id,
            exchange: account.exchange,
            marketType,
            symbol,
            simulated: account.simulated,
          },
          result,
        );
      }
    }
    return changed;
  });
}

const SETTLEMENT_GRACE_MS = 26 * 60 * 60_000;

const SETTLEMENT_BATCH = 100;

export function withinSettlementGrace(symbol: string, now: number): boolean {
  const expiry = parseOptionExpiryTs(symbol);
  if (expiry === undefined) return false;
  return now >= expiry && now < expiry + SETTLEMENT_GRACE_MS;
}

export async function applySettlementCloses(
  account: AccountRow,
  opts: {
    caughtUp?: boolean;
    now?: number;
  } = {},
): Promise<number> {
  const now = opts.now ?? Date.now();
  const pending = await db
    .select({ s: optionSettlements })
    .from(optionSettlements)
    .leftJoin(
      positionLotCloses,
      eq(positionLotCloses.settlementId, optionSettlements.id),
    )
    .where(
      and(
        eq(optionSettlements.exchangeAccountId, account.id),
        isNull(optionSettlements.lotStatus),
        isNull(positionLotCloses.id),
      ),
    )
    .orderBy(asc(optionSettlements.settledAt))
    .limit(SETTLEMENT_BATCH);
  if (pending.length === 0) return 0;

  let applied = 0;
  for (const { s } of pending) {
    const outcome = await db.transaction(async (tx) => {
      const mark = async (lotStatus: 'applied' | 'skipped') => {
        await tx
          .update(optionSettlements)
          .set({ lotStatus })
          .where(eq(optionSettlements.id, s.id));
      };
      const openLots = (await loadOpenLots(tx, account.id, s.symbol)).filter(
        (l) => !s.side || l.side === s.side,
      );
      const pnl = Number(s.pnl);
      const usdRate = Number(s.indexPrice);
      const coinSettle: CoinPnl | undefined =
        !isUsdCurrency(s.pnlCurrency) &&
        Number.isFinite(pnl) &&
        s.pnlCurrency &&
        usdRate > 0
          ? { pnl, currency: s.pnlCurrency, usdRate }
          : undefined;
      const pnlUsdValue = isUsdCurrency(s.pnlCurrency)
        ? pnl
        : coinSettle
          ? pnl * usdRate
          : Number.NaN;
      const usable = Number.isFinite(pnlUsdValue);
      const sides = new Set(openLots.map((l) => l.side));
      const ambiguous = !s.side && sides.size > 1;
      const side = ambiguous ? undefined : (s.side ?? openLots[0]?.side);
      const ledgerQty = openLots.reduce((n, l) => n + l.remainingQty, 0);
      const settledQty =
        Number(s.quantity) > 0 ? Number(s.quantity) : ledgerQty;

      if (side && ledgerQty > 0) {
        const result = closeLotsForSettlement({
          openLots,
          qty: Math.min(settledQty, ledgerQty),
          settlementId: s.id,
          settlementPrice:
            s.settlementPrice === null ? null : Number(s.settlementPrice),
          pnlUsd: usable ? pnlUsdValue : null,
          ...(coinSettle ? { coin: coinSettle } : {}),
          at: s.settledAt.getTime(),
          side,
          simulated: s.simulated,
        });
        if (result.closes.length) {
          await applyProjection(
            tx,
            {
              userId: account.userId,
              accountId: account.id,
              exchange: account.exchange,
              marketType: 'option',
              symbol: s.symbol,
              simulated: s.simulated,
            },
            result,
          );
          await mark('applied');
          return 'applied' as const;
        }
      }

      const candidates = await tx
        .select({
          id: positionLotCloses.id,
          qty: positionLotCloses.qty,
          side: positionLotCloses.side,
        })
        .from(positionLotCloses)
        .where(
          and(
            eq(positionLotCloses.exchangeAccountId, account.id),
            eq(positionLotCloses.symbol, s.symbol),
            ...(s.side ? [eq(positionLotCloses.side, s.side)] : []),
            eq(positionLotCloses.closeKind, 'reconcile'),
            isNull(positionLotCloses.settlementId),
            gte(positionLotCloses.closedAt, s.settledAt),
          ),
        );
      const candidateSides = new Set(candidates.map((c) => c.side));
      const upgradable =
        candidates.length > 0 && (Boolean(s.side) || candidateSides.size === 1);
      if (upgradable) {
        const total = candidates.reduce((n, c) => n + Number(c.qty), 0);
        for (const c of candidates) {
          await tx
            .update(positionLotCloses)
            .set({
              closeKind: 'settlement',
              settlementId: s.id,
              closeGroupKey: closeGroupKeyRefreshSql({ settlementId: s.id }),
              ...(s.settlementPrice !== null
                ? { closePrice: s.settlementPrice }
                : {}),
              ...(usable
                ? {
                    realizedPnlUsd: dec(
                      prorate(pnlUsdValue, Number(c.qty), total),
                      8,
                    ),
                    feeUsd: '0',
                    pnlBasis: 'attributed' as const,
                    ...coinColumns(
                      coinSettle && {
                        ...coinSettle,
                        pnl: prorate(coinSettle.pnl, Number(c.qty), total),
                      },
                    ),
                  }
                : {}),
            })
            .where(eq(positionLotCloses.id, c.id));
        }
        console.warn(
          `[audit] position-lots account=${account.id} symbol=${s.symbol} [settlement] upgraded ${candidates.length} reconcile close(s) to attributed (record=${s.exchangeRecordId})`,
        );
        await mark('applied');
        return 'applied' as const;
      }

      const pastGrace = s.settledAt.getTime() + SETTLEMENT_GRACE_MS <= now;
      if (opts.caughtUp && pastGrace) {
        console.warn(
          `[audit] position-lots account=${account.id} symbol=${s.symbol} [settlement] no lots to settle after grace, marked skipped (record=${s.exchangeRecordId}${ambiguous || candidateSides.size > 1 ? ', ambiguous side' : ''})`,
        );
        await mark('skipped');
        return 'skipped' as const;
      }
      if (ambiguous) {
        console.warn(
          `[audit] position-lots account=${account.id} symbol=${s.symbol} [settlement] ambiguous side, deferred record=${s.exchangeRecordId}`,
        );
      }
      return 'deferred' as const;
    });
    if (outcome === 'applied') applied += 1;
  }
  return applied;
}

export function closeLotsForSettlement(args: {
  openLots: ProjectionLot[];
  qty: number;
  settlementId: string;
  settlementPrice: number | null;
  pnlUsd: number | null;
  coin?: CoinPnl;
  at: number;
  side: 'long' | 'short';
  simulated: boolean;
}): ProjectionResult {
  const lots = args.openLots.map((l) => ({ ...l })).sort(fifoOrder);
  const closes: ProjectionClose[] = [];
  const touched = new Set<string>();
  const total = args.qty;
  let remaining = total;
  for (const lot of lots) {
    if (remaining <= qtyTolerance(total)) break;
    if (!(lot.remainingQty > 0)) continue;
    const take = Math.min(lot.remainingQty, remaining);
    lot.remainingQty -= take;
    if (lot.remainingQty <= qtyTolerance(lot.openQty)) lot.remainingQty = 0;
    touched.add(lot.id);
    remaining -= take;
    closes.push({
      lotId: lot.id,
      closeFillId: null,
      settlementId: args.settlementId,
      closeKind: 'settlement',
      qty: take,
      closePrice: args.settlementPrice,
      fee: 0,
      feeCurrency: null,
      realizedPnlUsd:
        args.pnlUsd === null ? null : prorate(args.pnlUsd, take, total),
      feeUsd: args.pnlUsd === null ? null : 0,
      pnlBasis: args.pnlUsd === null ? 'unknown' : 'attributed',
      ...(args.pnlUsd !== null && args.coin
        ? {
            coin: {
              ...args.coin,
              pnl: prorate(args.coin.pnl, take, total),
            },
          }
        : {}),
      closedAt: args.at,
      side: args.side,
      simulated: args.simulated,
    });
  }
  return { lots: lots.filter((l) => touched.has(l.id)), closes, warnings: [] };
}

export async function projectAccountLots(
  account: AccountRow,
  opts: {
    snapshotReadAt?: number;
    reconcile?: boolean;
  } = {},
): Promise<LotProjectionOutcome> {
  const empty: LotProjectionOutcome = {
    consumed: 0,
    lotsOpened: 0,
    closesRecorded: 0,
    reconciled: 0,
    caughtUp: false,
  };
  const outcome = await withLock(
    lotLockKey(account.id),
    LOT_LOCK_TTL_MS,
    async () => {
      let consumed = 0;
      let lotsOpened = 0;
      let closesRecorded = 0;
      let caughtUp = false;
      const latestFillTs = new Map<string, number>();
      await relabelClaimedOpenLots(account).catch((e) => {
        console.warn(
          `[position-lots] relabel failed account=${account.id}: ${e instanceof Error ? e.message : String(e)}`,
        );
      });
      for (let i = 0; i < MAX_BATCHES; i += 1) {
        const r = await consumeBatch(account);
        consumed += r.consumed;
        lotsOpened += r.opened;
        closesRecorded += r.closed;
        for (const [k, ts] of r.latestFillTs) {
          latestFillTs.set(k, Math.max(latestFillTs.get(k) ?? 0, ts));
        }
        if (r.consumed < FILL_BATCH_SIZE) {
          caughtUp = true;
          break;
        }
      }
      if (opts.reconcile === false) {
        return {
          consumed,
          lotsOpened,
          closesRecorded,
          caughtUp,
          reconciled: 0,
        };
      }
      await db
        .transaction((tx) =>
          reclaimMislabeledOpenLots(account, tx, {
            since: new Date(Date.now() - REATTRIBUTE_WINDOW_MS),
          }),
        )
        .catch((e) => {
          console.warn(
            `[position-lots] mislabeled lot repair failed account=${account.id}: ${e instanceof Error ? e.message : String(e)}`,
          );
        });
      await reattributeRepairedCloses(account, {
        since: new Date(Date.now() - REATTRIBUTE_WINDOW_MS),
      }).catch((e) => {
        console.warn(
          `[position-lots] reattribute failed account=${account.id}: ${e instanceof Error ? e.message : String(e)}`,
        );
      });
      const settled = await applySettlementCloses(account, {
        caughtUp,
      }).catch((e) => {
        console.warn(
          `[position-lots] settlement projection failed account=${account.id}: ${e instanceof Error ? e.message : String(e)}`,
        );
        return 0;
      });
      const staleSnapshotKeys = new Set<string>();
      if (opts.snapshotReadAt !== undefined) {
        for (const [k, ts] of latestFillTs) {
          if (ts >= opts.snapshotReadAt - POSITION_SNAPSHOT_SKEW_MS) {
            staleSnapshotKeys.add(k);
          }
        }
      }
      const reconciled = caughtUp
        ? await reconcileAccount(account, staleSnapshotKeys)
        : 0;
      return {
        consumed,
        lotsOpened,
        closesRecorded: closesRecorded + settled,
        caughtUp,
        reconciled,
      };
    },
  );
  if (!outcome.acquired) return { ...empty, skipped: true };
  return { ...empty, ...outcome.value };
}

const REATTRIBUTE_WINDOW_MS = 7 * 24 * 60 * 60_000;

const REATTRIBUTE_BATCH = 500;

export async function reattributeRepairedCloses(
  account: Pick<AccountRow, 'id' | 'exchange' | 'perpPositionMode'>,
  opts: { since?: Date; limit?: number; conn?: DbTx } = {},
): Promise<number> {
  const conn = opts.conn ?? db;
  const rows = await conn
    .select({
      closeId: positionLotCloses.id,
      closeOrderId: positionLotCloses.closeOrderId,
      qty: positionLotCloses.qty,
      marketType: positionLotCloses.marketType,
      symbol: positionLotCloses.symbol,
      fill: {
        side: fills.side,
        price: fills.price,
        qty: fills.quantity,
        fee: fills.fee,
        feeCurrency: fills.feeCurrency,
        reduceOnly: fills.reduceOnly,
        marginMode: fills.marginMode,
        orderId: fills.orderId,
        indexPrice: fills.indexPrice,
      },
      lot: {
        side: positionLots.side,
        marginMode: positionLots.marginMode,
        source: positionLots.source,
        entryPrice: positionLots.entryPrice,
        openQty: positionLots.openQty,
        entryFee: positionLots.entryFee,
        feeCurrency: positionLots.feeCurrency,
      },
    })
    .from(positionLotCloses)
    .innerJoin(fills, eq(fills.id, positionLotCloses.closeFillId))
    .innerJoin(positionLots, eq(positionLots.id, positionLotCloses.lotId))
    .where(
      and(
        eq(positionLotCloses.exchangeAccountId, account.id),
        eq(positionLotCloses.closeKind, 'fill'),
        eq(positionLotCloses.pnlBasis, 'unknown'),
        isNotNull(fills.marginMode),
        eq(fills.marginMode, positionLots.marginMode),
        ne(positionLots.source, 'genesis'),
        isNotNull(positionLots.entryPrice),
        ...(opts.since ? [gte(positionLotCloses.closedAt, opts.since)] : []),
      ),
    )
    .orderBy(asc(positionLotCloses.closedAt))
    .limit(opts.limit ?? REATTRIBUTE_BATCH);

  let changed = 0;
  for (const r of rows) {
    const qty = num(r.qty);
    const usdQuoted = isUsdQuoted(
      refOf(account.exchange, r.marketType, r.symbol),
    );
    const pnl = reattributeFillClose({
      usdQuoted,
      coinCurrency: coinPremiumCurrency(r.marketType, r.symbol, usdQuoted),
      positionMode:
        r.marketType === 'option' ? 'one_way' : account.perpPositionMode,
      qty,
      fill: {
        side: r.fill.side,
        price: num(r.fill.price),
        qty: num(r.fill.qty),
        fee: num(r.fill.fee),
        feeCurrency: r.fill.feeCurrency,
        reduceOnly: r.fill.reduceOnly,
        marginMode: r.fill.marginMode,
        indexPrice: r.fill.indexPrice === null ? null : num(r.fill.indexPrice),
      },
      lot: {
        side: r.lot.side,
        marginMode: r.lot.marginMode,
        source: r.lot.source,
        entryPrice: r.lot.entryPrice === null ? null : num(r.lot.entryPrice),
        openQty: num(r.lot.openQty),
        entryFee: num(r.lot.entryFee),
        feeCurrency: r.lot.feeCurrency,
      },
    });
    if (!pnl) continue;
    changed += 1;
    await conn
      .update(positionLotCloses)
      .set({
        realizedPnlUsd: dec(pnl.realizedPnlUsd, 8),
        feeUsd: dec(pnl.feeUsd, 8),
        ...coinColumns(pnl.coin),
        pnlBasis: 'attributed',
        closeOrderId: r.closeOrderId ?? r.fill.orderId,
        closeGroupKey: closeGroupKeyRefreshSql({
          closeOrderId: r.closeOrderId ?? r.fill.orderId,
        }),
      })
      .where(
        and(
          eq(positionLotCloses.id, r.closeId),
          eq(positionLotCloses.pnlBasis, 'unknown'),
        ),
      );
  }
  if (changed > 0) {
    console.warn(
      `[audit] position-lots account=${account.id} [reattribute] upgraded ${changed} fill close(s) to attributed after fill attribution was repaired`,
    );
  }
  return changed;
}

export async function reclaimSeededGenesis(
  account: Pick<AccountRow, 'id' | 'userId' | 'exchange'>,
  conn: DbTx,
): Promise<{ genesisLots: number; reclaimedQty: number }> {
  const rows = await conn
    .select({
      closeId: positionLotCloses.id,
      closeQty: positionLotCloses.qty,
      closeFee: positionLotCloses.fee,
      lotId: positionLots.id,
      lotOpenQty: positionLots.openQty,
      side: positionLots.side,
      marginMode: positionLots.marginMode,
      marketType: positionLots.marketType,
      symbol: positionLots.symbol,
      simulated: positionLots.simulated,
      fill: {
        id: fills.id,
        ts: fills.ts,
        side: fills.side,
        quantity: fills.quantity,
        price: fills.price,
        fee: fills.fee,
        feeCurrency: fills.feeCurrency,
        orderId: fills.orderId,
        source: fills.source,
        reduceOnly: fills.reduceOnly,
        marginMode: fills.marginMode,
        simulated: fills.simulated,
      },
    })
    .from(positionLotCloses)
    .innerJoin(positionLots, eq(positionLots.id, positionLotCloses.lotId))
    .innerJoin(fills, eq(fills.id, positionLotCloses.closeFillId))
    .where(
      and(
        eq(positionLotCloses.exchangeAccountId, account.id),
        eq(positionLots.source, 'genesis'),
        eq(positionLotCloses.closeKind, 'fill'),
        eq(positionLots.openedAt, positionLotCloses.closedAt),
      ),
    )
    .orderBy(asc(positionLotCloses.closedAt), asc(positionLotCloses.id));

  let genesisLots = 0;
  let reclaimedQty = 0;
  for (const g of rows) {
    const qty = num(g.closeQty);
    const fill: ProjectionFill = {
      id: g.fill.id,
      ts: g.fill.ts.getTime(),
      side: g.fill.side,
      qty: num(g.fill.quantity),
      price: num(g.fill.price),
      fee: num(g.fill.fee),
      feeCurrency: g.fill.feeCurrency,
      orderId: g.fill.orderId,
      source: g.fill.source,
      reduceOnly: g.fill.reduceOnly,
      marginMode: g.fill.marginMode,
      simulated: g.fill.simulated,
    };
    const candidates = await loadReconciledCloses(
      conn,
      account.id,
      g.symbol,
      g.fill.ts,
    );
    const r = reclaimReconciledCloses({
      fill,
      closing: g.side,
      mode: g.marginMode,
      remaining: qty,
      candidates,
      usdQuoted: isUsdQuoted(refOf(account.exchange, g.marketType, g.symbol)),
      ambiguous: g.fill.marginMode === null,
    });
    const taken = qty - r.remaining;
    if (!(taken > qtyTolerance(qty))) continue;
    await applyProjection(
      conn,
      {
        userId: account.userId,
        accountId: account.id,
        exchange: account.exchange,
        marketType: g.marketType,
        symbol: g.symbol,
        simulated: g.simulated,
      },
      {
        lots: [],
        closes: r.closes,
        warnings: [
          `[backfill-769] genesis lot ${g.lotId} reclaimed ${taken} from reconcile close(s) ${r.touched.map((c) => c.id).join(',')}`,
        ],
        reclaimed: r.touched.map((c) => ({
          closeId: c.id,
          remainingQty: c.qty,
        })),
      },
    );
    if (r.remaining <= qtyTolerance(qty)) {
      await conn
        .delete(positionLotCloses)
        .where(eq(positionLotCloses.id, g.closeId));
      await conn.delete(positionLots).where(eq(positionLots.id, g.lotId));
    } else {
      await conn
        .update(positionLotCloses)
        .set({
          qty: dec(r.remaining, QTY_DP),
          fee: dec(prorate(num(g.closeFee), r.remaining, qty)),
        })
        .where(eq(positionLotCloses.id, g.closeId));
      await conn
        .update(positionLots)
        .set({ openQty: dec(num(g.lotOpenQty) - taken, QTY_DP) })
        .where(eq(positionLots.id, g.lotId));
    }
    genesisLots += 1;
    reclaimedQty += taken;
  }
  return { genesisLots, reclaimedQty };
}

const LATE_FILL_RECLAIM_WINDOW_MS = 15 * 60_000;

function toProjectionFill(f: {
  id: string;
  ts: Date;
  side: 'buy' | 'sell';
  quantity: string;
  price: string;
  fee: string;
  feeCurrency: string | null;
  orderId: string | null;
  source: 'hoko' | 'external';
  reduceOnly: boolean | null;
  marginMode: MarginMode | null;
  simulated: boolean;
}): ProjectionFill {
  return {
    id: f.id,
    ts: f.ts.getTime(),
    side: f.side,
    qty: num(f.quantity),
    price: num(f.price),
    fee: num(f.fee),
    feeCurrency: f.feeCurrency,
    orderId: f.orderId,
    source: f.source,
    reduceOnly: f.reduceOnly,
    marginMode: f.marginMode,
    simulated: f.simulated,
  };
}

const projectionFillColumns = {
  id: fills.id,
  ts: fills.ts,
  side: fills.side,
  quantity: fills.quantity,
  price: fills.price,
  fee: fills.fee,
  feeCurrency: fills.feeCurrency,
  orderId: fills.orderId,
  source: fills.source,
  reduceOnly: fills.reduceOnly,
  marginMode: fills.marginMode,
  simulated: fills.simulated,
};

async function bothModesSeen(
  conn: DbTx,
  accountId: string,
  symbol: string,
): Promise<boolean> {
  const rows = await conn
    .selectDistinct({ mode: positionLots.marginMode })
    .from(positionLots)
    .where(
      and(
        eq(positionLots.exchangeAccountId, accountId),
        eq(positionLots.symbol, symbol),
      ),
    );
  return rows.length > 1;
}

async function lateFillCandidates(
  conn: DbTx,
  accountId: string,
  symbol: string,
  fillTs: number,
  until: number = fillTs + LATE_FILL_RECLAIM_WINDOW_MS,
): Promise<ReconciledClose[]> {
  const all = await loadReconciledCloses(
    conn,
    accountId,
    symbol,
    new Date(fillTs),
  );
  return all.filter((c) => c.closedAt <= until && c.lotOpenedAt <= fillTs);
}

async function nextStoredFillTs(
  conn: DbTx,
  accountId: string,
  symbol: string,
  fillTs: number,
  exclude: string[],
): Promise<number | undefined> {
  const [row] = await conn
    .select({ ts: fills.ts })
    .from(fills)
    .where(
      and(
        eq(fills.exchangeAccountId, accountId),
        eq(fills.symbol, symbol),
        gt(fills.ts, new Date(fillTs)),
        ...(exclude.length
          ? [sql`${fills.id} <> all(${sql.param(exclude)}::uuid[])`]
          : []),
      ),
    )
    .orderBy(asc(fills.ts))
    .limit(1);
  return row?.ts.getTime();
}

const RECOVERED_FILL_MAX_WINDOW_MS = 7 * 24 * 60 * 60_000;

export async function reclaimPhantomOppositeLots(
  account: Pick<AccountRow, 'id' | 'userId' | 'exchange' | 'perpPositionMode'>,
  conn: DbTx,
): Promise<{ lots: number; reclaimedQty: number; skipped?: string }> {
  if (account.perpPositionMode !== 'one_way') {
    return {
      lots: 0,
      reclaimedQty: 0,
      skipped: `position mode ${account.perpPositionMode ?? 'unknown'}, not one_way`,
    };
  }
  const rows = await conn
    .select({
      lotId: positionLots.id,
      side: positionLots.side,
      marginMode: positionLots.marginMode,
      symbol: positionLots.symbol,
      simulated: positionLots.simulated,
      openQty: positionLots.openQty,
      fill: projectionFillColumns,
    })
    .from(positionLots)
    .innerJoin(fills, eq(fills.id, positionLots.openFillId))
    .where(
      and(
        eq(positionLots.exchangeAccountId, account.id),
        eq(positionLots.marketType, 'perp'),
        ne(positionLots.source, 'genesis'),
        sql`${positionLots.remainingQty}::numeric = 0`,
      ),
    )
    .orderBy(asc(positionLots.openedAt), asc(positionLots.id));

  let lots = 0;
  let reclaimedQty = 0;
  for (const lot of rows) {
    const own = await conn
      .select({
        id: positionLotCloses.id,
        kind: positionLotCloses.closeKind,
        qty: positionLotCloses.qty,
        fee: positionLotCloses.fee,
      })
      .from(positionLotCloses)
      .where(eq(positionLotCloses.lotId, lot.lotId))
      .orderBy(asc(positionLotCloses.closedAt), asc(positionLotCloses.id));
    const openQty = num(lot.openQty);
    const ownQty = own.reduce((s, c) => s + num(c.qty), 0);
    if (
      !own.length ||
      own.some((c) => c.kind !== 'reconcile') ||
      Math.abs(ownQty - openQty) > qtyTolerance(openQty)
    ) {
      continue;
    }
    const fill = toProjectionFill(lot.fill);
    const closing = lot.side === 'long' ? 'short' : 'long';
    const r = reclaimReconciledCloses({
      fill,
      closing,
      mode: lot.marginMode,
      remaining: openQty,
      candidates: await lateFillCandidates(
        conn,
        account.id,
        lot.symbol,
        fill.ts,
      ),
      usdQuoted: isUsdQuoted(refOf(account.exchange, 'perp', lot.symbol)),
      ambiguous:
        fill.marginMode === null &&
        (await bothModesSeen(conn, account.id, lot.symbol)),
    });
    const taken = openQty - r.remaining;
    if (!(taken > qtyTolerance(openQty))) continue;
    await applyProjection(
      conn,
      {
        userId: account.userId,
        accountId: account.id,
        exchange: account.exchange,
        marketType: 'perp',
        symbol: lot.symbol,
        simulated: lot.simulated,
      },
      {
        lots: [],
        closes: r.closes,
        warnings: [
          `[backfill-late-fill] phantom ${lot.side} lot ${lot.lotId} (fill ${fill.id}) reclaimed ${taken} from reconcile close(s) ${r.touched.map((c) => c.id).join(',')}`,
        ],
        reclaimed: r.touched.map((c) => ({
          closeId: c.id,
          remainingQty: c.qty,
        })),
      },
    );
    if (r.remaining <= qtyTolerance(openQty)) {
      await conn
        .delete(positionLotCloses)
        .where(eq(positionLotCloses.lotId, lot.lotId));
      await conn.delete(positionLots).where(eq(positionLots.id, lot.lotId));
    } else {
      let left = taken;
      for (const c of own) {
        if (left <= qtyTolerance(openQty)) break;
        const q = num(c.qty);
        const cut = Math.min(q, left);
        left -= cut;
        if (q - cut <= qtyTolerance(openQty)) {
          await conn
            .delete(positionLotCloses)
            .where(eq(positionLotCloses.id, c.id));
        } else {
          await conn
            .update(positionLotCloses)
            .set({
              qty: dec(q - cut, QTY_DP),
              fee: dec(prorate(num(c.fee), q - cut, q)),
            })
            .where(eq(positionLotCloses.id, c.id));
        }
      }
      await conn
        .update(positionLots)
        .set({ openQty: dec(r.remaining, QTY_DP) })
        .where(eq(positionLots.id, lot.lotId));
    }
    lots += 1;
    reclaimedQty += taken;
  }
  return { lots, reclaimedQty };
}

export async function undoInvertedLateFillReclaims(
  account: Pick<AccountRow, 'id' | 'userId' | 'exchange'>,
  conn: DbTx,
): Promise<{
  lotsRestored: number;
  phantomLotsDeleted: number;
  releasedFillIds: string[];
  skipped: string[];
}> {
  const bad = await conn
    .select({
      closeId: positionLotCloses.id,
      qty: positionLotCloses.qty,
      closeFillId: positionLotCloses.closeFillId,
      lotId: positionLots.id,
      lotSide: positionLots.side,
      lotMode: positionLots.marginMode,
      lotOpenFillId: positionLots.openFillId,
      symbol: positionLots.symbol,
    })
    .from(positionLotCloses)
    .innerJoin(positionLots, eq(positionLots.id, positionLotCloses.lotId))
    .where(
      and(
        eq(positionLotCloses.exchangeAccountId, account.id),
        eq(positionLots.marketType, 'perp'),
        eq(positionLotCloses.closeKind, 'fill'),
        isNotNull(positionLotCloses.closeFillId),
        sql`${positionLotCloses.closedAt} < ${positionLots.openedAt}`,
      ),
    );
  const out = {
    lotsRestored: 0,
    phantomLotsDeleted: 0,
    releasedFillIds: [] as string[],
    skipped: [] as string[],
  };
  const byFill = new Map<string, typeof bad>();
  for (const b of bad) {
    const k = b.closeFillId as string;
    byFill.set(k, [...(byFill.get(k) ?? []), b]);
  }
  const deletedLots = new Set<string>();
  const badIds = new Set(bad.map((b) => b.closeId));
  const lotIds = [...new Set(bad.map((b) => b.lotId))];
  const allRows = lotIds.length
    ? await conn
        .select({ id: positionLotCloses.id, lotId: positionLotCloses.lotId })
        .from(positionLotCloses)
        .where(inArray(positionLotCloses.lotId, lotIds))
    : [];
  const dirtyLots = new Set(
    allRows.filter((r) => !badIds.has(r.id)).map((r) => r.lotId),
  );

  for (const [fillId, group] of byFill) {
    const dirty = group.find((g) => dirtyLots.has(g.lotId));
    if (dirty) {
      out.skipped.push(
        `fill ${fillId}: lot ${dirty.lotId} has other close rows`,
      );
      continue;
    }
    const sides = new Set(group.map((g) => g.lotSide));
    const modes = new Set(group.map((g) => g.lotMode));
    const first = group[0];
    if (!first || sides.size !== 1 || modes.size !== 1) {
      out.skipped.push(`fill ${fillId}: mixed sides or modes`);
      continue;
    }
    const [s] = await conn
      .select({
        ts: fills.ts,
        side: fills.side,
        price: fills.price,
        quantity: fills.quantity,
        fee: fills.fee,
        feeCurrency: fills.feeCurrency,
        orderId: fills.orderId,
        source: fills.source,
        simulated: fills.simulated,
        templateId: orders.templateId,
      })
      .from(fills)
      .leftJoin(orders, eq(orders.id, fills.orderId))
      .where(eq(fills.id, fillId));
    const restoredSide = s?.side === 'sell' ? 'short' : 'long';
    if (!s || restoredSide === first.lotSide) {
      out.skipped.push(`fill ${fillId}: not an opposite-side opening fill`);
      continue;
    }
    const qty = group.reduce((n, g) => n + num(g.qty), 0);
    const openFills = [
      ...new Set(
        group.flatMap((g) => (g.lotOpenFillId ? [g.lotOpenFillId] : [])),
      ),
    ];
    const openTs = openFills.length
      ? await conn
          .select({ ts: fills.ts })
          .from(fills)
          .where(inArray(fills.id, openFills))
      : [];
    const forceClosedAt = Math.max(...openTs.map((r) => r.ts.getTime()));
    if (!Number.isFinite(forceClosedAt)) {
      out.skipped.push(`fill ${fillId}: lots have no opening fill`);
      continue;
    }

    await conn.delete(positionLotCloses).where(
      inArray(
        positionLotCloses.id,
        group.map((g) => g.closeId),
      ),
    );
    for (const lotId of new Set(group.map((g) => g.lotId))) {
      const [left] = await conn
        .select({ id: positionLotCloses.id })
        .from(positionLotCloses)
        .where(eq(positionLotCloses.lotId, lotId))
        .limit(1);
      if (left) continue;
      await conn.delete(positionLots).where(eq(positionLots.id, lotId));
      deletedLots.add(lotId);
    }
    for (const f of openFills) {
      if (!out.releasedFillIds.includes(f)) out.releasedFillIds.push(f);
    }

    const [lot] = await conn
      .insert(positionLots)
      .values({
        userId: account.userId,
        exchangeAccountId: account.id,
        exchange: account.exchange,
        marketType: 'perp',
        symbol: first.symbol,
        side: restoredSide,
        marginMode: first.lotMode,
        simulated: s.simulated,
        source: s.source,
        openQty: dec(qty, QTY_DP),
        remainingQty: '0',
        entryPrice: s.price,
        entryFee: dec(prorate(num(s.fee), qty, num(s.quantity))),
        feeCurrency: s.feeCurrency,
        openFillId: fillId,
        orderId: s.orderId,
        templateId: s.templateId ?? null,
        openedAt: s.ts,
        closedAt: new Date(forceClosedAt),
      })
      .returning({ id: positionLots.id });
    if (!lot) throw new Error(`restore lot for fill ${fillId} failed`);
    await conn.insert(positionLotCloses).values({
      lotId: lot.id,
      userId: account.userId,
      exchangeAccountId: account.id,
      exchange: account.exchange,
      marketType: 'perp',
      symbol: first.symbol,
      side: restoredSide,
      simulated: s.simulated,
      closeFillId: null,
      closeKind: 'reconcile',
      qty: dec(qty, QTY_DP),
      closePrice: null,
      fee: '0',
      feeCurrency: null,
      realizedPnlUsd: null,
      feeUsd: null,
      pnlBasis: 'unknown',
      closedAt: new Date(forceClosedAt),
      closeGroupKey: closeGroupKeySql({
        closeOrderId: null,
        exchangeAccountId: account.id,
        settlementId: null,
        closeFillId: null,
        symbol: first.symbol,
        side: restoredSide,
        closedAtMs: forceClosedAt,
      }),
    });
    console.warn(
      `[audit] position-lots account=${account.id} symbol=${first.symbol} [backfill-late-fill] undo: restored ${restoredSide} ${qty} opened by fill ${fillId}, deleted ${group.length} inverted write-off(s)`,
    );
    out.lotsRestored += 1;
  }
  out.phantomLotsDeleted = deletedLots.size;
  return out;
}

export async function reclaimWithRecoveredFills(
  account: Pick<AccountRow, 'id' | 'userId' | 'exchange' | 'perpPositionMode'>,
  conn: DbTx,
  fillIds: string[],
): Promise<{
  fills: number;
  reclaimedQty: number;
  unreclaimed: { fillId: string; qty: number }[];
  skipped?: string;
}> {
  const out = {
    fills: 0,
    reclaimedQty: 0,
    unreclaimed: [] as { fillId: string; qty: number }[],
  };
  if (account.perpPositionMode !== 'one_way') {
    return {
      ...out,
      skipped: `position mode ${account.perpPositionMode ?? 'unknown'}, not one_way`,
    };
  }
  if (!fillIds.length) return out;
  const rows = await conn
    .select({ symbol: fills.symbol, fill: projectionFillColumns })
    .from(fills)
    .where(
      and(
        eq(fills.exchangeAccountId, account.id),
        eq(fills.marketType, 'perp'),
        inArray(fills.id, fillIds),
        sql`not exists (select 1 from ${positionLots} where ${positionLots.openFillId} = ${fills.id})`,
        sql`not exists (select 1 from ${positionLotCloses} where ${positionLotCloses.closeFillId} = ${fills.id})`,
      ),
    )
    .orderBy(asc(fills.ts), asc(fills.id));

  for (const row of rows) {
    const fill = toProjectionFill(row.fill);
    const closing = fill.side === 'sell' ? 'long' : 'short';
    const next = await nextStoredFillTs(
      conn,
      account.id,
      row.symbol,
      fill.ts,
      fillIds,
    );
    const candidates = (
      await lateFillCandidates(
        conn,
        account.id,
        row.symbol,
        fill.ts,
        next ?? fill.ts + RECOVERED_FILL_MAX_WINDOW_MS,
      )
    ).filter((c) => c.side === closing);
    const modes = new Set(candidates.map((c) => c.marginMode));
    const mode =
      fill.marginMode ?? (modes.size === 1 ? [...modes][0] : undefined);
    const r = reclaimReconciledCloses({
      fill,
      closing,
      mode,
      remaining: fill.qty,
      candidates,
      usdQuoted: isUsdQuoted(refOf(account.exchange, 'perp', row.symbol)),
      ambiguous: mode === undefined,
    });
    const taken = fill.qty - r.remaining;
    if (r.remaining > qtyTolerance(fill.qty)) {
      out.unreclaimed.push({ fillId: fill.id, qty: r.remaining });
    }
    if (!(taken > qtyTolerance(fill.qty))) continue;
    await applyProjection(
      conn,
      {
        userId: account.userId,
        accountId: account.id,
        exchange: account.exchange,
        marketType: 'perp',
        symbol: row.symbol,
        simulated: fill.simulated,
      },
      {
        lots: [],
        closes: r.closes,
        warnings: [
          `[backfill-late-fill] recovered fill ${fill.id} reclaimed ${taken} from reconcile close(s) ${r.touched.map((c) => c.id).join(',')}`,
        ],
        reclaimed: r.touched.map((c) => ({
          closeId: c.id,
          remainingQty: c.qty,
        })),
      },
    );
    out.fills += 1;
    out.reclaimedQty += taken;
  }
  return out;
}

const REBIND_PAIR_WINDOW_MS = 15 * 60_000;

export interface RebindGenesisPair {
  marketType: MarketType;
  symbol: string;
  side: 'long' | 'short';
  qty: number;
  reconciledAt: Date;
  genesisLotId: string;
  skipped?: 'genesis_already_closed';
}

export async function reclaimRebindGenesis(
  account: Pick<AccountRow, 'id'>,
  conn: DbTx,
): Promise<RebindGenesisPair[]> {
  const forced = await conn
    .select({
      closeId: positionLotCloses.id,
      qty: positionLotCloses.qty,
      closedAt: positionLotCloses.closedAt,
      lotId: positionLots.id,
      marketType: positionLots.marketType,
      symbol: positionLots.symbol,
      side: positionLots.side,
      marginMode: positionLots.marginMode,
    })
    .from(positionLotCloses)
    .innerJoin(positionLots, eq(positionLots.id, positionLotCloses.lotId))
    .where(
      and(
        eq(positionLotCloses.exchangeAccountId, account.id),
        eq(positionLotCloses.closeKind, 'reconcile'),
        ne(positionLots.source, 'genesis'),
      ),
    )
    .orderBy(asc(positionLotCloses.closedAt), asc(positionLotCloses.id));
  if (forced.length === 0) return [];

  const rounds = new Map<string, typeof forced>();
  for (const r of forced) {
    const k = `${r.marketType}|${r.symbol}|${r.side}|${r.marginMode}|${r.closedAt.getTime()}`;
    rounds.set(k, [...(rounds.get(k) ?? []), r]);
  }

  const genesis = await conn
    .select({
      id: positionLots.id,
      openQty: positionLots.openQty,
      remainingQty: positionLots.remainingQty,
      openedAt: positionLots.openedAt,
      marketType: positionLots.marketType,
      symbol: positionLots.symbol,
      side: positionLots.side,
      marginMode: positionLots.marginMode,
    })
    .from(positionLots)
    .where(
      and(
        eq(positionLots.exchangeAccountId, account.id),
        eq(positionLots.source, 'genesis'),
      ),
    )
    .orderBy(asc(positionLots.openedAt), asc(positionLots.id));
  if (genesis.length === 0) return [];
  const genesisWithCloses = new Set(
    (
      await conn
        .select({ lotId: positionLotCloses.lotId })
        .from(positionLotCloses)
        .where(
          inArray(
            positionLotCloses.lotId,
            genesis.map((g) => g.id),
          ),
        )
    ).map((r) => r.lotId),
  );

  const used = new Set<string>();
  const pairs: RebindGenesisPair[] = [];
  for (const rows of rounds.values()) {
    const first = rows[0];
    if (!first) continue;
    const qty = rows.reduce((n, r) => n + num(r.qty), 0);
    const at = first.closedAt.getTime();
    const g = genesis.find(
      (l) =>
        !used.has(l.id) &&
        l.marketType === first.marketType &&
        l.symbol === first.symbol &&
        l.side === first.side &&
        l.marginMode === first.marginMode &&
        l.openedAt.getTime() >= at &&
        l.openedAt.getTime() - at <= REBIND_PAIR_WINDOW_MS &&
        Math.abs(num(l.openQty) - qty) <= qtyTolerance(qty),
    );
    if (!g) continue;
    used.add(g.id);
    const pair: RebindGenesisPair = {
      marketType: first.marketType,
      symbol: first.symbol,
      side: first.side,
      qty,
      reconciledAt: first.closedAt,
      genesisLotId: g.id,
    };
    const stillOpen =
      !genesisWithCloses.has(g.id) &&
      Math.abs(num(g.remainingQty) - num(g.openQty)) <=
        qtyTolerance(num(g.openQty));
    if (!stillOpen) {
      pairs.push({ ...pair, skipped: 'genesis_already_closed' });
      continue;
    }
    for (const r of rows) {
      await conn
        .delete(positionLotCloses)
        .where(eq(positionLotCloses.id, r.closeId));
      await conn
        .update(positionLots)
        .set({
          remainingQty: sql`${positionLots.remainingQty} + ${dec(num(r.qty), QTY_DP)}::numeric`,
          closedAt: null,
        })
        .where(eq(positionLots.id, r.lotId));
    }
    await conn.delete(positionLots).where(eq(positionLots.id, g.id));
    pairs.push(pair);
  }
  return pairs;
}

export async function relabelClaimedOpenLots(
  account: Pick<AccountRow, 'id'>,
  conn: DbTx | typeof db = db,
): Promise<number> {
  const rows = await conn
    .update(positionLots)
    .set({
      marginMode: sql`${fills.marginMode}`,
      source: 'hoko',
      orderId: sql`${fills.orderId}`,
      templateId: sql`coalesce(${positionLots.templateId}, (select o.template_id from ${orders} o where o.id = ${fills.orderId}))`,
    })
    .from(fills)
    .where(
      and(
        eq(positionLots.exchangeAccountId, account.id),
        eq(positionLots.source, 'external'),
        eq(fills.id, positionLots.openFillId),
        eq(fills.source, 'hoko'),
        isNotNull(fills.marginMode),
        sql`${positionLots.remainingQty} = ${positionLots.openQty}`,
        sql`not exists (select 1 from ${positionLotCloses} c where c.lot_id = ${positionLots.id})`,
      ),
    )
    .returning({
      id: positionLots.id,
      symbol: positionLots.symbol,
      side: positionLots.side,
      marginMode: positionLots.marginMode,
    });
  if (rows.length) {
    const what = [
      ...new Set(rows.map((r) => `${r.symbol}/${r.side}/${r.marginMode}`)),
    ];
    console.warn(
      `[audit] position-lots account=${account.id} [relabel] ${rows.length} lot(s) took the mode / origin of their claimed opening fill: ${what.join(',')}`,
    );
  }
  return rows.length;
}

export interface GenesisCloseToReplay {
  fill: ProjectionFill;
  qty: number;
  fee: number;
  feeCurrency: string | null;
  closedAt: number;
  closeOrderId: string | null;
}

export function replayGenesisClosesOntoLots(args: {
  lots: ProjectionLot[];
  closes: GenesisCloseToReplay[];
  usdQuoted: boolean;
  coinCurrency?: string | undefined;
  hedged: boolean;
}): { lots: ProjectionLot[]; closes: ProjectionClose[]; unplaced: number } {
  const lots = args.lots.map((l) => ({ ...l })).sort(fifoOrder);
  const out: ProjectionClose[] = [];
  let unplaced = 0;
  const ordered = [...args.closes].sort(
    (a, b) =>
      a.closedAt - b.closedAt ||
      (a.fill.id < b.fill.id ? -1 : a.fill.id > b.fill.id ? 1 : 0),
  );
  for (const c of ordered) {
    let remaining = c.qty;
    const tol = qtyTolerance(c.qty);
    for (const lot of lots) {
      if (remaining <= tol) break;
      if (!(lot.remainingQty > 0)) continue;
      const take = Math.min(lot.remainingQty, remaining);
      lot.remainingQty -= take;
      if (lot.remainingQty <= qtyTolerance(lot.openQty)) lot.remainingQty = 0;
      remaining -= take;
      const entryFeeShare = prorate(lot.entryFee, take, lot.openQty);
      const closeFeeShare = prorate(c.fee, take, c.qty);
      const ambiguous =
        c.fill.marginMode !== lot.marginMode ||
        (args.hedged && c.fill.reduceOnly === null);
      const pnl = realizedPnl({
        usdQuoted: args.usdQuoted,
        lotSide: lot.side,
        entryPrice: lot.entryPrice,
        closePrice: c.fill.price,
        qty: take,
        entryFeeShare,
        entryFeeCurrency: lot.feeCurrency,
        closeFeeShare,
        closeFeeCurrency: c.feeCurrency,
        ...coinArg(args.coinCurrency, c.fill),
      });
      out.push({
        lotId: lot.id,
        closeFillId: c.fill.id,
        closeOrderId: c.closeOrderId ?? c.fill.orderId,
        qty: take,
        closePrice: c.fill.price,
        fee: entryFeeShare + closeFeeShare,
        feeCurrency: c.feeCurrency ?? lot.feeCurrency,
        closedAt: c.closedAt,
        side: lot.side,
        simulated: lot.simulated ?? c.fill.simulated,
        ...pnl,
        ...(ambiguous
          ? {
              realizedPnlUsd: null,
              feeUsd: null,
              pnlBasis: 'unknown' as const,
              coin: undefined,
            }
          : {}),
      });
    }
    if (remaining > tol) unplaced += remaining;
  }
  return { lots, closes: out, unplaced };
}

export interface MislabeledLotRepair {
  marketType: MarketType;
  symbol: string;
  side: 'long' | 'short';
  fromMode: MarginMode;
  toMode: MarginMode;
  lotIds: string[];
  qty: number;
  reconciledAt: Date;
  genesisLotId: string | null;
  movedCloses: number;
  newCloses: number;
  attributedCloses: number;
  skipped?:
    | 'no_genesis'
    | 'genesis_force_closed'
    | 'closes_dont_fit'
    | 'lots_partly_filled';
}

export async function reclaimMislabeledOpenLots(
  account: Pick<AccountRow, 'id' | 'userId' | 'exchange' | 'perpPositionMode'>,
  conn: DbTx,
  opts: { since?: Date } = {},
): Promise<MislabeledLotRepair[]> {
  const lots = await conn
    .select({
      lot: positionLots,
      fillMode: fills.marginMode,
      fillOrderId: fills.orderId,
      templateId: orders.templateId,
    })
    .from(positionLots)
    .innerJoin(fills, eq(fills.id, positionLots.openFillId))
    .leftJoin(orders, eq(orders.id, fills.orderId))
    .where(
      and(
        eq(positionLots.exchangeAccountId, account.id),
        eq(positionLots.source, 'external'),
        eq(fills.source, 'hoko'),
        isNotNull(fills.marginMode),
        ne(fills.marginMode, positionLots.marginMode),
        ...(opts.since ? [gte(positionLots.openedAt, opts.since)] : []),
      ),
    )
    .orderBy(asc(positionLots.openedAt), asc(positionLots.id));
  if (!lots.length) return [];

  const closes = await conn
    .select({
      id: positionLotCloses.id,
      lotId: positionLotCloses.lotId,
      closeKind: positionLotCloses.closeKind,
      qty: positionLotCloses.qty,
      closedAt: positionLotCloses.closedAt,
    })
    .from(positionLotCloses)
    .where(
      inArray(
        positionLotCloses.lotId,
        lots.map((l) => l.lot.id),
      ),
    );
  const closesOf = new Map<string, typeof closes>();
  for (const c of closes) {
    closesOf.set(c.lotId, [...(closesOf.get(c.lotId) ?? []), c]);
  }

  type Row = (typeof lots)[number];
  const groups = new Map<
    string,
    { rows: Row[]; partly: boolean; at: Date; closeIds: string[] }
  >();
  for (const r of lots) {
    const cs = closesOf.get(r.lot.id) ?? [];
    if (!cs.length) continue;
    const partly =
      cs.some((c) => c.closeKind !== 'reconcile') ||
      num(r.lot.remainingQty) > qtyTolerance(num(r.lot.openQty));
    const at = cs.reduce(
      (m, c) => (c.closedAt > m ? c.closedAt : m),
      cs[0]?.closedAt ?? r.lot.openedAt,
    );
    const k = `${r.lot.marketType}|${r.lot.symbol}|${r.lot.side}|${r.lot.marginMode}|${r.fillMode}|${partly ? 'p' : at.getTime()}`;
    const g = groups.get(k) ?? { rows: [], partly, at, closeIds: [] };
    g.rows.push(r);
    g.closeIds.push(...cs.map((c) => c.id));
    groups.set(k, g);
  }

  const out: MislabeledLotRepair[] = [];
  const used = new Set<string>();
  for (const g of groups.values()) {
    const first = g.rows[0];
    if (!first) continue;
    const toMode = first.fillMode as MarginMode;
    const qty = g.rows.reduce((n, r) => n + num(r.lot.openQty), 0);
    const report: MislabeledLotRepair = {
      marketType: first.lot.marketType,
      symbol: first.lot.symbol,
      side: first.lot.side,
      fromMode: first.lot.marginMode,
      toMode,
      lotIds: g.rows.map((r) => r.lot.id),
      qty,
      reconciledAt: g.at,
      genesisLotId: null,
      movedCloses: 0,
      newCloses: 0,
      attributedCloses: 0,
    };
    if (g.partly) {
      out.push({ ...report, skipped: 'lots_partly_filled' });
      continue;
    }
    const at = g.at.getTime();
    const [genesis] = await conn
      .select()
      .from(positionLots)
      .where(
        and(
          eq(positionLots.exchangeAccountId, account.id),
          eq(positionLots.source, 'genesis'),
          eq(positionLots.marketType, first.lot.marketType),
          eq(positionLots.symbol, first.lot.symbol),
          eq(positionLots.side, first.lot.side),
          eq(positionLots.marginMode, toMode),
          gte(positionLots.openedAt, new Date(at - REBIND_PAIR_WINDOW_MS)),
          sql`${positionLots.openedAt} <= ${new Date(at + REBIND_PAIR_WINDOW_MS).toISOString()}::timestamptz`,
          sql`abs(${positionLots.openQty}::numeric - ${dec(qty, QTY_DP)}::numeric) <= ${dec(qtyTolerance(qty), QTY_DP)}::numeric`,
          ...(used.size ? [notInArray(positionLots.id, [...used])] : []),
        ),
      )
      .orderBy(
        sql`abs(extract(epoch from ${positionLots.openedAt}) * 1000 - ${at})`,
      )
      .limit(1);
    if (!genesis) {
      out.push({ ...report, skipped: 'no_genesis' });
      continue;
    }
    used.add(genesis.id);
    report.genesisLotId = genesis.id;

    const gCloses = await conn
      .select({
        id: positionLotCloses.id,
        closeKind: positionLotCloses.closeKind,
        qty: positionLotCloses.qty,
        fee: positionLotCloses.fee,
        feeCurrency: positionLotCloses.feeCurrency,
        closedAt: positionLotCloses.closedAt,
        closeOrderId: positionLotCloses.closeOrderId,
        fill: { ...projectionFillColumns, indexPrice: fills.indexPrice },
      })
      .from(positionLotCloses)
      .leftJoin(fills, eq(fills.id, positionLotCloses.closeFillId))
      .where(eq(positionLotCloses.lotId, genesis.id));
    if (gCloses.some((c) => c.closeKind !== 'fill' || !c.fill)) {
      out.push({ ...report, skipped: 'genesis_force_closed' });
      continue;
    }

    const usdQuoted = isUsdQuoted(
      refOf(account.exchange, first.lot.marketType, first.lot.symbol),
    );
    const realLots: ProjectionLot[] = g.rows.map((r) => ({
      ...toProjectionLot(r.lot),
      marginMode: toMode,
      remainingQty: num(r.lot.openQty),
      source: 'hoko',
    }));
    const replay = replayGenesisClosesOntoLots({
      lots: realLots,
      closes: gCloses.map((c) => {
        const f = c.fill as NonNullable<typeof c.fill>;
        return {
          fill: {
            ...toProjectionFill(f),
            indexPrice: f.indexPrice === null ? null : num(f.indexPrice),
          },
          qty: num(c.qty),
          fee: num(c.fee),
          feeCurrency: c.feeCurrency,
          closedAt: c.closedAt.getTime(),
          closeOrderId: c.closeOrderId,
        };
      }),
      usdQuoted,
      coinCurrency: coinPremiumCurrency(
        first.lot.marketType,
        first.lot.symbol,
        usdQuoted,
      ),
      hedged: account.perpPositionMode === 'hedge',
    });
    if (replay.unplaced > qtyTolerance(qty)) {
      out.push({ ...report, skipped: 'closes_dont_fit' });
      continue;
    }

    await conn
      .delete(positionLotCloses)
      .where(inArray(positionLotCloses.id, g.closeIds));
    for (const r of g.rows) {
      await conn
        .update(positionLots)
        .set({
          marginMode: toMode,
          source: 'hoko',
          orderId: r.fillOrderId,
          templateId: r.lot.templateId ?? r.templateId,
          remainingQty: r.lot.openQty,
          closedAt: null,
        })
        .where(eq(positionLots.id, r.lot.id));
    }
    const firstLot = [...realLots].sort(fifoOrder)[0];
    if (firstLot) {
      await conn
        .update(tradeNotes)
        .set({ anchorLotId: firstLot.id })
        .where(
          and(
            eq(tradeNotes.anchorLotId, genesis.id),
            sql`not exists (select 1 from ${tradeNotes} n where n.anchor_lot_id = ${firstLot.id})`,
          ),
        );
    }
    await conn
      .delete(positionLotCloses)
      .where(eq(positionLotCloses.lotId, genesis.id));
    await conn.delete(positionLots).where(eq(positionLots.id, genesis.id));
    await applyProjection(
      conn,
      {
        userId: account.userId,
        accountId: account.id,
        exchange: account.exchange,
        marketType: first.lot.marketType,
        symbol: first.lot.symbol,
        simulated: first.lot.simulated,
      },
      {
        lots: replay.lots,
        closes: replay.closes,
        warnings: [
          `[relabel] ${g.rows.length} lot(s) ${first.lot.side}/${first.lot.marginMode}→${toMode} qty=${qty} un-force-closed (round ${g.at.toISOString()}); genesis ${genesis.id} replaced, ${gCloses.length} close row(s) moved`,
        ],
      },
    );
    out.push({
      ...report,
      movedCloses: gCloses.length,
      newCloses: replay.closes.length,
      attributedCloses: replay.closes.filter((c) => c.pnlBasis === 'attributed')
        .length,
    });
  }
  return out;
}

export async function reattributeSettlementCloses(
  account: Pick<AccountRow, 'id'>,
  conn: DbTx,
): Promise<number> {
  const rows = await conn
    .select({
      closeId: positionLotCloses.id,
      settlementId: optionSettlements.id,
      qty: positionLotCloses.qty,
      pnl: optionSettlements.pnl,
      pnlCurrency: optionSettlements.pnlCurrency,
      indexPrice: optionSettlements.indexPrice,
    })
    .from(positionLotCloses)
    .innerJoin(
      optionSettlements,
      eq(optionSettlements.id, positionLotCloses.settlementId),
    )
    .where(
      and(
        eq(positionLotCloses.exchangeAccountId, account.id),
        eq(positionLotCloses.closeKind, 'settlement'),
        eq(positionLotCloses.pnlBasis, 'unknown'),
        isNotNull(optionSettlements.indexPrice),
      ),
    );
  if (rows.length === 0) return 0;

  const ids = [...new Set(rows.map((r) => r.settlementId))];
  const totals = new Map(
    (
      await conn
        .select({
          settlementId: positionLotCloses.settlementId,
          qty: sql<string>`sum(${positionLotCloses.qty}::numeric)`,
        })
        .from(positionLotCloses)
        .where(inArray(positionLotCloses.settlementId, ids))
        .groupBy(positionLotCloses.settlementId)
    ).map((r) => [r.settlementId, num(r.qty)]),
  );

  let changed = 0;
  for (const r of rows) {
    const pnl = Number(r.pnl);
    const usdRate = num(r.indexPrice);
    const total = totals.get(r.settlementId) ?? 0;
    if (
      isUsdCurrency(r.pnlCurrency) ||
      !r.pnlCurrency ||
      !Number.isFinite(pnl) ||
      !(usdRate > 0) ||
      !(total > 0)
    ) {
      continue;
    }
    const qty = num(r.qty);
    const coin: CoinPnl = {
      pnl: prorate(pnl, qty, total),
      currency: r.pnlCurrency,
      usdRate,
    };
    await conn
      .update(positionLotCloses)
      .set({
        realizedPnlUsd: dec(coin.pnl * usdRate, 8),
        feeUsd: '0',
        pnlBasis: 'attributed',
        ...coinColumns(coin),
      })
      .where(
        and(
          eq(positionLotCloses.id, r.closeId),
          eq(positionLotCloses.pnlBasis, 'unknown'),
        ),
      );
    changed += 1;
  }
  return changed;
}

export interface LedgerPosition {
  symbol: string;
  side: 'long' | 'short';
  marginMode: MarginMode;
  knownQty: number;
  genesisQty: number;
  lots: {
    id: string;
    source: 'hoko' | 'external' | 'genesis';
    remainingQty: number;
    entryPrice: number | null;
    openedAt: number;
    orderId: string | null;
    templateId: string | null;
  }[];
}

export async function loadLedgerPosition(
  exchangeAccountId: string,
  symbol: string,
  side?: 'long' | 'short',
  marginMode?: MarginMode,
): Promise<LedgerPosition[]> {
  const rows = await db
    .select()
    .from(positionLots)
    .where(
      and(
        eq(positionLots.exchangeAccountId, exchangeAccountId),
        eq(positionLots.symbol, symbol),
        gt(sql`${positionLots.remainingQty}::numeric`, 0),
        ...(side ? [eq(positionLots.side, side)] : []),
        ...(marginMode ? [eq(positionLots.marginMode, marginMode)] : []),
      ),
    )
    .orderBy(asc(positionLots.openedAt), asc(positionLots.id));

  const bySide = new Map<string, LedgerPosition>();
  for (const r of rows) {
    const key = `${r.side}:${r.marginMode}`;
    const slot = bySide.get(key) ?? {
      symbol,
      side: r.side,
      marginMode: r.marginMode,
      knownQty: 0,
      genesisQty: 0,
      lots: [],
    };
    const qty = num(r.remainingQty);
    if (r.source === 'genesis') slot.genesisQty += qty;
    else slot.knownQty += qty;
    slot.lots.push({
      id: r.id,
      source: r.source,
      remainingQty: qty,
      entryPrice: r.entryPrice === null ? null : num(r.entryPrice),
      openedAt: r.openedAt.getTime(),
      orderId: r.orderId,
      templateId: r.templateId,
    });
    bySide.set(key, slot);
  }
  return [...bySide.values()];
}

export async function hasLedger(exchangeAccountId: string): Promise<boolean> {
  const [row] = await db
    .select({ ts: exchangeAccounts.lotsCursorTs })
    .from(exchangeAccounts)
    .where(eq(exchangeAccounts.id, exchangeAccountId));
  if (row?.ts) return true;
  const [lot] = await db
    .select({ id: positionLots.id })
    .from(positionLots)
    .where(eq(positionLots.exchangeAccountId, exchangeAccountId))
    .limit(1);
  return lot !== undefined;
}
