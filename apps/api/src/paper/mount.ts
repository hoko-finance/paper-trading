import type { OpenAPIHono } from '@hono/zod-openapi';
import type { MiddlewareHandler } from 'hono';
import { registerCloudRoutes } from '../cloud-routes';
import { paperApp } from './routes';

export const PAPER_OPEN_ACCOUNT_METHODS: ReadonlySet<string> = new Set([
  'GET',
  'HEAD',
  'OPTIONS',
  'PATCH',
]);

const closedInPaper: MiddlewareHandler = async (c, next) => {
  if (!PAPER_OPEN_ACCOUNT_METHODS.has(c.req.method)) {
    return c.text('404 Not Found', 404);
  }
  await next();
};

const marketDataClosedInPaper: MiddlewareHandler = async (c) =>
  c.text('404 Not Found', 404);

export function installPaperRouteGuards(app: OpenAPIHono): void {
  app.use('/exchange-accounts', closedInPaper);
  app.use('/exchange-accounts/*', closedInPaper);
  app.use('/market-data', marketDataClosedInPaper);
  app.use('/market-data/*', marketDataClosedInPaper);
}

export function mountEditionRoutes(app: OpenAPIHono, paper: boolean): void {
  if (paper) {
    app.route('/', paperApp);
    return;
  }
  registerCloudRoutes(app);
}
