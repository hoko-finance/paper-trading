import { describe, expect, test } from 'bun:test';
import {
  type ApiKeyCheckResult,
  isIpRejection,
  missingEgressIps,
  reasonDetail,
} from './account';

const check = (over: Partial<ApiKeyCheckResult> = {}): ApiKeyCheckResult => ({
  valid: true,
  permissions: { read: true, trade: true, withdraw: false },
  ipWhitelisted: true,
  ipWhitelist: { entries: ['1.1.1.1', '2.2.2.2'], complete: true },
  ...over,
});

describe('missingEgressIps', () => {
  test('whitelist configured and complete → reports our missing IPs (grounds for blocking)', () => {
    expect(missingEgressIps(check(), ['1.1.1.1', '3.3.3.3'])).toEqual([
      '3.3.3.3',
    ]);
  });

  test('all our IPs in the whitelist → empty', () => {
    expect(missingEgressIps(check(), ['1.1.1.1', '2.2.2.2'])).toEqual([]);
  });

  test('our egress IP not configured (VITE_EGRESS_IP empty) → nothing to compare, empty', () => {
    expect(missingEgressIps(check(), [])).toEqual([]);
  });

  test('user has no whitelist → warn only, no block (product decision), empty', () => {
    expect(
      missingEgressIps(
        check({ ipWhitelisted: false, ipWhitelist: undefined }),
        ['3.3.3.3'],
      ),
    ).toEqual([]);
    expect(
      missingEgressIps(
        check({ ipWhitelisted: 'unknown', ipWhitelist: undefined }),
        ['3.3.3.3'],
      ),
    ).toEqual([]);
  });

  test('upstream gave no raw entries → cannot judge, empty', () => {
    expect(
      missingEgressIps(check({ ipWhitelist: undefined }), ['3.3.3.3']),
    ).toEqual([]);
  });

  test('list not guaranteed complete (Deribit scope ip: token) → cannot judge, empty', () => {
    expect(
      missingEgressIps(
        check({ ipWhitelist: { entries: ['1.1.1.1'], complete: false } }),
        ['3.3.3.3'],
      ),
    ).toEqual([]);
  });

  test('whitelist contains a range/CIDR → our IP may be covered, cannot judge, empty', () => {
    expect(
      missingEgressIps(
        check({ ipWhitelist: { entries: ['3.3.3.0/24'], complete: true } }),
        ['3.3.3.3'],
      ),
    ).toEqual([]);
  });

  test('contains a range but our IPs are each listed → unaffected, still not missing', () => {
    expect(
      missingEgressIps(
        check({
          ipWhitelist: { entries: ['3.3.3.0/24', '3.3.3.3'], complete: true },
        }),
        ['3.3.3.3'],
      ),
    ).toEqual([]);
  });

  test('IPv6 literals are treated as single IPs, not as ranges because of the colons', () => {
    expect(
      missingEgressIps(
        check({ ipWhitelist: { entries: ['2001:db8::1'], complete: true } }),
        ['2001:db8::2'],
      ),
    ).toEqual(['2001:db8::2']);
  });

  test('whitespace around both entries and config values is ignored', () => {
    expect(
      missingEgressIps(
        check({ ipWhitelist: { entries: [' 1.1.1.1 ', ''], complete: true } }),
        [' 1.1.1.1 '],
      ),
    ).toEqual([]);
  });
});

describe('isIpRejection: "IP not whitelisted" kept separate from "key invalid" (#407)', () => {
  test('OKX 50110 / Bitget 40018 recognized by code', () => {
    expect(isIpRejection('okx', '50110')).toBe(true);
    expect(isIpRejection('bitget', '40018')).toBe(true);
    expect(isIpRejection('okx', '50111')).toBe(false);
    expect(isIpRejection('bitget', '40037')).toBe(false);
    expect(isIpRejection('bitget', '50110')).toBe(false);
  });

  test('Deribit 13009 is a shared code: only reason bad_ip counts as an IP rejection', () => {
    expect(isIpRejection('deribit', '13009', 'bad_ip')).toBe(true);
    expect(isIpRejection('deribit', '13009')).toBe(false);
    expect(isIpRejection('deribit', '13009', 'invalid_token')).toBe(false);
    expect(isIpRejection('deribit', '13004', 'bad_ip')).toBe(false);
  });

  test('reasonDetail lets through only short machine-readable codes, always dropping upstream free text', () => {
    expect(reasonDetail('bad_ip')).toBe('bad_ip');
    expect(reasonDetail(undefined)).toBeUndefined();
    expect(reasonDetail('must conform to tick size (price)')).toBeUndefined();
  });
});
