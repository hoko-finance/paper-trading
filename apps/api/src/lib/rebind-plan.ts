export interface RebindExisting {
  status: 'active' | 'invalid' | 'unbound';
  exchangeAccountRef: string | null;
  simulated: boolean;
}

export type RebindPlan =
  | { reject: 'live_to_sim_forbidden' | 'clear_confirm_required' }
  | { action: 'bind' }
  | { action: 'reuse'; clearReason: 'sim->live' | 'rebind-after-unbind' | null }
  | { action: 'cutover'; displaces: 'active' | 'parked' };

export function isSameExchangeAccount(
  existing: RebindExisting | undefined,
  checkAccountId: string | undefined,
): boolean {
  return !!checkAccountId && existing?.exchangeAccountRef === checkAccountId;
}

export function planRebind(input: {
  existing?: RebindExisting;
  checkAccountId?: string;
  simulated: boolean;
  confirmClear: boolean;
  multi?: boolean;
}): RebindPlan {
  const { existing, checkAccountId, simulated, confirmClear } = input;
  if (!existing) return { action: 'bind' };

  const envSwitched = existing.simulated !== simulated;
  const sameAccount = isSameExchangeAccount(existing, checkAccountId);

  if (input.multi) {
    if (!sameAccount || envSwitched) return { action: 'bind' };
    return { action: 'reuse', clearReason: null };
  }

  if (existing.status !== 'unbound') {
    if (envSwitched) {
      if (!existing.simulated) return { reject: 'live_to_sim_forbidden' };
      if (!confirmClear) return { reject: 'clear_confirm_required' };
      return { action: 'reuse', clearReason: 'sim->live' };
    }
    if (sameAccount) return { action: 'reuse', clearReason: null };
    return { action: 'cutover', displaces: 'active' };
  }

  if (envSwitched)
    return { action: 'reuse', clearReason: 'rebind-after-unbind' };
  if (sameAccount) return { action: 'reuse', clearReason: null };
  return { action: 'cutover', displaces: 'parked' };
}

export interface AccountCounts {
  sameExchange: number;
  total: number;
}

export function accountLimitHit(
  counts: AccountCounts,
  limits: { perExchange: number; perUser: number },
  addsRow: boolean,
): { scope: 'exchange' | 'user'; max: number } | undefined {
  if (!addsRow) return undefined;
  if (counts.sameExchange >= limits.perExchange)
    return { scope: 'exchange', max: limits.perExchange };
  if (counts.total >= limits.perUser)
    return { scope: 'user', max: limits.perUser };
  return undefined;
}

export function planAddsRow(
  plan: Exclude<RebindPlan, { reject: string }>,
  existing: RebindExisting | undefined,
): boolean {
  if (plan.action === 'bind') return true;
  if (plan.action === 'cutover') return plan.displaces === 'parked';
  return existing?.status === 'unbound';
}
