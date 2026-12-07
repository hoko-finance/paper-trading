import { type ChartUpDownMode, chartUpDownMode } from '@hoko/schemas';

export type { ChartUpDownMode };

export const CHART_UP_DOWN_MODES: readonly ChartUpDownMode[] =
  chartUpDownMode.options;

export interface CandleColors {
  up: string;
  down: string;
  borderUp: string;
  borderDown: string;
  wickUp: string;
  wickDown: string;
}

export const CANDLE_COLOR_KEYS = [
  'up',
  'down',
  'borderUp',
  'borderDown',
  'wickUp',
  'wickDown',
] as const satisfies readonly (keyof CandleColors)[];

const PART_KEYS = ['borderUp', 'borderDown', 'wickUp', 'wickDown'] as const;

export interface ChartUpDownPref {
  mode: ChartUpDownMode;
  up: string;
  down: string;
  borderUp?: string;
  borderDown?: string;
  wickUp?: string;
  wickDown?: string;
}

export const DEFAULT_CUSTOM_UP = '#2ebd85';
export const DEFAULT_CUSTOM_DOWN = '#f6465d';

export const DEFAULT_CHART_UP_DOWN: ChartUpDownPref = {
  mode: 'green-up',
  up: DEFAULT_CUSTOM_UP,
  down: DEFAULT_CUSTOM_DOWN,
};

export const CHART_COLOR_PRESETS = [
  '#2ebd85',
  '#0ecb81',
  '#26a69a',
  '#3b82f6',
  '#f6465d',
  '#ef5350',
  '#f0a840',
  '#a855f7',
] as const;

const HEX = /^#[0-9a-f]{6}$/i;

export function resolveChartUpDown(stored: unknown): ChartUpDownPref {
  const o =
    stored && typeof stored === 'object'
      ? (stored as Record<string, unknown>)
      : {};
  const mode = CHART_UP_DOWN_MODES.includes(o.mode as ChartUpDownMode)
    ? (o.mode as ChartUpDownMode)
    : 'green-up';
  const hex = (v: unknown, fallback: string) =>
    typeof v === 'string' && HEX.test(v) ? v.toLowerCase() : fallback;
  const pref: ChartUpDownPref = {
    mode,
    up: hex(o.up, DEFAULT_CUSTOM_UP),
    down: hex(o.down, DEFAULT_CUSTOM_DOWN),
  };
  for (const k of PART_KEYS) {
    const v = o[k];
    if (typeof v === 'string' && HEX.test(v)) pref[k] = v.toLowerCase();
  }
  return pref;
}

function pair(up: string, down: string): CandleColors {
  return {
    up,
    down,
    borderUp: up,
    borderDown: down,
    wickUp: up,
    wickDown: down,
  };
}

export function applyChartUpDown(
  theme: { up: string; down: string },
  pref: ChartUpDownPref,
): CandleColors {
  switch (pref.mode) {
    case 'red-up':
      return pair(theme.down, theme.up);
    case 'custom':
      return {
        up: pref.up,
        down: pref.down,
        borderUp: pref.borderUp ?? pref.up,
        borderDown: pref.borderDown ?? pref.down,
        wickUp: pref.wickUp ?? pref.up,
        wickDown: pref.wickDown ?? pref.down,
      };
    default:
      return pair(theme.up, theme.down);
  }
}

export function sameCandleColors(a: CandleColors, b: CandleColors): boolean {
  return CANDLE_COLOR_KEYS.every(
    (k) => a[k].toLowerCase() === b[k].toLowerCase(),
  );
}

export function docFromCandleColors(
  six: CandleColors,
  theme: { up: string; down: string },
  prev: ChartUpDownPref,
): ChartUpDownPref {
  const t = { up: theme.up.toLowerCase(), down: theme.down.toLowerCase() };
  const is = (up: string, down: string) =>
    sameCandleColors(six, pair(up, down));
  if (is(t.up, t.down)) return { ...prev, mode: 'green-up' };
  if (is(t.down, t.up)) return { ...prev, mode: 'red-up' };
  const next: ChartUpDownPref = {
    mode: 'custom',
    up: six.up.toLowerCase(),
    down: six.down.toLowerCase(),
  };
  for (const k of PART_KEYS) {
    const body = k.endsWith('Up') ? next.up : next.down;
    const v = six[k].toLowerCase();
    if (v !== body) next[k] = v;
  }
  return next;
}

