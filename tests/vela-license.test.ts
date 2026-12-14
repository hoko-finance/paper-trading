import { describe, expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const REPO = join(import.meta.dir, '..');
const SELF = relative(REPO, import.meta.path);
const SCAN_ROOTS = ['apps', 'packages', 'scripts', 'tests'];
const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  'dev-dist',
  '.git',
  '.turbo',
  'public',
  'drizzle',
]);
const CODE_EXT = /\.(?:[cm]?[jt]sx?|css|html)$/;

function walk(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const files = SCAN_ROOTS.flatMap((r) => walk(join(REPO, r)))
  .map((p) => relative(REPO, p))
  .filter((f) => f !== SELF);

const inCloud = (file: string) => file.split(/[\\/]/).includes('cloud');

const isMarketsVenues = (file: string) =>
  file.replace(/\\/g, '/').endsWith('apps/web/src/lib/markets/venues.ts');

function luxalgoViolation(spec: string, file: string): string | undefined {
  if (!spec.startsWith('@luxalgo/')) return undefined;
  const [, pkg = '', ...sub] = spec.split('/');
  if (pkg === 'vela-pinets' || pkg.startsWith('vela-pinets')) {
    return 'vela-pinets 是 AGPL-3.0，与 ELv2 不兼容，任何地方都不许引入';
  }
  if (pkg !== 'vela') {
    return inCloud(file)
      ? undefined
      : `${spec} 不是 Vela 开源核心（Pro 等付费包只能放在 cloud/ 里）`;
  }
  if (sub[0] === 'providers') {
    if (inCloud(file) || isMarketsVenues(file)) return undefined;
    return 'Vela 自带的行情源只给「行情」页的交易所列表（lib/markets/venues.ts）用；交易图表的 K 线必须是下单那个所、那个环境的价，走 lib/vela/provider.ts';
  }
  return undefined;
}

const SPEC_RE =
  /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)['"](@luxalgo\/[^'"]+)['"]/g;

function importViolations(src: string, file: string): string[] {
  const out: string[] = [];
  for (const m of src.matchAll(SPEC_RE)) {
    const why = luxalgoViolation(m[1] ?? '', file);
    if (why) out.push(`${file}: ${m[1]} — ${why}`);
  }
  return out;
}

const ATTRIBUTION_OFF = [
  /['"]attribution['"]\s*,\s*(?:false|!1|0|null|undefined|void 0|['"`])/,
  /\battribution\s*:\s*(?:false|!1|0|null|void 0|''|"")/,
  /vela-attr[\w-]*[^{]*\{[^}]*(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?![.\d])|font-size\s*:\s*0(?![.\d])|(?:width|height|max-width|max-height)\s*:\s*0(?![.\d])|clip(?:-path)?\s*:|transform\s*:\s*scale\(\s*0(?![.\d])|color\s*:\s*transparent)/,
  /\[&[^\]]*vela-attr[^\]]*\]:!?(?:hidden|invisible|opacity-0|sr-only|size-0|w-0|h-0|scale-0|text-transparent|text-\[0)/,
  /vela-attr[\w-]*['"`][^;\n]*\)\s*\??\.\s*(?:remove\s*\(|style\s*\.\s*(?:display|visibility|opacity))/,
];
const EQUIVALENT_ATTRIBUTION =
  /Vela[\s\S]*velacharts\.dev|velacharts\.dev[\s\S]*Vela/;

function attributionViolation(src: string, file: string): string | undefined {
  if (!ATTRIBUTION_OFF.some((re) => re.test(src))) return undefined;
  if (EQUIVALENT_ATTRIBUTION.test(src)) return undefined;
  return `${file}: 关掉了 Vela 署名水印，却没在同一处放等价署名（「Vela」+ https://velacharts.dev）——NOTICE 不允许`;
}

