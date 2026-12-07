import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { isSimulatedAllowedEmail } from './simulated-access';

const ORIGINAL = process.env.SIMULATED_ALLOWED_EMAILS;

function setAllowlist(raw: string | undefined): void {
  if (raw === undefined) delete process.env.SIMULATED_ALLOWED_EMAILS;
  else process.env.SIMULATED_ALLOWED_EMAILS = raw;
}

describe('isSimulatedAllowedEmail', () => {
  beforeAll(() => {
    setAllowlist(' Balcony.Six@gmail.com , nftvictor@gmail.com ,, ');
  });
  afterAll(() => setAllowlist(ORIGINAL));

  it('internal accounts on the allowlist pass (multiple emails comma-separated, empty items ignored)', () => {
    expect(isSimulatedAllowedEmail('balcony.six@gmail.com')).toBe(true);
    expect(isSimulatedAllowedEmail('nftvictor@gmail.com')).toBe(true);
  });

  it('case and leading/trailing whitespace do not affect the decision', () => {
    expect(isSimulatedAllowedEmail(' NFTVictor@Gmail.com ')).toBe(true);
  });

  it('anything off the list is rejected (including substrings / lookalike domains)', () => {
    expect(isSimulatedAllowedEmail('someone@gmail.com')).toBe(false);
    expect(isSimulatedAllowedEmail('nftvictor@gmail.com.evil.io')).toBe(false);
    expect(isSimulatedAllowedEmail('')).toBe(false);
  });

  it('config changes take effect immediately (the list is memoized by raw string, not fixed at evaluation time)', () => {
    setAllowlist('someone@gmail.com');
    expect(isSimulatedAllowedEmail('someone@gmail.com')).toBe(true);
    expect(isSimulatedAllowedEmail('nftvictor@gmail.com')).toBe(false);
  });

  it('unset or empty = empty list; every email is rejected', () => {
    for (const raw of [undefined, '', '   ', ',,']) {
      setAllowlist(raw);
      expect(isSimulatedAllowedEmail('nftvictor@gmail.com')).toBe(false);
      expect(isSimulatedAllowedEmail('')).toBe(false);
    }
  });
});
