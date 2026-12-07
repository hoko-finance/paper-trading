import { isUsdCurrency } from '@hoko/position-risk';
import type { PositionFundingSource } from '@hoko/schemas';

export const FUNDING_PAIR_TOLERANCE_MS = 10_000;

export interface PositionSpan {
  id: string;
  accountId: string;
  symbol: string;
  side: 'long' | 'short';
  marginMode: 'cross' | 'isolated';
  openedAt: number;
  closedAt?: number | undefined;
  seeded?: boolean;
}

export interface ExchangeFundingRecord {
  key: string;
  accountId: string;
  symbol: string;
  side: 'long' | 'short';
  marginMode: 'cross' | 'isolated';
  openedAt: number;
  funding: string;
  currency: string;
}

export interface LedgerSum {
  usd: number;
  unusable: number;
  zero: number;
}

export interface PositionFunding {
  source: PositionFundingSource;
  usd?: number;
}

const groupKey = (accountId: string, symbol: string) =>
  `${accountId}|${symbol}`;

export function pairExchangeRecords(
  candidates: PositionSpan[],
  records: ExchangeFundingRecord[],
): Map<string, PositionFunding> {
  const byGroup = new Map<string, ExchangeFundingRecord[]>();
  for (const r of records) {
    const k = groupKey(r.accountId, r.symbol);
    const list = byGroup.get(k) ?? [];
    list.push(r);
    byGroup.set(k, list);
  }
  const pairs: { t: PositionSpan; r: ExchangeFundingRecord; d: number }[] = [];
  for (const t of candidates) {
    for (const r of byGroup.get(groupKey(t.accountId, t.symbol)) ?? []) {
      if (r.side !== t.side || r.marginMode !== t.marginMode) continue;
      const d = Math.abs(r.openedAt - t.openedAt);
      if (d <= FUNDING_PAIR_TOLERANCE_MS) pairs.push({ t, r, d });
    }
  }
  pairs.sort((a, b) => a.d - b.d);
  const out = new Map<string, PositionFunding>();
  const used = new Set<string>();
  for (const { t, r } of pairs) {
    if (out.has(t.id) || used.has(r.key)) continue;
    used.add(r.key);
    const n = Number(r.funding);
    out.set(
      t.id,
      isUsdCurrency(r.currency) && Number.isFinite(n)
        ? { source: 'exchange', usd: n }
        : { source: 'unknown' },
    );
  }
  return out;
}

export function overlapIndex(all: PositionSpan[]): Map<string, PositionSpan[]> {
  const idx = new Map<string, PositionSpan[]>();
  for (const p of all) {
    const k = groupKey(p.accountId, p.symbol);
    const list = idx.get(k) ?? [];
    list.push(p);
    idx.set(k, list);
  }
  return idx;
}

export function ledgerEligible(
  t: PositionSpan,
  overlap: ReadonlyMap<string, PositionSpan[]>,
  coverage: { from: number; to: number } | undefined,
): boolean {
  const closedAt = t.closedAt;
  if (closedAt === undefined || t.seeded) return false;
  if (!coverage || coverage.from > t.openedAt || coverage.to < closedAt) {
    return false;
  }
  return !(overlap.get(groupKey(t.accountId, t.symbol)) ?? []).some(
    (p) =>
      p.id !== t.id &&
      p.openedAt < closedAt &&
      (p.closedAt ?? Number.POSITIVE_INFINITY) > t.openedAt,
  );
}

export function ledgerFunding(sum: LedgerSum | undefined): PositionFunding {
  if (!sum) return { source: 'ledger', usd: 0 };
  if (sum.unusable > 0 || sum.zero > 0) return { source: 'unknown' };
  return { source: 'ledger', usd: sum.usd };
}
