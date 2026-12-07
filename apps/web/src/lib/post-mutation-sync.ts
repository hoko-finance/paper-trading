export type SyncMarket = 'perp' | 'option';

const NO_SYNC_PREFIXES = [
  'tpsl_template_',
  'tpsl_propagate',
  'exchange_unbind',
] as const;

const BOTH_MARKETS_PREFIXES = ['activity_', 'tpsl_amend'] as const;

export function syncMarketsFor(mutationKey: unknown): SyncMarket[] {
  const name = Array.isArray(mutationKey) ? mutationKey[0] : undefined;
  if (typeof name !== 'string') return [];
  if (NO_SYNC_PREFIXES.some((p) => name.startsWith(p))) return [];
  if (BOTH_MARKETS_PREFIXES.some((p) => name.startsWith(p))) {
    return ['perp', 'option'];
  }
  if (name.startsWith('perp_')) return ['perp'];
  if (name.startsWith('option_') || name.startsWith('tpsl_')) return ['option'];
  return [];
}
