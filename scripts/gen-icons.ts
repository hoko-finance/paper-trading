#!/usr/bin/env bun

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SOURCE = `${ROOT}apps/web/public/logo.svg`;

const check = Bun.argv.includes('--check');

const SAFE_RADIUS = 0.4 * 512;
const MASKABLE_SCALE = 0.8;

const ART_EXTREMES: Array<[x: number, y: number, what: string]> = [
  [392, 69, '青烛影线顶端（80 − 圆头半径 11）'],
  [120, 443, '红烛影线底端（432 + 圆头半径 11）'],
  [80, 400, '红烛体左下角'],
  [432, 120, '青烛体右上角'],
  [66, 236, '行权线左端'],
];

function maxRadius(scale: number): number {
  return Math.max(
    ...ART_EXTREMES.map(([x, y]) =>
      Math.hypot((x - 256) * scale, (y - 256) * scale),
    ),
  );
}

const PAPER_BG = ['#2b1d06', '#120c02'] as const;
const PAPER_BADGE = { cx: 420, cy: 420, r: 76 };
const PAPER_BADGE_SVG = `
    <!-- 模拟交易角标（#1926）：由 scripts/gen-icons.ts 注入，源文件里没有 -->
    <circle cx="${PAPER_BADGE.cx}" cy="${PAPER_BADGE.cy}" r="${PAPER_BADGE.r}" fill="#ffb020"/>
    <path d="M398 456 V384 H422 A20 20 0 0 1 422 424 H398" stroke="#120c02"
          stroke-width="20" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`;
const PAPER_MASKABLE_SCALE = 0.66;
const PAPER_EXTREMES: Array<[x: number, y: number, what: string]> = [
  ...ART_EXTREMES,
  [
    PAPER_BADGE.cx + PAPER_BADGE.r / Math.SQRT2,
    PAPER_BADGE.cy + PAPER_BADGE.r / Math.SQRT2,
    '模拟交易角标右下缘',
  ],
];

function checkSafeZone(
  scale: number,
  extremes: Array<[x: number, y: number, what: string]>,
  name: string,
): void {
  const radius = (k: number) =>
    Math.max(
      ...extremes.map(([x, y]) => Math.hypot((x - 256) * k, (y - 256) * k)),
    );
  const r = radius(scale);
  if (r > SAFE_RADIUS) {
    const need = (SAFE_RADIUS / radius(1)).toFixed(3);
    throw new Error(
      `${name} 缩放 ${scale} 之后最远点到中心 ${r.toFixed(1)} > 安全半径 ${SAFE_RADIUS}，` +
        `图标会被 Android 裁到。把 ${name} 降到 ${need} 以下，或改小 #art 的画面范围。`,
    );
  }
}

{
  const r = maxRadius(MASKABLE_SCALE);
  if (r > SAFE_RADIUS) {
    const need = (SAFE_RADIUS / maxRadius(1)).toFixed(3);
    throw new Error(
      `maskable 缩放 ${MASKABLE_SCALE} 之后最远点到中心 ${r.toFixed(1)} > 安全半径 ${SAFE_RADIUS}，` +
        `图标会被 Android 裁到。把 MASKABLE_SCALE 降到 ${need} 以下，或改小 #art 的画面范围。`,
    );
  }
  checkSafeZone(PAPER_MASKABLE_SCALE, PAPER_EXTREMES, 'PAPER_MASKABLE_SCALE');
}

const source = await Bun.file(SOURCE).text();

function derive(
  svg: string,
  opts: { strike: boolean; scale?: number; banner?: string; paper?: boolean },
): string {
  let out = svg;

  if (opts.paper) {
    const stops = [
      '<stop offset="0" stop-color="#181233"/>',
      '<stop offset="1" stop-color="#0c0a18"/>',
    ];
    for (const stop of stops)
      if (!out.includes(stop)) throw new Error(`源文件里找不到 ${stop}`);
    out = out
      .replace(
        stops[0] as string,
        `<stop offset="0" stop-color="${PAPER_BG[0]}"/>`,
      )
      .replace(
        stops[1] as string,
        `<stop offset="1" stop-color="${PAPER_BG[1]}"/>`,
      );
    const close = out.lastIndexOf('</g>\n</svg>');
    if (close < 0) throw new Error('源文件里找不到 #art 的结束标签');
    out = `${out.slice(0, close)}  ${PAPER_BADGE_SVG.trimStart()}\n  ${out.slice(close)}`;
  }

  const styleBlock = /\n {2}<style>[\s\S]*?<\/style>\n/;
  if (opts.banner === undefined) {
    if (!styleBlock.test(out)) throw new Error('源文件里找不到 <style> 块');
    out = out.replace(styleBlock, '\n');
  }

  if (!opts.strike) {
    const anchor = '<line class="strike"';
    if (!out.includes(anchor)) throw new Error('源文件里找不到 .strike 那条线');
    out = out.replace(anchor, '<line class="strike" display="none"');
  }

  const scale = opts.scale ?? 1;
  if (scale !== 1) {
    const anchor = '<g id="art">';
    if (!out.includes(anchor)) throw new Error('源文件里找不到 <g id="art">');
    const t = (256 * (1 - scale)).toFixed(4).replace(/\.?0+$/, '');
    out = out.replace(
      anchor,
      `<g id="art" transform="translate(${t} ${t}) scale(${scale})">`,
    );
  }

  if (opts.banner !== undefined) {
    out = `${opts.banner}\n${out.slice(out.indexOf('<svg'))}`;
  }
  return out;
}

