import { formatDecimal } from '../decimal-format';

export function decStr(n: number, dp = 12): string {
  return formatDecimal(n, dp);
}
