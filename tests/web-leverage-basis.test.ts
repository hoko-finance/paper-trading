import { describe, expect, test } from 'bun:test';
import { grossLeverage } from '../apps/web/src/lib/portfolio-leverage';

const totals = (notionalUsd: string, snapshot?: number) => ({
  notionalUsd,
  ...(snapshot !== undefined ? { grossLeverage: snapshot } : {}),
});

const acct = (
  equityUsd: string | undefined,
  extra: { simulated?: boolean; equityError?: string } = {},
) => ({
  simulated: extra.simulated ?? false,
  ...(equityUsd !== undefined ? { equityUsd } : {}),
  ...(extra.equityError ? { equityError: extra.equityError } : {}),
});

describe('the denominator prefers live equity', () => {
  test('live equity available → used for the calculation, flagged live', () => {
    const r = grossLeverage(totals('20000', 4), {
      accounts: [acct('5000'), acct('5000')],
    });
    expect(r.basis).toBe('live');
    expect(r.value).toBeCloseTo(2, 10);
  });

  test('when live equity and the snapshot disagree, live wins (the snapshot is stale after intraday deposits/losses)', () => {
    const r = grossLeverage(totals('20000', 4), {
      accounts: [acct('10000')],
    });
    expect(r.value).toBeCloseTo(2, 10);
  });
});

describe('the denominator basis must match the numerator', () => {
  test('demo accounts are excluded from the denominator: the numerator already filters out demo positions', () => {
    const r = grossLeverage(totals('10000'), {
      accounts: [acct('5000'), acct('999999', { simulated: true })],
    });
    expect(r.basis).toBe('live');
    expect(r.value).toBeCloseTo(2, 10);
  });

  test('a live account failed to load → discard live values entirely, fall back to the snapshot (an understated denominator inflates leverage)', () => {
    const r = grossLeverage(totals('10000', 5), {
      accounts: [acct('5000'), acct(undefined, { equityError: 'ip_rejected' })],
    });
    expect(r.basis).toBe('snapshot');
    expect(r.value).toBe(5);
  });

  test('a live account missing equityUsd (neither a value nor an error) is likewise treated as incomplete', () => {
    const r = grossLeverage(totals('10000', 5), {
      accounts: [acct('5000'), acct(undefined)],
    });
    expect(r.basis).toBe('snapshot');
  });

  test('no live accounts at all (only demo bound) → no live denominator', () => {
    const r = grossLeverage(totals('10000', 5), {
      accounts: [acct('5000', { simulated: true })],
    });
    expect(r.basis).toBe('snapshot');
  });
});

describe('defaults when the denominator cannot be computed, never Infinity or 0', () => {
  test('total equity is 0 → falls back to the snapshot instead of dividing by 0', () => {
    const r = grossLeverage(totals('10000', 3), { accounts: [acct('0')] });
    expect(r.basis).toBe('snapshot');
    expect(Number.isFinite(r.value)).toBe(true);
  });

  test('unparseable equity → falls back to the snapshot', () => {
    const r = grossLeverage(totals('10000', 3), { accounts: [acct('n/a')] });
    expect(r.basis).toBe('snapshot');
  });

  test('neither live nor snapshot → defaults entirely (the page shows —, not 0x)', () => {
    const r = grossLeverage(totals('10000'), { accounts: [] });
    expect(r.basis).toBe('none');
    expect(r.value).toBeUndefined();
  });

  test('portfolio not back yet → falls back to the snapshot, not default', () => {
    const r = grossLeverage(totals('10000', 2), undefined);
    expect(r.basis).toBe('snapshot');
    expect(r.value).toBe(2);
  });

  test('totals not back yet → default (no numerator, no ratio)', () => {
    expect(grossLeverage(undefined, { accounts: [acct('5000')] }).basis).toBe(
      'none',
    );
  });

  test('unparseable numerator → falls back to the snapshot instead of computing NaN', () => {
    const r = grossLeverage(totals('', 3), { accounts: [acct('5000')] });
    expect(r.basis).toBe('snapshot');
  });
});
