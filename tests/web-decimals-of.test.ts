import { describe, expect, test } from 'bun:test';
import { decimalsOf } from '../apps/web/src/lib/price-format';

describe('decimalsOf', () => {
  test('decimal strings counted by the decimal point (the part where both implementations always agreed)', () => {
    expect(decimalsOf('0.0001')).toBe(4);
    expect(decimalsOf('0.0005')).toBe(4);
    expect(decimalsOf('0.1')).toBe(1);
    expect(decimalsOf('1')).toBe(0);
    expect(decimalsOf('5')).toBe(0);
    expect(decimalsOf('0.00010')).toBe(5);
  });

  test('scientific notation must not count as 0 places', () => {
    expect(String(1e-7)).toBe('1e-7');
    expect(decimalsOf('1e-7')).toBe(7);
    expect(decimalsOf(1e-7)).toBe(7);
    expect(decimalsOf('2.5e-7')).toBe(8);
    expect(decimalsOf('1E-7')).toBe(7);
  });

  test('absent and blank: gives 0 rather than NaN/throwing', () => {
    expect(decimalsOf(undefined)).toBe(0);
    expect(decimalsOf('')).toBe(0);
    expect(decimalsOf(' 0.001 ')).toBe(3);
  });
});

describe('a single definition across the repo', () => {
  const HOME: Record<string, string> = {
    decimalsOf: 'lib/price-format.ts',
    snapToStep: 'lib/grid.ts',
    snapToStepAtLeastOne: 'lib/grid.ts',
    floorToStep: 'lib/grid.ts',
  };

  test.each(Object.keys(HOME))(
    '%s is defined only in the canonical place',
    async (fn) => {
      const root = new URL('../apps/web/src/', import.meta.url);
      const glob = new Bun.Glob('**/*.{ts,tsx}');
      const hits: string[] = [];
      for await (const rel of glob.scan({ cwd: Bun.fileURLToPath(root) })) {
        const src = await Bun.file(new URL(rel, root)).text();
        const code = src
          .replace(/\/\*[\s\S]*?\*\//g, '')
          .replace(/^\s*\/\/.*$/gm, '');
        const decl = new RegExp(
          `function\\s+${fn}\\b|(?:const|let|var)\\s+${fn}\\s*[=:]`,
        );
        if (decl.test(code)) hits.push(rel);
      }
      expect(hits.sort()).toEqual([HOME[fn] as string]);
    },
  );
});
