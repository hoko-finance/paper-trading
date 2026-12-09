import { warmTelegramOutbound } from '@hoko/notifications';
import type { InstalledPaperVenue } from '@hoko/paper-venue';
import {
  captureError,
  flushErrorTelemetry,
  installErrorTelemetry,
} from '@hoko/telemetry';
import { AccountStreamManager } from './account-stream/manager';
import { ConditionalExecutor } from './conditional-orders/executor';
import { ConditionalOrderMonitor } from './conditional-orders/monitor';
import { PropagationWorker } from './conditional-orders/propagation-worker';
import { CopyTradingSync } from './copy-trading/sync';
import { closePublicClients } from './lib/clients';
import { db } from './lib/db';
import { env, paperScrubbedNotificationKeys } from './lib/env';
import { startHealthFile } from './lib/health-file';
import { startEngineHeartbeat, stopEngineHeartbeat } from './lib/metrics';
import { redis, publisher as redisPublisher } from './lib/redis';
import { installEngineTelemetryContext } from './lib/telemetry-context';
import { LiquidationAlertMonitor } from './liq-alerts/monitor';
import { PriceBus } from './market-data/price-bus';
import { MarketDataPublisher } from './market-data/publisher';
import { OrderChaser } from './order-chasing/chaser';
import { OPTION_ASK_CHASE, PERP_BOOK_CHASE } from './order-chasing/policies';
import { bootEngineInstance } from './paper/boot';
import { createPaperMatcherModule } from './paper/module';
import { PriceAlertMonitor } from './price-alerts/monitor';

installErrorTelemetry(
  env.HOKO_PAPER
    ? { service: 'engine-paper', properties: { paper: true } }
    : { service: 'engine' },
);
installEngineTelemetryContext();

let paperVenue: InstalledPaperVenue | undefined;
try {
  paperVenue = await bootEngineInstance({
    paper: env.HOKO_PAPER,
    db,
    redis,
    scrubbedNotificationKeys: paperScrubbedNotificationKeys,
  });
} catch (e) {
  captureError(e, { source: 'engine:start', fatal: true });
  console.error(
    '[engine] refusing to start:',
    e instanceof Error ? e.message : e,
  );
  await flushErrorTelemetry();
  process.exit(1);
}

const bus = new PriceBus();
const executor = new ConditionalExecutor();

const marketData = new MarketDataPublisher();
const monitor = new ConditionalOrderMonitor(bus, executor);
const chaser = new OrderChaser(bus, OPTION_ASK_CHASE);
const perpChaser = new OrderChaser(bus, PERP_BOOK_CHASE);
const copySync = new CopyTradingSync();
const liqAlerts = new LiquidationAlertMonitor(bus);
const priceAlertMonitor = new PriceAlertMonitor(bus);
const propagation = new PropagationWorker();
const accountStream = new AccountStreamManager();

const modules: { start(): Promise<void>; stop(): Promise<void> }[] = [
  marketData,
  monitor,
  chaser,
  perpChaser,
  copySync,
  propagation,
  liqAlerts,
  priceAlertMonitor,
  accountStream,
];
if (paperVenue) modules.push(createPaperMatcherModule(paperVenue));

startEngineHeartbeat();

warmTelegramOutbound();

for (const module of modules) {
  try {
    await module.start();
  } catch (e) {
    captureError(e, { source: 'engine:start', fatal: true });
    console.error('[engine] module start failed:', e);
    stopEngineHeartbeat();
    await flushErrorTelemetry();
    process.exit(1);
  }
}
console.log('[engine] started');
const stopHealthFile = env.ENGINE_HEALTH_FILE
  ? startHealthFile(env.ENGINE_HEALTH_FILE)
  : undefined;

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[engine] ${signal} received, shutting down`);
  stopHealthFile?.();
  await Promise.allSettled([...modules].reverse().map((m) => m.stop()));
  stopEngineHeartbeat();
  bus.close();
  await closePublicClients();
  redis.disconnect();
  redisPublisher.disconnect();

  await flushErrorTelemetry();
  process.exit(0);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
