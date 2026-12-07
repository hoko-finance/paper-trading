export interface CoverageLegInput {
  kind: 'tp' | 'sl';
  ratioPct: number;
  closedSoFar: number;
}

export interface CoverageOrderInput {
  localOrderId: string;
  filledBaseQty: number;
  exchangeAttached: boolean;
  attachedRatioPct?: { tp?: number; sl?: number };
  legs: CoverageLegInput[];
}

export interface CoveragePositionLegInput extends CoverageLegInput {
  baseQty: number;
}

function positionLegsBaseQty(
  legs: readonly CoveragePositionLegInput[],
  kind: 'tp' | 'sl',
): number {
  let sum = 0;
  for (const l of legs) {
    if (l.kind !== kind) continue;
    sum += Math.max(0, (l.baseQty * l.ratioPct) / 100 - l.closedSoFar);
  }
  return sum;
}

export function isOrderCovered(o: CoverageOrderInput): boolean {
  return o.exchangeAttached || o.legs.length > 0;
}

export function hasExchangeAttachedLegs(order: {
  tpsl?: { attached?: unknown[] } | null;
}): boolean {
  return (order.tpsl?.attached?.length ?? 0) > 0;
}

function legBaseQty(o: CoverageOrderInput, kind: 'tp' | 'sl'): number {
  if (o.exchangeAttached) {
    const pct = (
      kind === 'tp' ? o.attachedRatioPct?.tp : o.attachedRatioPct?.sl
    ) as number | undefined;
    if (pct === undefined) {
      const other =
        kind === 'tp' ? o.attachedRatioPct?.sl : o.attachedRatioPct?.tp;
      return other === undefined ? o.filledBaseQty : 0;
    }
    return (o.filledBaseQty * pct) / 100;
  }
  let sum = 0;
  for (const l of o.legs) {
    if (l.kind !== kind) continue;
    sum += Math.max(0, (o.filledBaseQty * l.ratioPct) / 100 - l.closedSoFar);
  }
  return sum;
}

export function orderCoveredBaseQty(o: CoverageOrderInput): number {
  return Math.min(
    o.filledBaseQty,
    Math.max(legBaseQty(o, 'tp'), legBaseQty(o, 'sl')),
  );
}

export interface CoverageResult {
  protection: 'full' | 'partial' | 'none';
  partialReasons: ('order_gaps' | 'within_order_partial')[];
  coveredBaseQty: number;
  totalBaseQty: number;
  coveredContracts?: number;
  totalContracts?: number;
  tp: { baseQty: number; contracts?: number };
  sl: { baseQty: number; contracts?: number };
  foreignPosition: boolean;
  gapOrderIds: string[];
}

function toContracts(
  baseQty: number,
  totalBaseQty: number,
  contracts: number | undefined,
  lotBaseQty: number | undefined,
): number | undefined {
  if (contracts === undefined || !(totalBaseQty > 0)) return undefined;
  const aligned =
    lotBaseQty !== undefined && lotBaseQty > 0
      ? Math.floor(baseQty / lotBaseQty + 1e-9) * lotBaseQty
      : baseQty;
  return Number(((aligned / totalBaseQty) * contracts).toFixed(10));
}

export interface CoverageLedgerInput {
  knownBaseQty: number;
  genesisBaseQty: number;
}

export function computeCoverage(args: {
  orders: CoverageOrderInput[];
  totalBaseQty: number;
  contracts?: number;
  lotBaseQty?: number;
  tolerance?: number;
  ledger?: CoverageLedgerInput;
  positionLegs?: readonly CoveragePositionLegInput[];
}): CoverageResult {
  const tol = args.tolerance ?? 1e-8;
  const total = args.totalBaseQty;
  let covered = 0;
  let tp = 0;
  let sl = 0;
  const gapOrderIds: string[] = [];
  let withinOrderPartial = false;
  let localKnown = 0;
  for (const o of args.orders) {
    localKnown += o.filledBaseQty;
    const c = orderCoveredBaseQty(o);
    covered += c;
    tp += Math.min(o.filledBaseQty, legBaseQty(o, 'tp'));
    sl += Math.min(o.filledBaseQty, legBaseQty(o, 'sl'));
    if (!isOrderCovered(o)) {
      if (o.filledBaseQty > tol) gapOrderIds.push(o.localOrderId);
      continue;
    }
    if (c + tol < o.filledBaseQty) withinOrderPartial = true;
  }
  if (args.positionLegs?.length) {
    const posTp = positionLegsBaseQty(args.positionLegs, 'tp');
    const posSl = positionLegsBaseQty(args.positionLegs, 'sl');
    covered += Math.max(posTp, posSl);
    tp += posTp;
    sl += posSl;
  }
  const clamped = total > 0 ? Math.min(covered, total) : 0;
  const ratio = total > 0 ? clamped / total : 0;
  const protection = !(total > 0)
    ? 'none'
    : ratio >= 1 - 1e-9
      ? 'full'
      : ratio <= 1e-9
        ? 'none'
        : 'partial';
  const partialReasons: CoverageResult['partialReasons'] = [];
  if (protection !== 'full') {
    if (gapOrderIds.length) partialReasons.push('order_gaps');
    if (withinOrderPartial) partialReasons.push('within_order_partial');
  }
  return {
    protection,
    partialReasons,
    coveredBaseQty: clamped,
    totalBaseQty: total,
    coveredContracts: toContracts(
      clamped,
      total,
      args.contracts,
      args.lotBaseQty,
    ),
    totalContracts: args.contracts,
    tp: {
      baseQty: Math.min(tp, total),
      contracts: toContracts(
        Math.min(tp, total),
        total,
        args.contracts,
        args.lotBaseQty,
      ),
    },
    sl: {
      baseQty: Math.min(sl, total),
      contracts: toContracts(
        Math.min(sl, total),
        total,
        args.contracts,
        args.lotBaseQty,
      ),
    },
    foreignPosition: args.ledger
      ? args.ledger.genesisBaseQty > Math.max(tol, total * 1e-6)
      : Math.abs(localKnown - total) > Math.max(tol, total * 1e-6),
    gapOrderIds,
  };
}

export function positionLotsAmbiguous(args: {
  localKnownBaseQty: number;
  totalBaseQty: number;
  tolerance?: number;
}): boolean {
  const tol = args.tolerance ?? Math.max(1e-8, args.totalBaseQty * 1e-6);
  return Math.abs(args.localKnownBaseQty - args.totalBaseQty) > tol;
}

export function foreignPositionRemainder(args: {
  genesisBaseQty: number;
  totalBaseQty: number;
  tolerance?: number;
}): number {
  const tol = args.tolerance ?? Math.max(1e-8, args.totalBaseQty * 1e-6);
  return args.genesisBaseQty > tol ? args.genesisBaseQty : 0;
}
