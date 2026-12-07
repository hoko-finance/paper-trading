import { describe, expect, test } from 'bun:test';
import {
  accountLimitHit,
  planAddsRow,
  planRebind,
  type RebindExisting,
} from './rebind-plan';

const LIVE_A: RebindExisting = {
  status: 'active',
  exchangeAccountRef: 'uid-A',
  simulated: false,
};
const SIM_A: RebindExisting = { ...LIVE_A, simulated: true };

const plan = (over: Partial<Parameters<typeof planRebind>[0]>) =>
  planRebind({ simulated: false, confirmClear: false, ...over });

describe('planRebind: no existing row', () => {
  test('first binding → inserts a row directly', () => {
    expect(plan({ checkAccountId: 'uid-A' })).toEqual({ action: 'bind' });
  });
});

describe('planRebind: active row + same environment', () => {
  test('same account with a new Key → reused in place, no data cleared', () => {
    expect(plan({ existing: LIVE_A, checkAccountId: 'uid-A' })).toEqual({
      action: 'reuse',
      clearReason: null,
    });
  });

  test('switched to another account → cutover, never reused in place', () => {
    expect(plan({ existing: LIVE_A, checkAccountId: 'uid-B' })).toEqual({
      action: 'cutover',
      displaces: 'active',
    });
  });

  test('exchange returned no account id → undeterminable, treated as "different account" with cutover', () => {
    expect(plan({ existing: LIVE_A })).toEqual({
      action: 'cutover',
      displaces: 'active',
    });
  });

  test('legacy row never recorded an account id → likewise treated as "different account" with cutover', () => {
    expect(
      plan({
        existing: { ...LIVE_A, exchangeAccountRef: null },
        checkAccountId: 'uid-A',
      }),
    ).toEqual({ action: 'cutover', displaces: 'active' });
  });

  test('account ids missing on both sides cannot be treated as the same either', () => {
    expect(plan({ existing: { ...LIVE_A, exchangeAccountRef: null } })).toEqual(
      {
        action: 'cutover',
        displaces: 'active',
      },
    );
  });

  test('rows with status=invalid are also "active rows", replaced by cutover', () => {
    expect(
      plan({
        existing: { ...LIVE_A, status: 'invalid' },
        checkAccountId: 'uid-B',
      }),
    ).toEqual({ action: 'cutover', displaces: 'active' });
  });
});

describe('planRebind: active row + environment change', () => {
  test('live → demo: always rejected (no confirmation dialog)', () => {
    expect(
      plan({ existing: LIVE_A, checkAccountId: 'uid-A', simulated: true }),
    ).toEqual({ reject: 'live_to_sim_forbidden' });
  });

  test('live → demo: still rejected with a different account, never turned into cutover', () => {
    expect(
      plan({ existing: LIVE_A, checkAccountId: 'uid-B', simulated: true }),
    ).toEqual({ reject: 'live_to_sim_forbidden' });
  });

  test('demo → live unconfirmed: the user must first confirm clearing', () => {
    expect(plan({ existing: SIM_A, checkAccountId: 'uid-A' })).toEqual({
      reject: 'clear_confirm_required',
    });
  });

  test('demo → live confirmed: clear + reuse in place', () => {
    expect(
      plan({ existing: SIM_A, checkAccountId: 'uid-A', confirmClear: true }),
    ).toEqual({ action: 'reuse', clearReason: 'sim->live' });
  });

  test('demo → live confirmed: even with a changed account id it still clears and reuses, not reclassified as cutover', () => {
    expect(
      plan({ existing: SIM_A, checkAccountId: 'uid-B', confirmClear: true }),
    ).toEqual({ action: 'reuse', clearReason: 'sim->live' });
  });
});

