export interface HokoRuntimeConfig {
  privyAppId?: string;
  brandfetchClientId?: string;
}

declare global {
  var __HOKO_CONFIG__: HokoRuntimeConfig | undefined;
}

export function resolveBrandfetchClientId(
  runtime: HokoRuntimeConfig | undefined = globalThis.__HOKO_CONFIG__,
  buildTime: string | undefined = import.meta.env?.VITE_BRANDFETCH_CLIENT_ID as
    | string
    | undefined,
): string {
  if (runtime && typeof runtime.brandfetchClientId === 'string') {
    return runtime.brandfetchClientId.trim();
  }
  return (buildTime ?? '').trim();
}

export function resolvePrivyAppId(
  runtime: HokoRuntimeConfig | undefined = globalThis.__HOKO_CONFIG__,
  buildTime: string | undefined = import.meta.env.VITE_PRIVY_APP_ID as
    | string
    | undefined,
): string | undefined {
  if (runtime && typeof runtime.privyAppId === 'string') {
    return runtime.privyAppId.trim() || undefined;
  }
  return buildTime || undefined;
}
