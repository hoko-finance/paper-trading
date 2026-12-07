import { createHash, randomBytes } from 'node:crypto';
import { DEFAULT_EDITION, type HokoEdition } from '@hoko/schemas';

export const CLIENT_ORDER_ID_PREFIXES = {
  cloud: 'hk',
  oss: 'ho',
} as const satisfies Record<HokoEdition, string>;

let prefix: string = CLIENT_ORDER_ID_PREFIXES[DEFAULT_EDITION];

export function setClientOrderIdEdition(edition: HokoEdition): void {
  prefix = CLIENT_ORDER_ID_PREFIXES[edition];
}

export function clientOrderIdPrefix(): string {
  return prefix;
}

export function generateClientOrderId(): string {
  return `${prefix}${Date.now().toString(36)}${randomBytes(2).toString('hex')}`;
}

export function derivedClientOrderId(userId: string, key: string): string {
  const digest = createHash('sha256')
    .update(`${key}:${userId}`)
    .digest('hex')
    .slice(0, 12);
  return `${prefix}${digest}`;
}

export const CLIENT_ORDER_ID_MAX = 16;

const CUT_AFTER = 2;

export function attemptClientOrderId(base: string, attempt: number): string {
  if (attempt === 0) return base;
  const suffix = `r${attempt.toString(36)}`;
  const over = base.length + suffix.length - CLIENT_ORDER_ID_MAX;
  if (over <= 0) return base + suffix;
  if (base.length - CUT_AFTER < over) {
    return (
      base.slice(0, Math.max(0, CLIENT_ORDER_ID_MAX - suffix.length)) + suffix
    );
  }
  return base.slice(0, CUT_AFTER) + base.slice(CUT_AFTER + over) + suffix;
}

export function attemptClientOrderIdAliases(
  base: string,
  attempt: number,
): readonly string[] {
  const current = attemptClientOrderId(base, attempt);
  const out = [current];
  if (attempt > 0) {
    const suffix = `r${attempt.toString(36)}`;
    const tailCut =
      base.slice(0, Math.max(0, CLIENT_ORDER_ID_MAX - suffix.length)) + suffix;
    if (base.length + suffix.length > CLIENT_ORDER_ID_MAX) out.push(tailCut);
  }
  const legacy = attempt === 0 ? base : `${base}r${attempt}`;
  if (!out.includes(legacy)) out.push(legacy);
  return out;
}
