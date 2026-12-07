export const PRICE_DP = 12;

const SIG_DIGITS = 15;

const MAX_ABS = 1e21;

function plainString(n: number): string {
  const s = String(n);
  const m = /^(-?)(\d+)(?:\.(\d+))?e([+-]\d+)$/i.exec(s);
  if (!m) return s;
  const [, sign, int = '', frac = '', expStr = '0'] = m;
  const exp = Number(expStr);
  const digits = int + frac;
  const point = int.length + exp;
  if (point <= 0) {
    return `${sign}0.${'0'.repeat(-point)}${digits}`.replace(/\.?0+$/, '');
  }
  if (point >= digits.length) {
    return `${sign}${digits}${'0'.repeat(point - digits.length)}`;
  }
  return `${sign}${digits.slice(0, point)}.${digits.slice(point)}`;
}

export function formatDecimal(n: number, dp = PRICE_DP): string {
  if (!Number.isFinite(n)) return String(n);
  const fixed = Number(n.toFixed(Math.min(Math.max(dp, 0), 100)));
  if (fixed === 0) return '0';
  return plainString(Number(fixed.toPrecision(SIG_DIGITS)));
}

export function decimalString(n: number, dp = 8): string {
  if (!Number.isFinite(n)) {
    throw new RangeError(`decimal: non-finite value ${n}`);
  }
  if (Math.abs(n) >= MAX_ABS) {
    throw new RangeError(`decimal: value out of range ${n}`);
  }
  const out = formatDecimal(n, dp);
  if (n > 0 && Number(out) === 0) {
    throw new RangeError(`decimal: underflow ${n} at dp=${dp}`);
  }
  return out;
}

export function amountString(n: number, dp = 2): string {
  if (!Number.isFinite(n)) {
    throw new RangeError(`decimal: non-finite value ${n}`);
  }
  if (Math.abs(n) >= MAX_ABS) {
    throw new RangeError(`decimal: value out of range ${n}`);
  }
  return formatDecimal(n, dp);
}

export function stepDecimals(step: number | string | undefined): number {
  const s = String(step ?? '').trim();
  const exp = /e-(\d+)$/i.exec(s);
  if (exp) {
    const frac = (s.split(/e/i)[0] ?? '').split('.')[1]?.length ?? 0;
    return Math.min(Number(exp[1]) + frac, PRICE_DP);
  }
  const i = s.indexOf('.');
  return i < 0 ? 0 : Math.min(s.length - i - 1, PRICE_DP);
}

export function snapDecimals(
  n: number,
  step: number | string | undefined,
): number {
  const dp = stepDecimals(step);
  return Number(n.toFixed(dp));
}

export function gridDecimalString(
  n: number,
  step: number | string | undefined,
  fallbackDp = PRICE_DP,
): string {
  const tick = Number(step);
  return tick > 0
    ? decimalString(snapDecimals(n, tick), stepDecimals(tick))
    : decimalString(n, fallbackDp);
}

export function formatGridDecimal(
  n: number,
  step: number | string | undefined,
  fallbackDp = PRICE_DP,
): string {
  const tick = Number(step);
  return tick > 0
    ? formatDecimal(snapDecimals(n, tick), stepDecimals(tick))
    : formatDecimal(n, fallbackDp);
}

export const QTY_DP = 10;

function fracDigits(s: string): number {
  const i = s.indexOf('.');
  return i < 0 ? 0 : s.length - i - 1;
}

function toScaled(s: string, scale: number): bigint {
  const neg = s.startsWith('-');
  const body = neg ? s.slice(1) : s;
  const [int = '0', frac = ''] = body.split('.');
  const v = BigInt(int + frac.padEnd(scale, '0'));
  return neg ? -v : v;
}

export function subtractDecimalStrings(a: string, b: string): string {
  const ok = /^-?\d+(\.\d+)?$/;
  if (!ok.test(a) || !ok.test(b)) {
    return formatDecimal(Number(a) - Number(b), QTY_DP);
  }
  const scale = Math.max(fracDigits(a), fracDigits(b));
  const d = toScaled(a, scale) - toScaled(b, scale);
  const neg = d < 0n;
  const digits = (neg ? -d : d).toString().padStart(scale + 1, '0');
  const int = digits.slice(0, digits.length - scale);
  const frac = digits.slice(digits.length - scale).replace(/0+$/, '');
  const out = frac ? `${int}.${frac}` : int;
  return neg && out !== '0' ? `-${out}` : out;
}