describe('the check itself (validated against constructed source, so a broken scan cannot stay green forever)', () => {
  test('importing vela-pinets fails, in cloud/ too', () => {
    const src = `import { PineTS } from '@luxalgo/vela-pinets';`;
    expect(importViolations(src, 'apps/web/src/lib/x.ts')).toHaveLength(1);
    expect(importViolations(src, 'apps/web/src/cloud/x.ts')).toHaveLength(1);
    expect(
      importViolations(`await import('@luxalgo/vela-pinets/x')`, 'a.ts'),
    ).toHaveLength(1);
  });

  test('Pro / unknown @luxalgo packages are allowed only in cloud/', () => {
    const src = `import { Footprint } from '@luxalgo/vela-pro';`;
    expect(importViolations(src, 'apps/web/src/lib/x.ts')).toHaveLength(1);
    expect(importViolations(src, 'apps/web/src/cloud/x.ts')).toHaveLength(0);
  });

  test('a bundled market data source fails outside the Markets venue list and cloud/; subpaths of the open-source core pass', () => {
    expect(
      importViolations(
        `import { BinanceProvider } from '@luxalgo/vela/providers/binance';`,
        'a.ts',
      ),
    ).toHaveLength(1);
    expect(
      importViolations(
        `import { BinanceProvider } from '@luxalgo/vela/providers/binance';`,
        'apps/web/src/lib/markets/venues.ts',
      ),
    ).toHaveLength(0);
    expect(
      importViolations(
        `import { BinanceProvider } from '@luxalgo/vela/providers/binance';`,
        'apps/web/src/lib/vela/perp-vela-chart.tsx',
      ),
    ).toHaveLength(1);
    expect(
      importViolations(
        `import { BinanceProvider } from '@luxalgo/vela/providers/binance';`,
        'apps/web/src/cloud/components/x.tsx',
      ),
    ).toHaveLength(0);
    expect(
      importViolations(
        `import { Vela } from '@luxalgo/vela';\nimport { VelaWorkspace } from '@luxalgo/vela/workspace';\nimport type { X } from "@luxalgo/vela/plugin";`,
        'a.ts',
      ),
    ).toHaveLength(0);
  });

  test('disabling the watermark in source fails; passes when the same file carries equivalent attribution', () => {
    expect(
      attributionViolation(`chart.renderer.set('attribution', false);`, 'a'),
    ).toBeDefined();
    expect(
      attributionViolation(`new Vela(el, { attribution: false })`, 'a'),
    ).toBeDefined();
    expect(
      attributionViolation(`t.renderer.set("attribution",!1)`, 'a.js'),
    ).toBeDefined();
    expect(
      attributionViolation(`new Vela(e,{attribution:!1})`, 'a.js'),
    ).toBeDefined();
    expect(
      attributionViolation(`.vela-attribution { display: none; }`, 'a.css'),
    ).toBeDefined();
    expect(
      attributionViolation(
        `chart.renderer.set('attribution', '<a href="x">Hoko</a>');`,
        'a',
      ),
    ).toBeDefined();
    expect(
      attributionViolation(
        `chart.renderer.set('attribution', false);\n<a href="https://velacharts.dev">Charts by Vela</a>`,
        'a',
      ),
    ).toBeUndefined();
    expect(
      attributionViolation(
        `.vela-attribution { opacity: 0.6; left: 8px }`,
        'a',
      ),
    ).toBeUndefined();
  });

  test('other hiding tricks fail too: shrinking to 0, clipping, Tailwind arbitrary variants, removing the DOM at runtime', () => {
    for (const src of [
      `.vela-attribution { font-size: 0 }`,
      `.vela-attribution { width: 0; overflow: hidden }`,
      `.vela-attribution { clip-path: inset(50%) }`,
      `.vela-attribution { transform: scale(0) }`,
      `.vela-attr-wordmark { color: transparent }`,
      `<div className='absolute inset-0 [&_.vela-attribution]:hidden' />`,
      `<div className="[&_.vela-attribution]:!opacity-0" />`,
      `box.querySelector('.vela-attribution')?.remove();`,
      `el.querySelector(".vela-attribution").style.display = 'none';`,
    ]) {
      expect(attributionViolation(src, 'a')).toBeDefined();
    }
    for (const src of [
      `.vela-attribution { left: auto; right: 8px; bottom: 4px }`,
      `<div className='[&_.vela-attribution]:bottom-2' />`,
      `.vela-attribution { font-size: 0.75rem }`,
    ]) {
      expect(attributionViolation(src, 'a')).toBeUndefined();
    }
  });
});

describe('actual code in the repo', () => {
  test('no import of banned @luxalgo packages / bundled market data sources', () => {
    const bad = files
      .filter((f) => CODE_EXT.test(f))
      .flatMap((f) => importViolations(readFileSync(join(REPO, f), 'utf8'), f));
    expect(bad).toEqual([]);
  });

  test('no bare disabling of the Vela attribution', () => {
    const bad = files
      .filter((f) => CODE_EXT.test(f))
      .map((f) => attributionViolation(readFileSync(join(REPO, f), 'utf8'), f))
      .filter(Boolean);
    expect(bad).toEqual([]);
  });

  test('package.json: no banned packages as dependencies, @luxalgo/vela pinned to an exact version', () => {
    const manifests = [
      'package.json',
      ...files.filter((f) => f.endsWith('/package.json')),
    ];
    const bad: string[] = [];
    let velaSeen = 0;
    for (const f of manifests) {
      const pkg = JSON.parse(readFileSync(join(REPO, f), 'utf8')) as Record<
        string,
        unknown
      >;
      for (const field of [
        'dependencies',
        'devDependencies',
        'peerDependencies',
        'optionalDependencies',
      ]) {
        const deps = (pkg[field] ?? {}) as Record<string, string>;
        for (const [name, range] of Object.entries(deps)) {
          const why = luxalgoViolation(name, f);
          if (why) bad.push(`${f} ${field}.${name} — ${why}`);
          if (name === '@luxalgo/vela') {
            velaSeen++;
            if (!/^\d+\.\d+\.\d+$/.test(range)) {
              bad.push(
                `${f} ${field}.@luxalgo/vela = "${range}"：要锁精确版本（升级须重新核对 LICENSE / NOTICE）`,
              );
            }
          }
        }
      }
    }
    expect(bad).toEqual([]);
    expect(velaSeen).toBe(1);
  });

  test('no vela-pinets in the lockfile (guards against it coming in transitively)', () => {
    const lock = readFileSync(join(REPO, 'bun.lock'), 'utf8');
    expect(lock.includes('@luxalgo/vela-pinets')).toBe(false);
  });

  test('the LICENSE / NOTICE shipped with the build are byte-identical to the installed version', () => {
    const installed = join(REPO, 'apps/web/node_modules/@luxalgo/vela');
    const shipped = join(REPO, 'apps/web/public/licenses/vela');
    for (const name of ['LICENSE', 'NOTICE']) {
      const a = readFileSync(join(installed, name), 'utf8');
      const b = readFileSync(join(shipped, name), 'utf8');
      expect(b).toBe(a);
    }
    expect(readFileSync(join(shipped, 'NOTICE'), 'utf8')).toContain(
      'ATTRIBUTION REQUIREMENT',
    );
  });
});
