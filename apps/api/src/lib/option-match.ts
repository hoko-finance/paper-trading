import { schema } from '@hoko/db';
import {
  DELTA_RANGE_BY_TIER,
  type MatchRejectionReason,
  type NoviceMatchCard,
  type NoviceMatchRequest,
  type OptionChain,
} from '@hoko/schemas';
import { db } from './db';
import { decimalString } from './decimal';

const { optionMatchRecords } = schema;

export const SCORING_PARAMS = {
  version: 1,
  maxSpreadPct: 10,
  tierTolerance: 0.07,
  weights: { spreadPct: -0.5, log10Oi: 1, tierDist: -40 },
  fee: { notionalRate: 0.0003, premiumCap: 0.125 },
  breakevenWarnRatio: 1.5,
} as const;

const dec = decimalString;

const round = (n: number, dp: number) => Math.round(n * 10 ** dp) / 10 ** dp;

interface AuditCandidate {
  symbol: string;
  ask?: number;
  delta: number | null;
  spreadPct: number | null;
  oi: number;
  unitUsd: number;
  minQty: number;
  stepQty: number;
  quoteTs: number;
  filteredBy: 'liquidity' | 'tier' | 'budget' | null;
  qty?: number;
  tierDist?: number;
  score?: number;
  picked?: 'best' | 'steadier' | 'aggressive';
}

export interface MatchComputation {
  spot: number;
  budgetUsd: number;
  impliedExpectedMovePct?: number;
  candidates: AuditCandidate[];
  cards: NoviceMatchCard[];
  rejection?: { reason: MatchRejectionReason; minBudgetUsd?: number };
}

function impliedExpectedMovePct(
  chain: OptionChain,
  spot: number,
): number | undefined {
  const toRatio = (px: number) =>
    chain.settle === 'usd' ? (spot > 0 ? px / spot : 0) : px;
  const byStrike = new Map<number, { c?: number; p?: number }>();
  for (const q of chain.quotes) {
    const [, , strikeStr, cp] = q.ref.symbol.split('-');
    const strike = Number(strikeStr);
    if (!Number.isFinite(strike)) continue;
    const row = byStrike.get(strike) ?? {};
    if (cp === 'C') row.c = toRatio(Number(q.markPrice));
    else row.p = toRatio(Number(q.markPrice));
    byStrike.set(strike, row);
  }
  let best: { dist: number; move: number } | undefined;
  for (const [strike, { c, p }] of byStrike) {
    if (c === undefined || p === undefined) continue;
    const dist = Math.abs(strike - spot);
    if (!best || dist < best.dist) best = { dist, move: (c + p) * 100 };
  }
  return best === undefined ? undefined : round(best.move, 4);
}

const riskLevel = (delta: number): NoviceMatchCard['riskLevel'] =>
  delta >= 0.45 ? 'low' : delta >= 0.3 ? 'medium' : 'high';

