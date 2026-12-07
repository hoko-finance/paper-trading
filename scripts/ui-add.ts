#!/usr/bin/env bun

import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const SHADCN = 'shadcn@4.21.0';
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const UI_DIR = join(ROOT, 'packages/ui');
const SRC_DIR = join(UI_DIR, 'src');
const PKG = '@hoko/ui';

function targetUnderSrc(specifier: string): string | null {
  if (specifier === 'cn') return 'lib/utils';
  for (const dir of ['components', 'lib', 'hooks']) {
    const prefix = `${PKG}/${dir}/`;
    if (specifier.startsWith(prefix)) {
      return `${dir}/${specifier.slice(prefix.length)}`;
    }
  }
  return null;
}

export function rewriteImports(source: string, fileUnderSrc: string): string {
  const fromDir = dirname(fileUnderSrc);
  return source.replace(
    /(\bfrom\s+|\bimport\s+|\bimport\(\s*)(['"])([^'"]+)\2/g,
    (whole, lead: string, quote: string, specifier: string) => {
      const target = targetUnderSrc(specifier);
      if (target === null) return whole;
      let rel = relative(fromDir, target).split('\\').join('/');
      if (!rel.startsWith('.')) rel = `./${rel}`;
      return `${lead}${quote}${rel}${quote}`;
    },
  );
}

function snapshot(dir: string, out = new Map<string, string>()) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) snapshot(p, out);
    else if (/\.(tsx?|jsx?)$/.test(name)) out.set(p, readFileSync(p, 'utf8'));
  }
  return out;
}

function run(cmd: string[], cwd: string) {
  const [bin, ...args] = cmd as [string, ...string[]];
  const r = spawnSync(bin, args, { cwd, stdio: 'inherit' });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

function main(args: string[]) {
  if (args.length === 0) {
    console.error('用法：bun run ui:add <组件名…> [shadcn add 的其它参数]');
    process.exit(1);
  }
  const before = snapshot(SRC_DIR);
  run(['bunx', '--bun', SHADCN, 'add', ...args], UI_DIR);

  const touched: string[] = [];
  for (const [file, content] of snapshot(SRC_DIR)) {
    if (before.get(file) === content) continue;
    const next = rewriteImports(content, relative(SRC_DIR, file));
    if (next !== content) writeFileSync(file, next);
    touched.push(file);
  }

  const pkgPath = join(UI_DIR, 'package.json');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  const stillUsesCn = [...snapshot(SRC_DIR).values()].some((s) =>
    /\bfrom\s+['"]cn['"]/.test(s),
  );
  if (pkg.dependencies?.cn && !stillUsesCn) {
    const { cn: _dropped, ...rest } = pkg.dependencies;
    pkg.dependencies = rest;
    writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
    run(['bun', 'install'], ROOT);
  }

  if (touched.length > 0) {
    run(
      [
        'bunx',
        'biome',
        'lint',
        '--write',
        '--unsafe',
        '--only=nursery/useSortedClasses',
        ...touched,
      ],
      ROOT,
    );
    run(['bunx', 'biome', 'check', '--write', ...touched], ROOT);
    console.log(
      `\n改动了：\n${touched.map((f) => `  ${relative(ROOT, f)}`).join('\n')}` +
        '\n别忘了在 packages/ui/src/index.ts 里导出新组件；web 只从 @hoko/ui 取。',
    );
  }
}

if (import.meta.main) main(process.argv.slice(2));
