import { describe, expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';

const CORE = 'packages/exchange-adapters/src/core/client-order-id.ts';

const strip = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

async function scan(
  pick: (rel: string, code: string) => boolean,
  globPattern = '{apps,packages,tests,scripts}/**/*.{ts,tsx}',
): Promise<{ hits: string[]; scanned: number }> {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const glob = new Bun.Glob(globPattern);
  const hits: string[] = [];
  let scanned = 0;
  for await (const rel of glob.scan({ cwd: root })) {
    if (rel.includes('node_modules')) continue;
    if (/\.test\.tsx?$/.test(rel)) continue;
    scanned++;
    const src = await Bun.file(`${root}${rel}`).text();
    if (pick(rel, src)) hits.push(rel);
  }
  return { hits: hits.sort(), scanned };
}

describe('clientOrderId generation has a single source (#893)', () => {
  for (const name of ['generateClientOrderId', 'derivedClientOrderId']) {
    test(`${name} has a single definition (both function and const arrow forms are recognized)`, async () => {
      const decl = new RegExp(
        `(?:function\\s+${name}\\b|(?:const|let|var)\\s+${name}\\s*(?::[^=]*)?=)`,
      );
      const { hits, scanned } = await scan(
        (_rel, src) => src.includes(name) && decl.test(strip(src)),
      );
      expect(scanned).toBeGreaterThan(200);
      expect(hits).toEqual([CORE]);
    });
  }

  test('no other runtime source hand-builds the version prefix', async () => {
    const handRolled = /`hk\$\{|['"]hk['"]\s*\+/;
    const { hits, scanned } = await scan(
      (rel, src) => rel !== CORE && handRolled.test(strip(src)),
      '{apps,packages}/*/src/**/*.{ts,tsx}',
    );
    expect(scanned).toBeGreaterThan(200);
    expect(hits).toEqual([]);
  });
});
