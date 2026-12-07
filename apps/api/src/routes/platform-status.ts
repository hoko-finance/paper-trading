import {
  ENGINE_MONITOR_ALIVE_KEY,
  type MonitorStatus,
  platformStatus,
} from '@hoko/schemas';
import { createRoute, OpenAPIHono } from '@hono/zod-openapi';
import { redis } from '../lib/redis';
import { publicRateLimit } from '../middleware/rate-limit';

const CACHE_MS = 5_000;
const READ_TIMEOUT_MS = 1_500;

export type MonitorKeyReader = () => Promise<MonitorStatus>;

export async function readMonitorKey(
  key: string = ENGINE_MONITOR_ALIVE_KEY,
): Promise<MonitorStatus> {
  if (redis.status === 'wait' || redis.status === 'end') {
    void redis.connect().catch(() => {});
    return 'unknown';
  }
  if (redis.status !== 'ready') return 'unknown';
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const exists = await Promise.race([
      redis.exists(key),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), READ_TIMEOUT_MS);
      }),
    ]);
    return exists > 0 ? 'ok' : 'down';
  } catch {
    return 'unknown';
  } finally {
    clearTimeout(timer);
  }
}

const statusRateLimit = publicRateLimit({ windowMs: 60_000, max: 60 });

const statusRoute = createRoute({
  method: 'get',
  path: '/status',
  middleware: [statusRateLimit] as const,
  responses: {
    200: {
      description:
        '平台状态：条件单监控是否在跑（ok 在跑 / down 停了 / unknown 读不到）',
      content: { 'application/json': { schema: platformStatus } },
    },
    429: { description: '按 IP 限速' },
  },
});

export function createPlatformStatusRoutes(
  read: MonitorKeyReader = () => readMonitorKey(),
  now: () => number = Date.now,
) {
  let cached: { monitor: MonitorStatus; at: number } | undefined;
  let inflight: Promise<MonitorStatus> | undefined;
  const current = async (): Promise<MonitorStatus> => {
    if (cached && now() - cached.at < CACHE_MS) return cached.monitor;
    inflight ??= read()
      .catch((): MonitorStatus => 'unknown')
      .then((monitor) => {
        cached = { monitor, at: now() };
        return monitor;
      })
      .finally(() => {
        inflight = undefined;
      });
    return inflight;
  };
  return new OpenAPIHono().openapi(statusRoute, async (c) => {
    c.header('Cache-Control', 'no-store');
    return c.json({ monitor: await current() }, 200);
  });
}

export const platformStatusRoutes = createPlatformStatusRoutes();
