import { describe, expect, test } from 'bun:test';
import { hokoEditionEnv } from '@hoko/schemas';
import { envSchema } from './env';

describe('engine env: master keyring startup validation (#675)', () => {
  const base = { ...process.env };
  const k = (n: number) => Buffer.alloc(32, n).toString('base64');

  test('malformed retired-key table → refuses to start', () => {
    const r = envSchema.safeParse({ ...base, CREDENTIALS_RETIRED_KEYS: k(1) });
    expect(r.success).toBe(false);
  });

  test('allows a valid rotation config', () => {
    const r = envSchema.safeParse({
      ...base,
      KMS_KEY_ID: 'mk-new',
      CREDENTIALS_MASTER_KEY: k(2),
      CREDENTIALS_RETIRED_KEYS: `local-dev:${k(1)}`,
    });
    expect(r.success).toBe(true);
  });
});

describe('engine env: refuses to start when BUN_CONFIG_VERBOSE_FETCH is on (#682)', () => {
  const base = { ...process.env };
  test('curl → refused; 0 → allowed', () => {
    expect(
      envSchema.safeParse({ ...base, BUN_CONFIG_VERBOSE_FETCH: 'curl' })
        .success,
    ).toBe(false);
    expect(
      envSchema.safeParse({ ...base, BUN_CONFIG_VERBOSE_FETCH: '0' }).success,
    ).toBe(true);
  });
});

describe('engine env: BROKER_CODE_* unset / empty falls back to the default, a set value overrides (#892)', () => {
  const {
    BROKER_CODE_OKX: _o,
    BROKER_CODE_BITGET: _b,
    BROKER_CODE_DERIBIT: _d,
    ...unset
  } = process.env;

  test('unset → Hoko default code (Deribit has no default code)', () => {
    const e = envSchema.parse(unset);
    expect(e.BROKER_CODE_OKX).toBe('3ff944e01c2bBCDE');
    expect(e.BROKER_CODE_BITGET).toBe('eer21');
    expect(e.BROKER_CODE_DERIBIT).toBe('');
  });

  test('set to empty / whitespace → also falls back to the Hoko default code (changed 2026-10-14: empty no longer turns attribution off)', () => {
    const e = envSchema.parse({
      ...unset,
      BROKER_CODE_OKX: '',
      BROKER_CODE_BITGET: '  ',
      BROKER_CODE_DERIBIT: '',
    });
    expect(e.BROKER_CODE_OKX).toBe('3ff944e01c2bBCDE');
    expect(e.BROKER_CODE_BITGET).toBe('eer21');
    expect(e.BROKER_CODE_DERIBIT).toBe('');
  });

  test('set value → overrides; an OKX code that breaks the tag rules refuses to start', () => {
    const e = envSchema.parse({
      ...unset,
      BROKER_CODE_OKX: 'mine123',
      BROKER_CODE_BITGET: 'bg1',
      BROKER_CODE_DERIBIT: 'drb',
    });
    expect(e.BROKER_CODE_OKX).toBe('mine123');
    expect(e.BROKER_CODE_BITGET).toBe('bg1');
    expect(e.BROKER_CODE_DERIBIT).toBe('drb');
    expect(
      envSchema.safeParse({ ...unset, BROKER_CODE_OKX: 'bad-code' }).success,
    ).toBe(false);
  });
});

describe('engine env: HOKO_EDITION (#893)', () => {
  const { HOKO_EDITION: _e, ...unset } = process.env;

  const seamDefault = hokoEditionEnv().parse(undefined);

  test('unset / empty string → seam default', () => {
    expect(['cloud', 'oss']).toContain(seamDefault);
    expect(envSchema.parse(unset).HOKO_EDITION).toBe(seamDefault);
    expect(envSchema.parse({ ...unset, HOKO_EDITION: '' }).HOKO_EDITION).toBe(
      seamDefault,
    );
  });

  test('explicit oss / cloud takes effect; unknown values refuse to start', () => {
    expect(
      envSchema.parse({ ...unset, HOKO_EDITION: 'oss' }).HOKO_EDITION,
    ).toBe('oss');
    expect(
      envSchema.parse({ ...unset, HOKO_EDITION: 'cloud' }).HOKO_EDITION,
    ).toBe('cloud');
    expect(
      envSchema.safeParse({ ...unset, HOKO_EDITION: 'cluod' }).success,
    ).toBe(false);
  });
});
