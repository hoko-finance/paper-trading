import { z } from 'zod';

export const ENGINE_MONITOR_ALIVE_KEY = 'engine:alive:conditional';

export const ENGINE_MONITOR_ALIVE_TTL_MS = 30_000;

export const monitorStatus = z.enum(['ok', 'down', 'unknown']);
export type MonitorStatus = z.infer<typeof monitorStatus>;

export const platformStatus = z.object({ monitor: monitorStatus });
export type PlatformStatus = z.infer<typeof platformStatus>;
