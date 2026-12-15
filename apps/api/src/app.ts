import { captureError } from '@hoko/telemetry';
import { OpenAPIHono } from '@hono/zod-openapi';
import { cors } from 'hono/cors';
import { HTTPException } from 'hono/http-exception';
import { logger } from 'hono/logger';
import { devFallbacksEnabled, env } from './lib/env';
import { isShuttingDown } from './lib/lifecycle';
import { traceMiddleware } from './middleware/trace';
import { installPaperRouteGuards, mountEditionRoutes } from './paper/mount';
import { agentRoutes } from './routes/agent';
import { agentDataSourcesRoutes } from './routes/agent-data-sources';
import { apiKeysRoutes } from './routes/api-keys';
import { copyTradingRoutes } from './routes/copy-trading';
import { exchangeAccountsRoutes } from './routes/exchange-accounts';
import { marketDataRoutes } from './routes/market-data';
import { marketsRoutes } from './routes/markets';
import { createMcpRoutes } from './routes/mcp';
import { notificationsRoutes } from './routes/notifications';
import { OAUTH_PUBLIC_CORS_PATHS, oauthProtocolRoutes } from './routes/oauth';
import { oauthConsentRoutes } from './routes/oauth-consent';
import { onboardingRoutes } from './routes/onboarding';
import { optionSettlementsRoutes } from './routes/option-settlements';
import { optionsRoutes } from './routes/options';
import { perpsRoutes } from './routes/perps';
import { platformStatusRoutes } from './routes/platform-status';
import { positionsRoutes } from './routes/positions';
import { preferencesRoutes } from './routes/preferences';
import { priceAlertsRoutes } from './routes/price-alerts';
import { protectedResourceMetadataRoutes } from './routes/protected-resource-metadata';
import { templatesRoutes } from './routes/templates';
import { timeRoutes } from './routes/time';
import { tradeNotesRoutes } from './routes/trade-notes';
import { tradePlaybooksRoutes } from './routes/trade-playbooks';
import {
  createWsHandlers,
  upgradeWebSocket,
  wsHandshakeRateLimit,
  wsUpgradeGuard,
} from './ws/hub';

const app = new OpenAPIHono();
app.onError((err, c) => {
  const status = err instanceof HTTPException ? err.status : 500;
  if (status >= 500) {
    captureError(err, {
      source: 'http',
      method: c.req.method,
      path: c.req.routePath || c.req.path,
      status,
      userId:
        (c.var as { privyDid?: string }).privyDid ??
        (c.var as { telemetryUserId?: string }).telemetryUserId,
      trace_id: (c.var as { traceId?: string }).traceId,
    });
  }
  if (err instanceof HTTPException) return err.getResponse();
  console.error(
    `[error] unhandled ${c.req.method} ${c.req.path}:`,
    err instanceof Error ? err.stack : err,
  );
  return c.json({ error: 'internal_error' as const }, 500);
});
app.use('*', traceMiddleware);
app.use('*', logger());
const corsAllowlist = cors({
  origin: env.CORS_ORIGINS.split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  exposeHeaders: ['X-Request-Id'],
});
function corsHandledByRoute(path: string): boolean {
  return (
    path === '/agent/v1' ||
    path.startsWith('/agent/v1/') ||
    path === '/mcp' ||
    path.startsWith('/.well-known/oauth-') ||
    OAUTH_PUBLIC_CORS_PATHS.has(path)
  );
}
app.use('*', (c, next) =>
  corsHandledByRoute(c.req.path) ? next() : corsAllowlist(c, next),
);

if (env.HOKO_PAPER) installPaperRouteGuards(app);

const routes = app
  .get('/health', (c) =>
    isShuttingDown()
      ? c.json({ ok: false as const, status: 'shutting_down' as const }, 503)
      : c.json({ ok: true as const, status: 'ok' as const }, 200),
  )
  .route('/time', timeRoutes)
  .route('/platform', platformStatusRoutes)
  .route('/agent/v1', agentDataSourcesRoutes)
  .route('/exchange-accounts', exchangeAccountsRoutes)
  .route('/markets', marketsRoutes)
  .route('/options', optionsRoutes)
  .route('/options/settlements', optionSettlementsRoutes)
  .route('/perps', perpsRoutes)
  .route('/positions', positionsRoutes)
  .route('/templates', templatesRoutes)
  .route('/copy-trading', copyTradingRoutes)
  .route('/onboarding', onboardingRoutes)
  .route('/preferences', preferencesRoutes)
  .route('/notifications', notificationsRoutes)
  .route('/trade-notes', tradeNotesRoutes)
  .route('/trade-playbooks', tradePlaybooksRoutes)
  .route('/price-alerts', priceAlertsRoutes)
  .route('/api-keys', apiKeysRoutes)
  .route('/market-data', marketDataRoutes)
  .route('/oauth', oauthConsentRoutes)
  .get(
    '/ws',
    wsHandshakeRateLimit,
    wsUpgradeGuard,
    upgradeWebSocket(createWsHandlers),
  );

app.route('/agent/v1', agentRoutes);

app.route('/mcp', createMcpRoutes());
app.route(
  '/.well-known/oauth-protected-resource',
  protectedResourceMetadataRoutes,
);

app.route('/', oauthProtocolRoutes);

mountEditionRoutes(app, env.HOKO_PAPER);

if (devFallbacksEnabled || env.EXPOSE_OPENAPI_DOC) {
  app.doc('/doc', {
    openapi: '3.1.0',
    info: { title: 'Hoko API', version: '0.0.1' },
  });
}

export type AppType = typeof routes;
export type { PaperAppType } from './paper/routes';
export { app };
