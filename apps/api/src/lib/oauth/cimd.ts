import { lookup as dnsLookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { parseRedirectUri, REDIRECT_URI_MAX_CHARS } from './redirect-uri';

const BLOCKED = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  BLOCKED.addSubnet(net, prefix, 'ipv4');
}
for (const [net, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96],
  ['64:ff9b:1::', 48],
  ['100::', 64],
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
] as const) {
  BLOCKED.addSubnet(net, prefix, 'ipv6');
}

const MAPPED_V4_RE = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i;

export function isPublicAddress(address: string): boolean {
  const mapped = MAPPED_V4_RE.exec(address);
  if (mapped?.[1]) return isPublicAddress(mapped[1]);
  const family = isIP(address);
  if (family === 4) return !BLOCKED.check(address, 'ipv4');
  if (family === 6) {
    if (/^::ffff:/i.test(address)) return false;
    return !BLOCKED.check(address, 'ipv6');
  }
  return false;
}

export const CIMD_MAX_BYTES = 5 * 1024;
export const CIMD_TIMEOUT_MS = 5_000;
export const CIMD_DEFAULT_TTL_S = 300;
export const CIMD_MAX_TTL_S = 3600;

export function validateClientIdUrl(
  raw: string,
): { ok: true; url: URL } | { ok: false; reason: string } {
  if (raw.length > REDIRECT_URI_MAX_CHARS) {
    return { ok: false, reason: 'client_id URL too long' };
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: 'client_id is not a URL' };
  }
  if (url.protocol !== 'https:') {
    return { ok: false, reason: 'client_id URL must use https' };
  }
  if (url.username || url.password) {
    return { ok: false, reason: 'client_id URL must not contain userinfo' };
  }
  if (raw.includes('#')) {
    return { ok: false, reason: 'client_id URL must not contain a fragment' };
  }
  if (url.pathname === '/' || url.pathname === '') {
    return { ok: false, reason: 'client_id URL must have a path' };
  }
  if (/(^|\/)\.\.?(\/|$)/.test(raw.slice(url.origin.length))) {
    return { ok: false, reason: 'client_id URL must not contain dot segments' };
  }
  if (url.href !== raw) {
    return { ok: false, reason: 'client_id URL is not in canonical form' };
  }
  if (isIP(url.hostname.replace(/^\[|\]$/g, '')) !== 0) {
    return { ok: false, reason: 'client_id URL host must be a domain name' };
  }
  return { ok: true, url };
}

export type ClientMetadata = {
  clientName: string;
  clientUri: string | null;
  redirectUris: string[];
};

export type CimdFetchResult =
  | { ok: true; metadata: ClientMetadata; ttlSeconds: number }
  | { ok: false; reason: string };

export type CimdTransport = {
  lookup: (host: string) => Promise<{ address: string; family: number }[]>;
  fetch: (url: string, init: BunFetchRequestInit) => Promise<Response>;
};

const realTransport: CimdTransport = {
  lookup: (host) => dnsLookup(host, { all: true, verbatim: true }),
  fetch: (url, init) => fetch(url, init),
};
let transport = realTransport;

export function setCimdTransportForTests(t?: CimdTransport): void {
  transport = t ?? realTransport;
}

function ttlFrom(cacheControl: string | null): number {
  if (!cacheControl) return CIMD_DEFAULT_TTL_S;
  const cc = cacheControl.toLowerCase();
  if (/\b(no-store|no-cache)\b/.test(cc)) return 0;
  const m = /\bmax-age=(\d+)/.exec(cc);
  if (!m?.[1]) return CIMD_DEFAULT_TTL_S;
  return Math.min(Number(m[1]), CIMD_MAX_TTL_S);
}

