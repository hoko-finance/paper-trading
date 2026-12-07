export const LOCAL_OWNER_DID = 'did:local:owner';

export function isLoopbackAddress(addr: string): boolean {
  const a = addr
    .trim()
    .replace(/^\[|\]$/g, '')
    .toLowerCase();
  return (
    a === '::1' ||
    /^127(\.\d{1,3}){3}$/.test(a) ||
    /^::ffff:127(\.\d{1,3}){3}$/.test(a)
  );
}

function isLoopbackHostname(hostname: string): boolean {
  return hostname.toLowerCase() === 'localhost' || isLoopbackAddress(hostname);
}

function hostnameOfHostHeader(host: string): string {
  const v = host.trim();
  if (v.startsWith('[')) return v.slice(0, v.indexOf(']') + 1);
  return v.replace(/:\d+$/, '');
}

function forwardedForAddresses(v: string): string[] {
  return [...v.matchAll(/for=("?)([^;,"]+)\1/gi)].map((m) =>
    (m[2] ?? '').replace(/^\[([^\]]+)\](?::\d+)?$/, '$1'),
  );
}

export function localRequestRejection(
  header: (name: string) => string | undefined,
): string | null {
  const host = header('host');
  if (!host || !isLoopbackHostname(hostnameOfHostHeader(host))) {
    return `local 模式只接受经环回地址访问（Host: ${host ?? '缺失'}）`;
  }
  const origin = header('origin');
  if (origin !== undefined) {
    let originHost: string | undefined;
    try {
      originHost = new URL(origin).hostname;
    } catch {}
    if (!originHost || !isLoopbackHostname(originHost)) {
      return `local 模式只接受本机页面发起的请求（Origin: ${origin}）`;
    }
  }
  if (header('sec-fetch-site') === 'cross-site') {
    return 'local 模式拒绝跨站请求（Sec-Fetch-Site: cross-site）';
  }
  for (const name of ['x-forwarded-for', 'x-real-ip', 'cf-connecting-ip']) {
    const v = header(name);
    if (v === undefined) continue;
    if (!v.split(',').every((a) => isLoopbackAddress(a))) {
      return `local 模式只适合本机使用，检测到经代理转发的外部请求（${name}）`;
    }
  }
  const forwarded = header('forwarded');
  if (forwarded !== undefined) {
    const hops = forwardedForAddresses(forwarded);
    if (hops.length === 0 || !hops.every((a) => isLoopbackAddress(a))) {
      return 'local 模式只适合本机使用，检测到经代理转发的外部请求（forwarded）';
    }
  }
  return null;
}