const GENERATED_BANNER = `<!-- 由 \`bun run icons:gen\` 从 apps/web/public/logo.svg 生成，别手改。
     改标识改那个源文件，然后重新跑一次脚本（见 scripts/gen-icons.ts）。 -->`;

type Target =
  | {
      path: string;
      kind: 'svg';
      strike: boolean;
      scale?: number;
      paper?: boolean;
    }
  | {
      path: string;
      kind: 'png';
      size: number;
      strike: boolean;
      scale?: number;
      paper?: boolean;
    };

const SITE_APPS = ['web', 'website'].filter((app) =>
  existsSync(`${ROOT}apps/${app}/public`),
);

const siteTargets = (app: string): Target[] => [
  { path: `apps/${app}/public/icon.svg`, kind: 'svg', strike: true },
  {
    path: `apps/${app}/public/favicon-32.png`,
    kind: 'png',
    size: 32,
    strike: false,
  },
  {
    path: `apps/${app}/public/apple-touch-icon.png`,
    kind: 'png',
    size: 180,
    strike: true,
  },
];

const targets: Target[] = [
  ...SITE_APPS.flatMap(siteTargets),

  { path: 'apps/web/public/pwa-192.png', kind: 'png', size: 192, strike: true },
  { path: 'apps/web/public/pwa-512.png', kind: 'png', size: 512, strike: true },
  {
    path: 'apps/web/public/pwa-maskable-512.png',
    kind: 'png',
    size: 512,
    strike: true,
    scale: MASKABLE_SCALE,
  },

  ...(
    [
      { path: 'paper-icon.svg', kind: 'svg', strike: true },
      { path: 'paper-favicon-32.png', kind: 'png', size: 32, strike: false },
      {
        path: 'paper-apple-touch-icon.png',
        kind: 'png',
        size: 180,
        strike: true,
      },
      { path: 'paper-pwa-192.png', kind: 'png', size: 192, strike: true },
      { path: 'paper-pwa-512.png', kind: 'png', size: 512, strike: true },
      {
        path: 'paper-pwa-maskable-512.png',
        kind: 'png',
        size: 512,
        strike: true,
        scale: PAPER_MASKABLE_SCALE,
      },
    ] satisfies Target[]
  ).map((target) => ({
    ...target,
    path: `apps/web/public/${target.path}`,
    paper: true,
  })),
];

function sha(bytes: Uint8Array): string {
  return createHash('sha256').update(Buffer.from(bytes)).digest('hex');
}

async function rasterize(svg: string, size: number): Promise<Uint8Array> {
  const proc = Bun.spawn(
    ['rsvg-convert', '-w', String(size), '-h', String(size), '-f', 'png'],
    { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
  );
  proc.stdin.write(svg);
  await proc.stdin.end();
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).arrayBuffer(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0 || out.byteLength === 0) {
    throw new Error(`rsvg-convert 失败（${size}px）：${err || '无输出'}`);
  }
  return new Uint8Array(out);
}

if (!Bun.which('rsvg-convert')) {
  console.error('缺 rsvg-convert，先装：brew install librsvg');
  process.exit(1);
}

const stale: string[] = [];

for (const target of targets) {
  const abs = `${ROOT}${target.path}`;
  const svg = derive(source, {
    strike: target.strike,
    scale: target.scale,
    paper: target.paper,
    ...(target.kind === 'svg' ? { banner: GENERATED_BANNER } : {}),
  });

  const next =
    target.kind === 'svg'
      ? new TextEncoder().encode(svg)
      : await rasterize(svg, target.size);

  const file = Bun.file(abs);
  const prev = (await file.exists())
    ? new Uint8Array(await file.arrayBuffer())
    : null;
  const same = prev !== null && sha(prev) === sha(next);

  if (same) {
    console.log(`  = ${target.path}`);
    continue;
  }
  if (check) {
    stale.push(target.path);
    console.log(`  ! ${target.path}`);
    continue;
  }
  await Bun.write(abs, next);
  console.log(`  → ${target.path}`);
}

if (check && stale.length > 0) {
  console.error(
    `\n${stale.length} 个图标产物与 logo.svg 不同步，跑 \`bun run icons:gen\` 重新生成。`,
  );
  process.exit(1);
}
