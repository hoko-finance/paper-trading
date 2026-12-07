import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const SRC = path.resolve(import.meta.dirname, '..');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [full] : [];
  });
}

describe('Privy enters only via the lazily loaded bridge', () => {
  const files = sourceFiles(SRC);

  test('only privy-bridge.tsx has a runtime import of @privy-io/react-auth', () => {
    const importers = files.filter((f) =>
      /^import(?!\s+type\b)[^;]*?from\s+'@privy-io\/react-auth'/m.test(
        readFileSync(f, 'utf8'),
      ),
    );
    expect(importers.map((f) => path.relative(SRC, f))).toEqual([
      'privy-bridge.tsx',
    ]);
  });

  test('privy-bridge is never statically imported; only providers.tsx imports it dynamically', () => {
    const staticRefs = files.filter((f) =>
      /^import[^;]*?from\s+'(?:\.\/|@\/|\.\.\/)+privy-bridge'/m.test(
        readFileSync(f, 'utf8'),
      ),
    );
    expect(staticRefs).toEqual([]);
    const dynamicRefs = files.filter((f) =>
      /import\(\s*'(?:\.\/|@\/)privy-bridge'\s*\)/.test(
        readFileSync(f, 'utf8'),
      ),
    );
    expect(dynamicRefs.map((f) => path.relative(SRC, f))).toEqual([
      'providers.tsx',
    ]);
  });
});