export function runNoviceMatch(
  chain: OptionChain,
  req: NoviceMatchRequest,
): MatchComputation {
  const spot = Number(chain.quotes[0]?.underlyingPrice ?? 0);
  const expectedMovePct = impliedExpectedMovePct(chain, spot);
  const budget = Number(req.budget);
  const budgetUsd = req.budgetCcy === 'coin' ? budget * spot : budget;
  const base = {
    spot,
    budgetUsd,
    impliedExpectedMovePct: expectedMovePct,
  };

  if (!chain.quotes.length) {
    return {
      ...base,
      candidates: [],
      cards: [],
      rejection: { reason: 'NO_EXPIRY_AVAILABLE' },
    };
  }

  const cp = req.direction === 'up' ? 'C' : 'P';
  const pool: (AuditCandidate & {
    strike: number;
    ask: number;
    multiplier: number;
  })[] = [];
  for (const q of chain.quotes) {
    const [, , strikeStr, type] = q.ref.symbol.split('-');
    if (type !== cp) continue;
    const strike = Number(strikeStr);
    const ask = Number(q.ask?.price ?? 0);
    if (!(strike > 0) || !(ask > 0) || !(spot > 0)) continue;
    const bid = Number(q.bid?.price ?? 0);
    const spreadPct = bid > 0 ? ((ask - bid) / ((ask + bid) / 2)) * 100 : null;
    const delta = q.greeks ? Math.abs(Number(q.greeks.delta)) : null;
    const multiplier = Number(q.contractMultiplier ?? '1') || 1;
    const unitUsd = (chain.settle === 'usd' ? ask : ask * spot) * multiplier;
    pool.push({
      symbol: q.ref.symbol,
      strike,
      ask,
      multiplier,
      delta,
      spreadPct,
      oi: Number(q.openInterest) || 0,
      unitUsd,
      stepQty: (Number(q.lotSize ?? '0') || multiplier) / multiplier,
      minQty: (Number(q.minTradeSize ?? '0') || multiplier) / multiplier,
      quoteTs: q.quoteTs,
      filteredBy: null,
    });
  }

  const liquid = pool.filter((c) => {
    const ok =
      c.spreadPct !== null && c.spreadPct <= SCORING_PARAMS.maxSpreadPct;
    if (!ok) c.filteredBy = 'liquidity';
    return ok;
  });
  if (!liquid.length) {
    return {
      ...base,
      candidates: pool,
      cards: [],
      rejection: { reason: 'LIQUIDITY_FILTER_FAILED' },
    };
  }

  const range = DELTA_RANGE_BY_TIER[req.tier];
  const lo = Number(range.min);
  const hi = Number(range.max);
  const rangeDist = (delta: number) =>
    delta < lo ? lo - delta : delta > hi ? delta - hi : 0;
  const inRange = liquid.filter((c) => {
    const ok =
      c.delta !== null && rangeDist(c.delta) <= SCORING_PARAMS.tierTolerance;
    if (ok) c.tierDist = rangeDist(c.delta!);
    else c.filteredBy = 'tier';
    return ok;
  });
  if (!inRange.length) {
    return {
      ...base,
      candidates: pool,
      cards: [],
      rejection: { reason: 'TIER_FILTER_FAILED' },
    };
  }

  let minBudget = Number.POSITIVE_INFINITY;
  const feasible: typeof pool = [];
  for (const c of inRange) {
    minBudget = Math.min(minBudget, c.minQty * c.unitUsd);
    const qty = round(
      Math.floor(budgetUsd / c.unitUsd / c.stepQty) * c.stepQty,
      4,
    );
    if (qty > 0 && qty + 1e-9 >= c.minQty) {
      c.qty = qty;
      feasible.push(c);
    } else {
      c.filteredBy = 'budget';
    }
  }
  if (!feasible.length) {
    return {
      ...base,
      candidates: pool,
      cards: [],
      rejection: {
        reason: 'BUDGET_BELOW_MIN_SIZE',
        minBudgetUsd: Number.isFinite(minBudget)
          ? Math.ceil(minBudget)
          : undefined,
      },
    };
  }

  const { weights } = SCORING_PARAMS;
  for (const c of feasible) {
    c.score =
      c.spreadPct! * weights.spreadPct +
      Math.log10(c.oi + 1) * weights.log10Oi +
      c.tierDist! * weights.tierDist;
  }
  const sorted = [...feasible].sort((a, b) => b.score! - a.score!);
  const best = sorted[0]!;
  const rest = sorted.slice(1);
  const steadier = rest.length
    ? rest.reduce((m, c) => (c.delta! > m.delta! ? c : m))
    : undefined;
  const restForAggressive = rest.filter((c) => c !== steadier);
  const aggressive = restForAggressive.length
    ? restForAggressive.reduce((m, c) => (c.delta! < m.delta! ? c : m))
    : undefined;

  best.picked = 'best';
  if (steadier) steadier.picked = 'steadier';
  if (aggressive) aggressive.picked = 'aggressive';
  const picks = [best, steadier, aggressive].filter(
    (c): c is NonNullable<typeof c> => c !== undefined,
  );

  const sign = req.direction === 'up' ? 1 : -1;
  const cards = picks.map((c): NoviceMatchCard => {
    const premium = round(c.qty! * c.unitUsd, 2);
    const perBaseUsd = chain.settle === 'usd' ? c.ask : c.ask * spot;
    const leverage = perBaseUsd > 0 ? spot / perBaseUsd : 0;
    const breakevenPrice = c.strike + sign * perBaseUsd;
    const breakevenMovePct = ((breakevenPrice - spot) / spot) * 100;
    const fee = round(
      Math.min(
        SCORING_PARAMS.fee.notionalRate * c.qty! * c.multiplier * spot,
        SCORING_PARAMS.fee.premiumCap * premium,
      ),
      2,
    );
    return {
      ref: { exchange: req.exchange, marketType: 'option', symbol: c.symbol },
      strike: dec(c.strike),
      expiryTs: chain.expiryTs,
      delta: dec(c.delta!, 4),
      spreadPct: dec(round(c.spreadPct!, 2), 2),
      openInterest: dec(c.oi, 4),
      quantity: dec(c.qty!, 4),
      baseQty: dec(round(c.qty! * c.multiplier, 4), 4),
      unitPremium: dec(c.unitUsd, 4),
      estPremium: dec(premium, 2),
      feeEst: dec(fee, 2),
      maxLoss: dec(premium, 2),
      leverage: dec(round(leverage, 1), 1),
      lambda: dec(round(c.delta! * leverage, 1), 1),
      breakevenPrice: dec(breakevenPrice, 2),
      breakevenMovePct: dec(round(breakevenMovePct, 2), 2),
      riskLevel: riskLevel(c.delta!),
      rationale: `Δ${c.delta!.toFixed(2)} 贴合${req.tier === 'steady' ? '稳健' : req.tier === 'balanced' ? '平衡' : '激进'}档目标区间，点差 ${c.spreadPct!.toFixed(1)}%、持仓量 ${c.oi} 综合评分靠前`,
    };
  });

  return { ...base, candidates: pool, cards };
}

