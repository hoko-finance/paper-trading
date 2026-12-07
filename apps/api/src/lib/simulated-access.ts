import { devAuthDid, fetchPrivyEmails } from '../middleware/auth';
import { devFallbacksEnabled } from './env';

let cachedRaw: string | undefined;
let cachedEmails = new Set<string>();

function allowedEmails(): ReadonlySet<string> {
  const raw = process.env.SIMULATED_ALLOWED_EMAILS ?? '';
  if (raw !== cachedRaw) {
    cachedRaw = raw;
    cachedEmails = new Set(
      raw
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean),
    );
  }
  return cachedEmails;
}

export function isSimulatedAllowedEmail(email: string): boolean {
  const normalized = email.trim().toLowerCase();
  return normalized !== '' && allowedEmails().has(normalized);
}

const TTL_MS = 5 * 60_000;
const MAX_ENTRIES = 1000;
const cache = new Map<string, { allowed: boolean; expiresAt: number }>();

export async function canBindSimulated(privyDid: string): Promise<boolean> {
  if (devFallbacksEnabled && privyDid === devAuthDid) return true;

  const hit = cache.get(privyDid);
  if (hit && hit.expiresAt > Date.now()) return hit.allowed;

  const emails = await fetchPrivyEmails(privyDid);
  if (emails === null) return false;

  const allowed = emails.some(isSimulatedAllowedEmail);
  if (cache.size >= MAX_ENTRIES) cache.clear();
  cache.set(privyDid, { allowed, expiresAt: Date.now() + TTL_MS });
  return allowed;
}
