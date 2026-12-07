import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const PKG_DIR = join(import.meta.dir, '../packages/tpsl-domain');
const SRC_DIR = join(PKG_DIR, 'src');

const ALLOWED_BARE_IMPORTS = new Set([
  '@hoko/db',
  '@hoko/schemas',
  'drizzle-orm',
  'zod',
  'bun:test',
]);

function stripComments(source: string): string {
  let out = '';
  let i = 0;
  let quote: string | null = null;
  while (i < source.length) {
    const c = source[i] as string;
    const next = source[i + 1];
    if (quote) {
      if (c === '\\') {
        out += `${c}${next ?? ''}`;
        i += 2;
        continue;
      }
      if (c === quote) quote = null;
      out += c;
      i += 1;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') {
      quote = c;
      out += c;
      i += 1;
      continue;
    }
    if (c === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2);
      i = end === -1 ? source.length : end + 2;
      continue;
    }
    if (c === '/' && next === '/') {
      const end = source.indexOf('\n', i);
      i = end === -1 ? source.length : end;
      continue;
    }
    out += c;
    i += 1;
  }
  return out;
}

function importSpecifiers(source: string): string[] {
  const out: string[] = [];
  const re = /(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g;
  let m = re.exec(source);
  while (m) {
    if (m[1]) out.push(m[1]);
    m = re.exec(source);
  }
  return out;
}

function srcFiles(): string[] {
  return readdirSync(SRC_DIR, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.ts'))
    .map((f) => join(SRC_DIR, f));
}

const files = srcFiles();

describe('tpsl-domain package boundary: imports no apps/*', () => {
  test('source directory is non-empty (prevents all cases passing vacuously on a wrong glob)', () => {
    expect(files.length).toBeGreaterThan(3);
  });

  test.each(files.map((f) => [f.slice(PKG_DIR.length + 1), f]))(
    '%s 的每一条 import 都在白名单或包内相对路径',
    (_rel, file) => {
      const src = stripComments(readFileSync(file, 'utf8'));
      for (const spec of importSpecifiers(src)) {
        if (spec.startsWith('node:')) continue;
        if (spec.startsWith('.')) {
          expect(spec).not.toContain('..');
          continue;
        }
        expect(ALLOWED_BARE_IMPORTS).toContain(spec);
      }
    },
  );

  test('package.json dependencies contain no app', () => {
    const pkg = JSON.parse(
      readFileSync(join(PKG_DIR, 'package.json'), 'utf8'),
    ) as { dependencies?: Record<string, string> };
    for (const dep of Object.keys(pkg.dependencies ?? {})) {
      expect(dep).not.toMatch(/^@hoko\/(api|engine|web|jobs|website)$/);
    }
  });
});

describe('tpsl-domain package boundary: holds no db / redis singletons', () => {
  test.each(files.map((f) => [f.slice(PKG_DIR.length + 1), f]))(
    '%s 不自建连接（createDb / postgres() / drizzle()）',
    (_rel, file) => {
      const src = stripComments(readFileSync(file, 'utf8'));
      expect(src).not.toMatch(/\bcreateDb\s*\(/);
      expect(src).not.toMatch(/\bdrizzle\s*\(/);
      expect(src).not.toMatch(/\bpostgres\s*\(/);
    },
  );

  test('does not know Redis (locks are always injected via an interface)', () => {
    for (const file of files) {
      const src = stripComments(readFileSync(file, 'utf8'));
      expect(src).not.toMatch(/\bfrom\s+['"]ioredis['"]/);
      expect(src).not.toMatch(/\bnew\s+Redis\b/);
    }
  });

  test('exported signatures of transactional modules take db/tx as a parameter', () => {
    for (const name of ['amend.ts', 'child-orders.ts', 'propagation.ts']) {
      const src = stripComments(readFileSync(join(SRC_DIR, name), 'utf8'));
      expect(src).toMatch(/\b(db|tx)\s*:/);
    }
  });
});
