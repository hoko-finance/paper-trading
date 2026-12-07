import { describe, expect, test } from 'bun:test';
import {
  accountModeBlockerLines,
  accountModeGateText,
  PERP_ACCOUNT_MODE_TEXT,
  PERP_BITGET_ACCOUNT_MODE_TEXT,
} from './perp-orders';

describe('accountModeGateText (#217)', () => {
  test('Bitget: says upgrade to the unified account; no made-up App menu path', () => {
    const { hint, guide } = accountModeGateText('bitget', '经典账户');
    expect(hint).toBe(PERP_BITGET_ACCOUNT_MODE_TEXT);
    expect(hint).toContain('Bitget');
    expect(guide).toBeUndefined();
  });

  test('OKX: unchanged (hint + App path)', () => {
    const { hint, guide } = accountModeGateText('okx', '现货模式');
    expect(hint).toBe(PERP_ACCOUNT_MODE_TEXT);
    expect(guide).toContain('OKX');
  });

  test('other exchanges: generic copy including the mode name', () => {
    const { hint, guide } = accountModeGateText('deribit', 'X');
    expect(hint).toContain('X');
    expect(guide).toBeDefined();
  });
});

describe('accountModeBlockerLines (#218)', () => {
  test('one line per category with an action, in input order (already sorted by the adapter)', () => {
    const { actions, compliance } = accountModeBlockerLines([
      'open_orders',
      'option_positions',
      'borrowings',
    ]);
    expect(actions).toHaveLength(3);
    expect(new Set(actions).size).toBe(3);
    expect(compliance).toBe(false);
  });

  test('other / absent → no list, the gate card falls back to just the exchange path', () => {
    expect(accountModeBlockerLines(['other']).actions).toEqual([]);
    expect(accountModeBlockerLines(undefined)).toEqual({
      actions: [],
      compliance: false,
    });
  });

  test('compliance restrictions are not actions the user can take: kept out of the list, flagged separately', () => {
    const r = accountModeBlockerLines(['compliance']);
    expect(r.actions).toEqual([]);
    expect(r.compliance).toBe(true);
  });
});
