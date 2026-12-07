import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { ttlToMinutes } from '../apps/web/src/lib/ttl';

describe('ttlToMinutes', () => {
  test('converts by unit, hours times 60', () => {
    expect(ttlToMinutes('30', 'min')).toBe(30);
    expect(ttlToMinutes('2', 'hour')).toBe(120);
  });

  test('empty / 0 / invalid all return undefined (= no expiry)', () => {
    for (const v of ['', '0', 'abc']) {
      expect(ttlToMinutes(v, 'min')).toBeUndefined();
      expect(ttlToMinutes(v, 'hour')).toBeUndefined();
    }
  });
});

describe('TtlRemaining stop criterion', () => {
  test('stops only when next <= 0; the last minute switches to sleeping until the moment of expiry', async () => {
    const src = await readFile(
      'apps/web/src/components/ttl-remaining.tsx',
      'utf-8',
    );
    expect(src).toContain('if (next <= 0) return;');
    expect(src).toContain('next <= 60_000 ? next : 30_000');
    expect(src).not.toContain('if (next <= 60_000) clearInterval');
    expect(src).toContain("t('perp-expired-cancelling')");
  });
});
