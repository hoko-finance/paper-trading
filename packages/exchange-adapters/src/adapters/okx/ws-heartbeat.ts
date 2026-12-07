import type { ReconnectingWsOptions } from '../../core/ws';

export const OKX_WS_IDLE_CUTOFF_MS = 30_000;

export const OKX_WS_HEARTBEAT = {
  pingIdleMs: 15_000,
  pingMode: 'interval',
  pongTimeoutMs: 15_000,
  buildPing: () => 'ping',
} as const satisfies Pick<
  ReconnectingWsOptions,
  'pingIdleMs' | 'pingMode' | 'pongTimeoutMs' | 'buildPing'
>;

export const IDLE_MODE_WORST_CASE_FACTOR = 1.5;
