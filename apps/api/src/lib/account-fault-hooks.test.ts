import { describe, expect, test } from 'bun:test';
import { autoSyncBlockedBy } from './account-fault-hooks';

describe('autoSyncBlockedBy', () => {
  const now = Date.now();
  const faulty = {
    id: 'a',
    authFaultCode: 'ip_rejected',
    authFaultLastAt: new Date(now - 30_000),
    authFaultCount: 1,
  };

  test('auto-sync within the fault backoff window is blocked and returns the fault code (the panel still shows the reason)', () => {
    expect(autoSyncBlockedBy(faulty, undefined)).toBe('ip_rejected');
    expect(autoSyncBlockedBy(faulty, false)).toBe('ip_rejected');
  });

  test('user clicking "Sync" (force) always passes through: after a fix, one click should show the result', () => {
    expect(autoSyncBlockedBy(faulty, true)).toBeUndefined();
  });

  test('once the backoff window passes, one attempt is allowed (a success ends the fault period)', () => {
    expect(
      autoSyncBlockedBy(
        { ...faulty, authFaultLastAt: new Date(now - 61_000) },
        undefined,
      ),
    ).toBeUndefined();
  });

  test('a healthy account is never blocked', () => {
    expect(
      autoSyncBlockedBy(
        {
          id: 'a',
          authFaultCode: null,
          authFaultLastAt: null,
          authFaultCount: 0,
        },
        undefined,
      ),
    ).toBeUndefined();
  });
});
