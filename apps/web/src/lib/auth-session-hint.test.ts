import { afterEach, describe, expect, test } from 'bun:test';
import { setupDom } from '../test/dom';
import { mayHavePrivySession } from './auth';

setupDom();

describe('mayHavePrivySession', () => {
  afterEach(() => localStorage.clear());

  test('logged-out visitor (the keys measured in production) → no session', () => {
    localStorage.setItem('privy:caid', '"c"');
    localStorage.setItem('privy:connections', '[]');
    localStorage.setItem('privy:sent:app-id:123', '1');
    localStorage.setItem('ph_phc_x_posthog', '{}');
    expect(mayHavePrivySession()).toBe(false);
  });

  test.each([
    'privy:token',
    'privy:refresh_token',
    'privy:id-token',
    'privy:pat',
    'privy:did:privy:abc:token',
    'privy:did:privy:abc:refresh_token',
  ])('token key %s present → may have a session', (key) => {
    localStorage.setItem(key, '"t"');
    expect(mayHavePrivySession()).toBe(true);
  });

  test('OAuth redirect back (token not yet written) → treated as having a session, waits for the SDK', () => {
    expect(mayHavePrivySession('?privy_oauth_code=x&privy_oauth_state=y')).toBe(
      true,
    );
  });
});