export function normalizeChartColor(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim().toLowerCase();
  let m = /^#([0-9a-f]{3})$/.exec(s);
  if (m?.[1]) return `#${[...m[1]].map((c) => c + c).join('')}`;
  m = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/.exec(s);
  if (m?.[1]) return `#${m[1]}`;
  const rgb =
    /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*[\d.]+\s*)?\)$/.exec(
      s,
    );
  if (!rgb) return null;
  const parts = rgb.slice(1, 4).map(Number);
  if (parts.some((n) => n > 255)) return null;
  return `#${parts.map((n) => n.toString(16).padStart(2, '0')).join('')}`;
}

export function mergeChartEdit(
  applied: CandleColors,
  read: Partial<Record<keyof CandleColors | 'barsUp' | 'barsDown', unknown>>,
): CandleColors {
  const next = { ...applied };
  for (const k of CANDLE_COLOR_KEYS) {
    const v = normalizeChartColor(read[k]);
    if (v) next[k] = v;
  }
  const barsUp = normalizeChartColor(read.barsUp);
  if (barsUp && barsUp !== applied.up.toLowerCase() && next.up === applied.up)
    next.up = barsUp;
  const barsDown = normalizeChartColor(read.barsDown);
  if (
    barsDown &&
    barsDown !== applied.down.toLowerCase() &&
    next.down === applied.down
  )
    next.down = barsDown;
  return next;
}

export const UP_DOWN_VARS = [
  '--up',
  '--up-foreground',
  '--up-muted',
  '--up-text',
  '--down',
  '--down-foreground',
  '--down-muted',
  '--down-text',
] as const;

export type UpDownVar = (typeof UP_DOWN_VARS)[number];

export function upDownStyleVars(
  pref: ChartUpDownPref,
): Record<UpDownVar, string> | null {
  switch (pref.mode) {
    case 'red-up':
      return {
        '--up': 'var(--destructive)',
        '--up-foreground': 'var(--destructive-foreground)',
        '--up-muted': 'var(--destructive-muted)',
        '--up-text': 'var(--destructive-text)',
        '--down': 'var(--success)',
        '--down-foreground': 'var(--success-foreground)',
        '--down-muted': 'var(--success-muted)',
        '--down-text': 'var(--success)',
      };
    case 'custom':
      return {
        '--up': pref.up,
        '--up-foreground': foregroundOn(pref.up),
        '--up-muted': mutedOf(pref.up),
        '--up-text': pref.up,
        '--down': pref.down,
        '--down-foreground': foregroundOn(pref.down),
        '--down-muted': mutedOf(pref.down),
        '--down-text': pref.down,
      };
    default:
      return null;
  }
}

export const ON_COLOR_LIGHT = '#ffffff';
export const ON_COLOR_DARK = '#0c1014';

const MUTED_SHARE = 14;

function mutedOf(hex: string): string {
  return `color-mix(in srgb, ${hex} ${MUTED_SHARE}%, var(--card))`;
}

export function luminance(hex: string): number {
  const ch = (i: number) => {
    const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * ch(1) + 0.7152 * ch(3) + 0.0722 * ch(5);
}

export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [
    number,
    number,
  ];
  return (hi + 0.05) / (lo + 0.05);
}

export function foregroundOn(hex: string): string {
  const white = contrastRatio(hex, ON_COLOR_LIGHT);
  if (white >= 4.5) return ON_COLOR_LIGHT;
  return white >= contrastRatio(hex, ON_COLOR_DARK)
    ? ON_COLOR_LIGHT
    : ON_COLOR_DARK;
}
