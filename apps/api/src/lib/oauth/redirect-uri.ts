const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export const REDIRECT_URI_MAX_CHARS = 2000;

export type ParsedRedirectUri =
  | { ok: true; url: URL; loopback: boolean }
  | { ok: false; reason: string };

export function parseRedirectUri(raw: string): ParsedRedirectUri {
  if (raw.length === 0 || raw.length > REDIRECT_URI_MAX_CHARS) {
    return { ok: false, reason: 'redirect_uri is empty or too long' };
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: 'redirect_uri is not an absolute URL' };
  }
  if (url.hash || raw.includes('#')) {
    return { ok: false, reason: 'redirect_uri must not contain a fragment' };
  }
  if (url.username || url.password) {
    return { ok: false, reason: 'redirect_uri must not contain credentials' };
  }
  if (url.protocol === 'https:') return { ok: true, url, loopback: false };
  if (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname)) {
    return { ok: true, url, loopback: true };
  }
  return {
    ok: false,
    reason:
      'redirect_uri must use https, or http on localhost / 127.0.0.1 / [::1]',
  };
}

export function redirectUriRegistered(
  registered: readonly string[],
  requested: string,
): boolean {
  if (registered.includes(requested)) return true;
  const req = parseRedirectUri(requested);
  if (!req.ok || !req.loopback) return false;
  return registered.some((r) => {
    const reg = parseRedirectUri(r);
    return (
      reg.ok &&
      reg.loopback &&
      reg.url.hostname === req.url.hostname &&
      reg.url.pathname === req.url.pathname &&
      reg.url.search === req.url.search
    );
  });
}

export function isLoopbackRedirect(raw: string): boolean {
  const p = parseRedirectUri(raw);
  return p.ok && p.loopback;
}

export function redirectHost(raw: string): string {
  try {
    return new URL(raw).host;
  } catch {
    return raw;
  }
}
