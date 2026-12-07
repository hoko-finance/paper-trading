import { describe, expect, it } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const ROOTS = [
  ...['web', 'website'].map((app) => `apps/${app}/src`),
  'packages/ui/src',
];

type Glue = { file: string; line: number; seam: string };

function findGlue(source: string, file = '<inline>'): Glue[] {
  const src = source.replace(/''/g, '  ');
  const re = /'([^'\n]*)'([\w\s.!()?:+&|[\]=<>'-]*?)'([^'\n]*)'/g;
  const out: Glue[] = [];
  let m = re.exec(src);
  while (m) {
    const left = m[1] ?? '';
    const between = m[2] ?? '';
    const right = m[3] ?? '';
    const tail = left.at(-1);
    const head = right[0];
    if (
      between.includes('+') &&
      tail &&
      head &&
      !/\s/.test(tail) &&
      !/\s/.test(head)
    ) {
      out.push({
        file,
        line: src.slice(0, m.index).split('\n').length,
        seam: `${left.slice(-24)}⟪${tail}${head}⟫${right.slice(0, 24)}`,
      });
    }
    m = re.exec(src);
  }
  return out;
}

function sourceFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d)) {
      const p = join(d, e);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.tsx?$/.test(p) && !/\.test\.tsx?$/.test(p)) out.push(p);
    }
  };
  try {
    walk(root);
  } catch {}
  return out;
}

describe('class name string concatenation must not glue tokens together', () => {
  it('the probe catches concatenations with no space on either side of the seam', () => {
    const bad = [
      "'flex px-3 py-2'",
      "(on ? 'border-up' : 'border-input')",
    ].join(' + ');
    expect(findGlue(bad).map((g) => g.seam)).toEqual([
      'flex px-3 py-2⟪2b⟫border-up',
    ]);
  });

  it('the probe does not count concatenations that already have a space as glued', () => {
    const ok = [
      "'flex px-3 py-2 '",
      "(on ? 'border-up' : 'border-input')",
    ].join(' + ');
    expect(findGlue(ok)).toEqual([]);
  });

  it('zero glued concatenations across the repo source', () => {
    const hits = ROOTS.flatMap((r) =>
      sourceFiles(r).flatMap((f) => findGlue(readFileSync(f, 'utf8'), f)),
    );
    expect(hits.map((h) => `${h.file}:${h.line}  ${h.seam}`)).toEqual([]);
  });
});
