import type { Context } from 'hono';
import { getConnInfo } from 'hono/bun';
import { env } from './env';

export function clientIp(c: Context): string {
  if (env.TRUST_PROXY) {
    const hop = c.req.header('x-forwarded-for')?.split(',').at(-1)?.trim();
    if (hop) return hop;
  }
  try {
    return getConnInfo(c).remote.address ?? 'unknown';
  } catch {
    return 'unknown';
  }
}
