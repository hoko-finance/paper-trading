import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AuthError } from '@hoko/exchange-adapters';
import { authFailureCode } from './auth-failure';

describe('authFailureCode: auth failures split into "IP rejected" and "Key invalid" (#410)', () => {
  test('IP whitelist rejection on all three exchanges → ip_rejected', () => {
    expect(authFailureCode(new AuthError('okx', 'x', { code: '50110' }))).toBe(
      'ip_rejected',
    );
    expect(
      authFailureCode(new AuthError('bitget', 'x', { code: '40018' })),
    ).toBe('ip_rejected');
    expect(
      authFailureCode(
        new AuthError('deribit', 'x', { code: '13009', reason: 'bad_ip' }),
      ),
    ).toBe('ip_rejected');
  });

  test('other auth failures remain invalid_key (including Deribit 13009, which has no bad_ip)', () => {
    expect(authFailureCode(new AuthError('okx', 'x', { code: '50111' }))).toBe(
      'invalid_key',
    );
    expect(
      authFailureCode(new AuthError('deribit', 'x', { code: '13009' })),
    ).toBe('invalid_key');
    expect(authFailureCode(new AuthError('okx', 'http 401'))).toBe(
      'invalid_key',
    );
  });
});

describe('api source has no AuthError branch hardcoding invalid_key anymore', () => {
  const SRC = join(import.meta.dir, '..');
  const BARE =
    /instanceof AuthError\)?\s*(?:\{\s*)?(?:return\b[^;]*?|\?\s*)'invalid_key'/g;

  function sources(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
      const p = join(dir, d.name);
      if (d.isDirectory()) return sources(p);
      return /\.tsx?$/.test(d.name) && !/\.test\.tsx?$/.test(d.name) ? [p] : [];
    });
  }

  test('scans apps/api/src', () => {
    const hits = sources(SRC).flatMap((file) =>
      [...readFileSync(file, 'utf8').matchAll(BARE)].map(
        (m) => `${file.slice(SRC.length + 1)}: ${m[0].replace(/\s+/g, ' ')}`,
      ),
    );
    expect(hits).toEqual([]);
  });
});
