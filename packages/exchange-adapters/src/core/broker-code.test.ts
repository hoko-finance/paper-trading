import { describe, expect, test } from 'bun:test';
import {
  brokerCodeEnv,
  DEFAULT_BROKER_CODES,
  OKX_BROKER_CODE_RE,
} from './broker-code';

describe('broker code: falls back to the Hoko default code when unset (#892, changed 2026-10-14)', () => {
  test('unset → Hoko default code; Deribit has no default code', () => {
    expect(brokerCodeEnv('okx').parse(undefined)).toBe('3ff944e01c2bBCDE');
    expect(brokerCodeEnv('bitget').parse(undefined)).toBe('eer21');
    expect(brokerCodeEnv('deribit').parse(undefined)).toBe('');
  });

  test('empty / whitespace-only → also falls back to the Hoko default code (does not turn attribution off)', () => {
    expect(brokerCodeEnv('okx').parse('')).toBe('3ff944e01c2bBCDE');
    expect(brokerCodeEnv('bitget').parse('')).toBe('eer21');
    expect(brokerCodeEnv('okx').parse('  ')).toBe('3ff944e01c2bBCDE');
    expect(brokerCodeEnv('bitget').parse('\t')).toBe('eer21');
    expect(brokerCodeEnv('deribit').parse('')).toBe('');
  });

  test('value set → overrides', () => {
    expect(brokerCodeEnv('okx').parse('abc123DEF')).toBe('abc123DEF');
    expect(brokerCodeEnv('okx').parse(' abc123DEF ')).toBe('abc123DEF');
    expect(brokerCodeEnv('bitget').parse('zz9')).toBe('zz9');
  });

  test('OKX code violating the tag rule (1-16 alphanumerics) → rejected at parse time, not at the first order', () => {
    expect(brokerCodeEnv('okx').safeParse('has-dash').success).toBe(false);
    expect(brokerCodeEnv('okx').safeParse('a'.repeat(17)).success).toBe(false);
  });

  test('default OKX code is valid, and ≤ 32 when joined with a 14-char business id', () => {
    expect(OKX_BROKER_CODE_RE.test(DEFAULT_BROKER_CODES.okx)).toBe(true);
    expect(DEFAULT_BROKER_CODES.okx.length + 14).toBeLessThanOrEqual(32);
  });
});
