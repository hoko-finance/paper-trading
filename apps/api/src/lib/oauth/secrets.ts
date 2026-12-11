import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { OAUTH_TOKEN_RANDOM_BYTES } from '@hoko/schemas';

export function mintSecret(prefix: string): string {
  return prefix + randomBytes(OAUTH_TOKEN_RANDOM_BYTES).toString('base64url');
}

export function hashSecret(plaintext: string): string {
  return createHash('sha256').update(plaintext).digest('hex');
}

export function mintDcrClientId(): string {
  return `dcr_${randomBytes(16).toString('base64url')}`;
}

const VERIFIER_RE = /^[A-Za-z0-9._~-]{43,128}$/;
export const S256_CHALLENGE_RE = /^[A-Za-z0-9_-]{43}$/;

export function pkceS256Matches(verifier: string, challenge: string): boolean {
  if (!VERIFIER_RE.test(verifier)) return false;
  const derived = Buffer.from(
    createHash('sha256').update(verifier).digest('base64url'),
  );
  const expected = Buffer.from(challenge);
  return (
    derived.length === expected.length && timingSafeEqual(derived, expected)
  );
}
