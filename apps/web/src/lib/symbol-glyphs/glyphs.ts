import { coreFlag } from './core-flags';

export type GlyphId =
  | 'gold'
  | 'silver'
  | 'copper'
  | 'platinum'
  | 'palladium'
  | 'wti'
  | 'brent'
  | 'natgas'
  | 'corn'
  | 'soybeans'
  | 'wheat';

const dataUrl = (svg: string) =>
  `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;

const svg64 = (body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">${body}</svg>`;

function metal(symbol: string, light: string, dark: string, ink: string) {
  return svg64(
    [
      `<defs><radialGradient id="g" cx="35%" cy="30%" r="75%"><stop offset="0" stop-color="${light}"/><stop offset="1" stop-color="${dark}"/></radialGradient></defs>`,
      '<circle cx="32" cy="32" r="32" fill="url(#g)"/>',
      '<circle cx="32" cy="32" r="27" fill="none" stroke="#fff" stroke-opacity=".35" stroke-width="1.5"/>',
      `<text x="32" y="33" text-anchor="middle" dominant-baseline="central" font-family="-apple-system,system-ui,sans-serif" font-weight="700" font-size="23" fill="${ink}">${symbol}</text>`,
    ].join(''),
  );
}

const disc = (bg: string, parts: readonly string[]) =>
  svg64([`<circle cx="32" cy="32" r="32" fill="${bg}"/>`, ...parts].join(''));

const drop = (fill: string) => [
  `<path d="M32 13c7 10 13 17.5 13 24.5A13 13 0 0 1 19 37.5C19 30.5 25 23 32 13z" fill="${fill}"/>`,
  '<path d="M26 39a6 6 0 0 0 6 6" stroke="#fff" stroke-opacity=".5" stroke-width="2.5" fill="none" stroke-linecap="round"/>',
];

const WHEAT_EARS = [18, 25, 32, 39]
  .flatMap((y) => [
    `<ellipse cx="27" cy="${y}" rx="3.2" ry="5.5" transform="rotate(-30 27 ${y})"/>`,
    `<ellipse cx="37" cy="${y}" rx="3.2" ry="5.5" transform="rotate(30 37 ${y})"/>`,
  ])
  .join('');

const GLYPH_SVG: Record<GlyphId, () => string> = {
  gold: () => metal('Au', '#fde68a', '#b45309', '#5b3a06'),
  silver: () => metal('Ag', '#f8fafc', '#94a3b8', '#334155'),
  copper: () => metal('Cu', '#fdba74', '#9a3412', '#fff7ed'),
  platinum: () => metal('Pt', '#f1f5f9', '#64748b', '#1e293b'),
  palladium: () => metal('Pd', '#e2e8f0', '#475569', '#f8fafc'),
  wti: () => disc('#1f2937', drop('#f59e0b')),
  brent: () => disc('#0f172a', drop('#38bdf8')),
  natgas: () =>
    disc('#1e3a8a', [
      '<path d="M33 12c2 8 10 11 10 22a11 11 0 0 1-22 0c0-6 3-9 5-12 1 4 3 6 5 6-1-6 0-11 2-16z" fill="#60a5fa"/>',
      '<path d="M32 33c2 3 5 4 5 8a5 5 0 0 1-10 0c0-3 2-5 5-8z" fill="#fff" fill-opacity=".85"/>',
    ]),
  corn: () =>
    disc('#fef3c7', [
      '<path d="M32 12c6 0 9 8 9 18s-3 20-9 22c-6-2-9-12-9-22s3-18 9-18z" fill="#facc15"/>',
      '<path d="M27 20h10M26 26h12M26 32h12M27 38h10" stroke="#a16207" stroke-width="1.6" opacity=".6"/>',
      '<path d="M32 52c-5-6-13-8-16-16 7 1 12 6 16 16zm0 0c5-6 13-8 16-16-7 1-12 6-16 16z" fill="#4d7c0f"/>',
    ]),
  soybeans: () =>
    disc('#ecfccb', [
      '<ellipse cx="32" cy="32" rx="11" ry="20" transform="rotate(35 32 32)" fill="#65a30d"/>',
      '<circle cx="27" cy="25" r="4.5" fill="#d9f99d"/>',
      '<circle cx="32" cy="32" r="4.5" fill="#d9f99d"/>',
      '<circle cx="37" cy="39" r="4.5" fill="#d9f99d"/>',
    ]),
  wheat: () =>
    disc('#fef9c3', [
      '<path d="M32 54V14" stroke="#ca8a04" stroke-width="2.5"/>',
      `<g fill="#ca8a04">${WHEAT_EARS}<ellipse cx="32" cy="12" rx="3" ry="5"/></g>`,
    ]),
};

const cache = new Map<string, string>();

export function cachedSvgUrl(key: string, build: () => string): string {
  let url = cache.get(key);
  if (url === undefined) {
    url = dataUrl(build());
    cache.set(key, url);
  }
  return url;
}

export function glyphUrl(id: GlyphId): string {
  return cachedSvgUrl(`g:${id}`, GLYPH_SVG[id]);
}

export function coreFlagUrl(currency: string): string | undefined {
  const svg = coreFlag(currency);
  return svg === undefined
    ? undefined
    : cachedSvgUrl(`f:${currency}`, () => svg);
}
