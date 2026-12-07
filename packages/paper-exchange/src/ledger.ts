import { z } from 'zod';
import {
  PAPER_CURRENCIES,
  PAPER_INITIAL_BALANCE,
  PAPER_QUOTE,
  type PaperCurrency,
  roundMoney,
} from './rules';

export const paperLedgerEntryType = z.enum([
  'fee',
  'funding',
  'realized',
  'liquidation',
  'reset',
  'premium',
  'settlement',
]);
export type PaperLedgerEntryType = z.infer<typeof paperLedgerEntryType>;

export const paperLedgerEntry = z.object({
  epoch: z.number().int().positive(),
  type: paperLedgerEntryType,
  amount: z.number().finite(),
  currency: z.enum(PAPER_CURRENCIES).default(PAPER_QUOTE),
  key: z.string().min(1),
  instrument: z.string().optional(),
  ts: z.number().int().nonnegative(),
});
export type PaperLedgerEntry = z.infer<typeof paperLedgerEntry>;

const SIGN: Record<PaperLedgerEntryType, 'debit' | 'credit' | 'any'> = {
  fee: 'debit',
  funding: 'any',
  realized: 'any',
  liquidation: 'any',
  reset: 'credit',
  premium: 'any',
  settlement: 'credit',
};

export function ledgerKey(
  epoch: number,
  type: PaperLedgerEntryType,
  ref: string,
  currency: PaperCurrency = PAPER_QUOTE,
): string {
  const key = `${epoch}:${type}:${ref}`;
  return currency === PAPER_QUOTE ? key : `${key}:${currency}`;
}

export function ledgerEntry(params: {
  epoch: number;
  type: PaperLedgerEntryType;
  amount: number;
  ref: string;
  instrument?: string;
  ts: number;
  currency?: PaperCurrency;
}): PaperLedgerEntry {
  const amount = roundMoney(params.amount);
  const currency = params.currency ?? PAPER_QUOTE;
  const sign = SIGN[params.type];
  if ((sign === 'debit' && amount > 0) || (sign === 'credit' && amount < 0)) {
    throw new RangeError(
      `paper ledger: ${params.type} must be a ${sign}, got ${amount}`,
    );
  }
  return paperLedgerEntry.parse({
    epoch: params.epoch,
    type: params.type,
    amount,
    currency,
    key: ledgerKey(params.epoch, params.type, params.ref, currency),
    instrument: params.instrument,
    ts: params.ts,
  });
}

export function epochBalance(
  entries: readonly PaperLedgerEntry[],
  epoch: number,
  currency: PaperCurrency = PAPER_QUOTE,
): number {
  const seen = new Set<string>();
  let sum = 0;
  for (const e of entries) {
    if (e.epoch !== epoch || e.currency !== currency || seen.has(e.key))
      continue;
    seen.add(e.key);
    sum += e.amount;
  }
  return roundMoney(sum);
}

export function epochTotals(
  entries: readonly PaperLedgerEntry[],
  epoch: number,
  currency: PaperCurrency = PAPER_QUOTE,
): Record<PaperLedgerEntryType, number> {
  const totals: Record<PaperLedgerEntryType, number> = {
    fee: 0,
    funding: 0,
    realized: 0,
    liquidation: 0,
    reset: 0,
    premium: 0,
    settlement: 0,
  };
  const seen = new Set<string>();
  for (const e of entries) {
    if (e.epoch !== epoch || e.currency !== currency || seen.has(e.key))
      continue;
    seen.add(e.key);
    totals[e.type] += e.amount;
  }
  for (const k of paperLedgerEntryType.options)
    totals[k] = roundMoney(totals[k]);
  return totals;
}

export function startEpoch(
  currentEpoch: number | null,
  ts: number,
  initialBalance = PAPER_INITIAL_BALANCE,
): { epoch: number; entry: PaperLedgerEntry } {
  const epoch = (currentEpoch ?? 0) + 1;
  return {
    epoch,
    entry: ledgerEntry({
      epoch,
      type: 'reset',
      amount: initialBalance,
      ref: String(epoch),
      ts,
    }),
  };
}

export function coinOpeningEntries(
  epoch: number,
  ts: number,
  balances: Readonly<Partial<Record<PaperCurrency, number>>>,
): PaperLedgerEntry[] {
  const out: PaperLedgerEntry[] = [];
  for (const currency of PAPER_CURRENCIES) {
    if (currency === PAPER_QUOTE) continue;
    const amount = balances[currency];
    if (amount === undefined || !(amount > 0)) continue;
    out.push(
      ledgerEntry({
        epoch,
        type: 'reset',
        amount,
        ref: String(epoch),
        ts,
        currency,
      }),
    );
  }
  return out;
}