async function readCapped(res: Response, max: number): Promise<string | null> {
  const declared = Number(res.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > max) {
    await res.body?.cancel();
    return null;
  }
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

export function isJsonMediaType(contentType: string | null): boolean {
  if (!contentType) return false;
  const type = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
  return (
    type === 'application/json' ||
    (type.startsWith('application/') && type.endsWith('+json'))
  );
}

const SECRET_AUTH_METHODS = new Set([
  'client_secret_post',
  'client_secret_basic',
  'client_secret_jwt',
]);

export function parseClientMetadataDocument(
  clientId: string,
  body: string,
): { ok: true; metadata: ClientMetadata } | { ok: false; reason: string } {
  let doc: unknown;
  try {
    doc = JSON.parse(body);
  } catch {
    return { ok: false, reason: 'metadata document is not JSON' };
  }
  if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) {
    return { ok: false, reason: 'metadata document is not a JSON object' };
  }
  const d = doc as Record<string, unknown>;
  if (d.client_id !== clientId) {
    return {
      ok: false,
      reason: 'metadata document client_id does not match the URL',
    };
  }
  if ('client_secret' in d || 'client_secret_expires_at' in d) {
    return { ok: false, reason: 'metadata document must not carry a secret' };
  }
  if (
    typeof d.token_endpoint_auth_method === 'string' &&
    SECRET_AUTH_METHODS.has(d.token_endpoint_auth_method)
  ) {
    return {
      ok: false,
      reason: 'metadata document declares a shared-secret auth method',
    };
  }
  if (typeof d.client_name !== 'string' || d.client_name.trim() === '') {
    return { ok: false, reason: 'metadata document has no client_name' };
  }
  if (!Array.isArray(d.redirect_uris) || d.redirect_uris.length === 0) {
    return { ok: false, reason: 'metadata document has no redirect_uris' };
  }
  const redirectUris = d.redirect_uris
    .filter((u): u is string => typeof u === 'string')
    .filter((u) => parseRedirectUri(u).ok)
    .slice(0, 20);
  if (redirectUris.length === 0) {
    return {
      ok: false,
      reason: 'metadata document has no usable https / loopback redirect_uri',
    };
  }
  const clientUri =
    typeof d.client_uri === 'string' && d.client_uri.startsWith('https://')
      ? d.client_uri.slice(0, REDIRECT_URI_MAX_CHARS)
      : null;
  return {
    ok: true,
    metadata: {
      clientName: truncateName(d.client_name),
      clientUri,
      redirectUris,
    },
  };
}

export function truncateName(raw: string): string {
  const oneLine = raw.replace(/\s+/g, ' ').trim();
  return Array.from(oneLine).slice(0, 100).join('');
}

export async function fetchClientMetadataDocument(
  url: URL,
): Promise<CimdFetchResult> {
  const host = url.hostname;
  let addresses: { address: string; family: number }[];
  try {
    addresses = await transport.lookup(host);
  } catch {
    return { ok: false, reason: 'client_id host does not resolve' };
  }
  if (addresses.length === 0) {
    return { ok: false, reason: 'client_id host does not resolve' };
  }
  if (!addresses.every((a) => isPublicAddress(a.address))) {
    return {
      ok: false,
      reason: 'client_id host resolves to a non-public address',
    };
  }
  const ordered = [...addresses]
    .sort((a, b) => a.family - b.family)
    .slice(0, 4);
  const signal = AbortSignal.timeout(CIMD_TIMEOUT_MS);
  let res: Response | undefined;
  for (const a of ordered) {
    const ipHost = a.family === 6 ? `[${a.address}]` : a.address;
    const pinned = `https://${ipHost}${url.port ? `:${url.port}` : ''}${url.pathname}${url.search}`;
    try {
      res = await transport.fetch(pinned, {
        method: 'GET',
        headers: {
          Host: url.host,
          Accept: 'application/json',
          'User-Agent': 'Hoko-OAuth/1.0 (client metadata fetch)',
        },
        redirect: 'manual',
        signal,
        tls: { serverName: host },
      });
      break;
    } catch {
      if (signal.aborted) break;
    }
  }
  if (!res) {
    return { ok: false, reason: 'client metadata document fetch failed' };
  }
  if (res.status !== 200) {
    await res.body?.cancel().catch(() => {});
    return {
      ok: false,
      reason:
        res.status >= 300 && res.status < 400
          ? 'client metadata document redirects (not followed)'
          : `client metadata document answered ${res.status}`,
    };
  }
  if (!isJsonMediaType(res.headers.get('content-type'))) {
    await res.body?.cancel().catch(() => {});
    return {
      ok: false,
      reason: 'client metadata document is not served as application/json',
    };
  }
  let body: string | null;
  try {
    body = await readCapped(res, CIMD_MAX_BYTES);
  } catch {
    return { ok: false, reason: 'client metadata document fetch failed' };
  }
  if (body === null) {
    return { ok: false, reason: 'client metadata document is too large' };
  }
  const parsed = parseClientMetadataDocument(url.href, body);
  if (!parsed.ok) return parsed;
  return {
    ok: true,
    metadata: parsed.metadata,
    ttlSeconds: ttlFrom(res.headers.get('cache-control')),
  };
}
