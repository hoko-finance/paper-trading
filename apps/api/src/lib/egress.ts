import { env } from './env';
import { cached } from './market';

export function configuredEgressIps(): string[] {
  return env.VITE_EGRESS_IP.split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function getEgressIps(): Promise<string[]> {
  return cached('egress-ips', 60_000, async () => {
    const probes = ['https://api.ipify.org', 'https://api6.ipify.org'];
    const results = await Promise.allSettled(
      probes.map(async (url) => {
        const res = await fetch(url, { signal: AbortSignal.timeout(2500) });
        if (!res.ok) throw new Error(`egress probe http ${res.status}`);
        return (await res.text()).trim();
      }),
    );
    const ips = results
      .filter(
        (r): r is PromiseFulfilledResult<string> => r.status === 'fulfilled',
      )
      .map((r) => r.value)
      .filter(Boolean);
    return [...new Set(ips)];
  });
}
