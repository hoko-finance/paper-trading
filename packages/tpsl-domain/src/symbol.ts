const MONTHS = [
  'JAN',
  'FEB',
  'MAR',
  'APR',
  'MAY',
  'JUN',
  'JUL',
  'AUG',
  'SEP',
  'OCT',
  'NOV',
  'DEC',
] as const;

const OPTION_SYMBOL_RE =
  /^[A-Z0-9]+(?:_USD[A-Z]*)?-(\d{2})([A-Z]{3})(\d{2})-\d+(?:\.\d+)?-[CP]$/;

const SETTLEMENT_HOUR_UTC = 8;

export function optionExpiryTsFromSymbol(symbol: string): number | undefined {
  const m = OPTION_SYMBOL_RE.exec(symbol);
  if (!m) return undefined;
  const [, dd, mon, yy] = m;
  if (!dd || !mon || !yy) return undefined;

  const monthIdx = (MONTHS as readonly string[]).indexOf(mon);
  if (monthIdx < 0) return undefined;

  const day = Number(dd);
  const year = 2000 + Number(yy);
  const ts = Date.UTC(year, monthIdx, day, SETTLEMENT_HOUR_UTC);

  const d = new Date(ts);
  if (
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() !== monthIdx ||
    d.getUTCDate() !== day
  ) {
    return undefined;
  }
  return ts;
}