const AUDIT_DEDUP_TTL_MS = 60_000;
const auditDedup = new Map<
  string,
  { exp: number; auditId: string; cards: NoviceMatchCard[] }
>();

export interface MatchAudit {
  auditId: string;
  cards: NoviceMatchCard[];
}

export async function persistMatchAudit(
  userId: string,
  req: NoviceMatchRequest,
  comp: MatchComputation,
): Promise<MatchAudit> {
  const outcome = comp.rejection
    ? `!${comp.rejection.reason}`
    : comp.cards.map((c) => c.ref.symbol).join(',');
  const key = `${userId}:${JSON.stringify(req)}:${outcome}`;
  const now = Date.now();
  const hit = auditDedup.get(key);
  if (hit && hit.exp > now) {
    return { auditId: hit.auditId, cards: hit.cards };
  }

  const [row] = await db
    .insert(optionMatchRecords)
    .values({
      userId,
      request: req,
      candidates: comp.candidates,
      cards: comp.cards.length ? comp.cards : null,
      selected: comp.cards[0] ?? null,
      rejectionReason: comp.rejection?.reason ?? null,
      scoringParams: SCORING_PARAMS,
      impliedExpectedMovePct:
        comp.impliedExpectedMovePct !== undefined
          ? dec(comp.impliedExpectedMovePct, 4)
          : null,
    })
    .returning({ id: optionMatchRecords.id });
  if (!row) throw new Error('failed to persist match audit');

  auditDedup.set(key, {
    exp: now + AUDIT_DEDUP_TTL_MS,
    auditId: row.id,
    cards: comp.cards,
  });
  if (auditDedup.size > 10_000) {
    for (const [k, v] of auditDedup) if (v.exp <= now) auditDedup.delete(k);
  }
  return { auditId: row.id, cards: comp.cards };
}

export { dec as decimalString };

export function auditCandidateAsk(
  candidates: unknown,
  symbol: string,
): number | undefined {
  if (!Array.isArray(candidates)) return undefined;
  for (const c of candidates as AuditCandidate[]) {
    if (c && typeof c === 'object' && c.symbol === symbol) {
      const ask = Number(c.ask);
      return Number.isFinite(ask) && ask > 0 ? ask : undefined;
    }
  }
  return undefined;
}
