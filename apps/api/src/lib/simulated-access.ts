import { createEmailAllowlist } from './email-allowlist';

const allowlist = createEmailAllowlist('SIMULATED_ALLOWED_EMAILS');

export function isSimulatedAllowedEmail(email: string): boolean {
  return allowlist.isAllowedEmail(email);
}

export function canBindSimulated(privyDid: string): Promise<boolean> {
  return allowlist.isAllowed(privyDid);
}
