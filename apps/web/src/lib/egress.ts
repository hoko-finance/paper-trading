import { type ExchangeAccount, missingEgressIps } from '@hoko/schemas';

export const EGRESS_IPS = (
  (import.meta.env.VITE_EGRESS_IP as string | undefined) ?? ''
)
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

export function missingIpsFor(account: ExchangeAccount): string[] {
  return account.check ? missingEgressIps(account.check, EGRESS_IPS) : [];
}

export function mergeMissingIps(accounts: ExchangeAccount[]): string[] {
  return [...new Set(accounts.flatMap(missingIpsFor))];
}
