import {
  currentEngineTelemetryContext,
  setIdentityLookupForTest,
} from '../lib/telemetry-context';

export function stubIdentityLookup(): () => void {
  setIdentityLookupForTest({
    privyDid: async (userId) => `did:privy:${userId}`,
    accountOwner: async (accountId) => accountId.replace('acct-', 'user-'),
  });
  return () => setIdentityLookupForTest(undefined);
}

export const expectedContext = (accountId: string) => ({
  account_id: accountId,
  userId: `did:privy:${accountId.replace('acct-', 'user-')}`,
});

export async function contextAfter(ms: number) {
  await new Promise((r) => setTimeout(r, ms));
  return currentEngineTelemetryContext();
}

export function stubMethod(
  target: object,
  key: string,
  impl: (...args: never[]) => unknown,
): () => void {
  const t = target as Record<string, unknown>;
  const had = Object.hasOwn(t, key);
  const prev = t[key];
  t[key] = impl;
  return () => {
    if (had) t[key] = prev;
    else delete t[key];
  };
}
