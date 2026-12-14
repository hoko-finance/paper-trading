import { devAuthDid, fetchPrivyEmails } from '../middleware/auth';
import { devFallbacksEnabled } from './env';

export interface EmailAllowlist {
  isAllowedEmail(email: string): boolean;
  isAllowed(privyDid: string): Promise<boolean>;
}

const TTL_MS = 5 * 60_000;
const MAX_ENTRIES = 1000;

export function createEmailAllowlist(
  envVar: string,
  fetchEmails: (
    privyDid: string,
  ) => Promise<string[] | null> = fetchPrivyEmails,
): EmailAllowlist {
  let cachedRaw: string | undefined;
  let cachedEmails = new Set<string>();
  const cache = new Map<string, { allowed: boolean; expiresAt: number }>();

  function allowedEmails(): ReadonlySet<string> {
    const raw = process.env[envVar] ?? '';
    if (raw !== cachedRaw) {
      cachedRaw = raw;
      cachedEmails = new Set(
        raw
          .split(',')
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean),
      );
      cache.clear();
    }
    return cachedEmails;
  }

  function isAllowedEmail(email: string): boolean {
    const normalized = email.trim().toLowerCase();
    return normalized !== '' && allowedEmails().has(normalized);
  }

  async function isAllowed(privyDid: string): Promise<boolean> {
    if (devFallbacksEnabled && privyDid === devAuthDid) return true;

    if (allowedEmails().size === 0) return false;
    const hit = cache.get(privyDid);
    if (hit && hit.expiresAt > Date.now()) return hit.allowed;

    const emails = await fetchEmails(privyDid);
    if (emails === null) return false;

    const allowed = emails.some(isAllowedEmail);
    if (cache.size >= MAX_ENTRIES) cache.clear();
    cache.set(privyDid, { allowed, expiresAt: Date.now() + TTL_MS });
    return allowed;
  }

  return { isAllowedEmail, isAllowed };
}
