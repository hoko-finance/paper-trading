import { warmTelegramOutbound } from '@hoko/notifications';
import { flushErrorTelemetry, installErrorTelemetry } from '@hoko/telemetry';
import { app } from './app';
import {
  startEditionSchedulers,
  stopEditionSchedulers,
} from './edition-schedulers';
import { db } from './lib/db';
import { env, localAuthMode, paperScrubbedNotificationKeys } from './lib/env';
import {
  startEquitySnapshotScheduler,
  stopEquitySnapshotScheduler,
} from './lib/equity-snapshots';
import {
  startExpiryReminderScheduler,
  stopExpiryReminderScheduler,
} from './lib/expiry-reminder';
import { beginShutdown } from './lib/lifecycle';
import { LOCAL_OWNER_DID } from './lib/local-auth';
import {
  startOptionActivityScheduler,
  stopOptionActivityScheduler,
} from './lib/option-activity';
import {
  startPerpActivityScheduler,
  stopPerpActivityScheduler,
} from './lib/perp-activity';
import {
  startPerpPositionsStream,
  stopPerpPositionsStream,
} from './lib/perp-positions-stream';
import { warnLivePlatformCredentials } from './lib/platform-credentials';
import {
  startQuietDigestScheduler,
  stopQuietDigestScheduler,
} from './lib/quiet-digest-scheduler';
import { closeRedis, redis } from './lib/redis';
import { startTelegramBot, stopTelegramBot } from './lib/telegram-link';
import { installTraceContext } from './middleware/trace';
import { bootInstance } from './paper/boot';
import { startRedisFanout, stopRedisFanout, websocket } from './ws/hub';

installErrorTelemetry(
  env.HOKO_PAPER
    ? { service: 'api-paper', properties: { paper: true } }
    : { service: 'api' },
);
installTraceContext();
warnLivePlatformCredentials();

try {
  await bootInstance({
    paper: env.HOKO_PAPER,
    db,
    redis,
    scrubbedNotificationKeys: paperScrubbedNotificationKeys,
  });
} catch (err) {
  console.error(
    '[api] refusing to start:',
    err instanceof Error ? err.message : err,
  );
  await flushErrorTelemetry(800);
  process.exit(1);
}

startRedisFanout();
startOptionActivityScheduler();
startPerpActivityScheduler();
startPerpPositionsStream();
void startTelegramBot();
warmTelegramOutbound();
startExpiryReminderScheduler();
startQuietDigestScheduler();
startEquitySnapshotScheduler();
startEditionSchedulers();

const HTTP_IDLE_TIMEOUT_S = 120;

const server = Bun.serve({
  port: env.PORT,
  hostname: env.HOST,
  fetch: app.fetch,
  idleTimeout: HTTP_IDLE_TIMEOUT_S,
  websocket: { ...websocket, maxPayloadLength: 16 * 1024 },
});

console.log(`[api] listening on ${server.url}`);
if (localAuthMode) {
  console.log(
    `[api] AUTH_MODE=local：不经 Privy，所有请求都以本机所有者 ${LOCAL_OWNER_DID} 身份处理。` +
      '只适合本机使用——不要在前面套反向代理 / 隧道（nginx、Caddy、cloudflared、ngrok…）把它暴露出去',
  );
}

const HTTP_DRAIN_TIMEOUT_MS = 20_000;

const SHUTDOWN_TIMEOUT_MS = 30_000;

async function shutdown(signal: string): Promise<void> {
  if (!beginShutdown()) {
    console.warn(`[api] ${signal} during shutdown, forcing exit`);
    process.exit(1);
  }
  console.log(`[api] ${signal} received, shutting down`);

  const forceExit = setTimeout(() => {
    console.error('[api] shutdown timed out, forcing exit');
    void flushErrorTelemetry(800).finally(() => process.exit(1));
  }, SHUTDOWN_TIMEOUT_MS);
  forceExit.unref?.();

  await stopRedisFanout();
  await stopPerpPositionsStream();
  await stopTelegramBot();
  stopExpiryReminderScheduler();
  stopQuietDigestScheduler();
  stopEquitySnapshotScheduler();
  await stopEditionSchedulers();
  await stopOptionActivityScheduler();
  await stopPerpActivityScheduler();

  const drained = await Promise.race([
    server.stop().then(() => true),
    new Promise<false>((resolve) =>
      setTimeout(() => resolve(false), HTTP_DRAIN_TIMEOUT_MS),
    ),
  ]);
  if (!drained) {
    console.warn(
      `[api] http drain exceeded ${HTTP_DRAIN_TIMEOUT_MS}ms, closing active connections`,
    );
    await server.stop(true);
  }

  await Promise.allSettled([closeRedis(), db.$client.end({ timeout: 5 })]);

  await flushErrorTelemetry();

  clearTimeout(forceExit);
  console.log('[api] shutdown complete');
  process.exit(0);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