describe('planRebind: unbound row (rebinding after unbinding)', () => {
  const UNBOUND_A: RebindExisting = { ...LIVE_A, status: 'unbound' };

  test('rebinding the same account → reuses its own row (history and sync cursors continue)', () => {
    expect(plan({ existing: UNBOUND_A, checkAccountId: 'uid-A' })).toEqual({
      action: 'reuse',
      clearReason: null,
    });
  });

  test('binding a different account → cutover; but this action did not replace it, displaces=parked', () => {
    expect(plan({ existing: UNBOUND_A, checkAccountId: 'uid-B' })).toEqual({
      action: 'cutover',
      displaces: 'parked',
    });
  });

  test('rebinding with an environment change → reused but data from the old environment must be cleared', () => {
    expect(
      plan({
        existing: { ...UNBOUND_A, simulated: true },
        checkAccountId: 'uid-A',
      }),
    ).toEqual({ action: 'reuse', clearReason: 'rebind-after-unbind' });
  });

  test('environment change + account change: the clearing basis wins (once cleared, no attribution-domain pollution remains)', () => {
    expect(
      plan({
        existing: { ...UNBOUND_A, simulated: true },
        checkAccountId: 'uid-B',
      }),
    ).toEqual({ action: 'reuse', clearReason: 'rebind-after-unbind' });
  });
});

describe('planRebind: multi-account mode', () => {
  const multi = (over: Partial<Parameters<typeof planRebind>[0]>) =>
    plan({ multi: true, ...over });

  test('same uid, same environment → overwrites that row (Key change)', () => {
    expect(multi({ existing: LIVE_A, checkAccountId: 'uid-A' })).toEqual({
      action: 'reuse',
      clearReason: null,
    });
  });

  test('different uid → adds a row, no cutover (the old account stays active)', () => {
    expect(multi({ existing: LIVE_A, checkAccountId: 'uid-B' })).toEqual({
      action: 'bind',
    });
  });

  test('same uid with an environment change (OKX demo and live share a uid) → adds a row, neither rejected nor cleared', () => {
    expect(
      multi({ existing: LIVE_A, checkAccountId: 'uid-A', simulated: true }),
    ).toEqual({ action: 'bind' });
    expect(
      multi({ existing: SIM_A, checkAccountId: 'uid-A', simulated: false }),
    ).toEqual({ action: 'bind' });
  });

  test('rebinding the same account after unbinding → revives that row (history and cursors continue)', () => {
    expect(
      multi({
        existing: { ...LIVE_A, status: 'unbound' },
        checkAccountId: 'uid-A',
      }),
    ).toEqual({ action: 'reuse', clearReason: null });
  });
});

describe('row count limits (#831)', () => {
  const LIMITS = { perExchange: 5, perUser: 10 };

  test('5 rows already on the exchange → hits the per-exchange limit', () => {
    expect(
      accountLimitHit({ sameExchange: 5, total: 5 }, LIMITS, true),
    ).toEqual({ scope: 'exchange', max: 5 });
  });

  test('10 rows across all exchanges → hits the per-user limit', () => {
    expect(
      accountLimitHit({ sameExchange: 2, total: 10 }, LIMITS, true),
    ).toEqual({ scope: 'user', max: 10 });
  });

  test('when both are full, the per-exchange limit is reported first (more specific)', () => {
    expect(
      accountLimitHit({ sameExchange: 5, total: 10 }, LIMITS, true)?.scope,
    ).toBe('exchange');
  });

  test('not checked unless a row is added: legacy users already over the limit can still change their Key', () => {
    expect(
      accountLimitHit({ sameExchange: 9, total: 20 }, LIMITS, false),
    ).toBeUndefined();
    expect(
      accountLimitHit({ sameExchange: 4, total: 9 }, LIMITS, true),
    ).toBeUndefined();
  });

  test('which plans add a row', () => {
    const unbound = { ...LIVE_A, status: 'unbound' as const };
    expect(planAddsRow({ action: 'bind' }, undefined)).toBe(true);
    expect(planAddsRow({ action: 'reuse', clearReason: null }, LIVE_A)).toBe(
      false,
    );
    expect(planAddsRow({ action: 'reuse', clearReason: null }, unbound)).toBe(
      true,
    );
    expect(
      planAddsRow({ action: 'cutover', displaces: 'active' }, LIVE_A),
    ).toBe(false);
    expect(
      planAddsRow({ action: 'cutover', displaces: 'parked' }, unbound),
    ).toBe(true);
  });
});
