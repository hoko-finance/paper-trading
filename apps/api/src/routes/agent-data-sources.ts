import {
  PublicInstrumentError,
  publicDataCatalogs,
  publicDataExchanges,
  publicDataProvider,
} from '@hoko/exchange-adapters';
import {
  exchangePublicDataCatalog,
  publicDataCatalogList,
  resolvedPublicInstrument,
} from '@hoko/schemas';
import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import { publicRateLimit } from '../middleware/rate-limit';

const agentDataRateLimit = publicRateLimit({ windowMs: 60_000, max: 120 });

const exchangeParam = z.string().min(1).max(32);

const errorBody = z.object({
  error: z.enum([
    'unknown_exchange',
    'invalid_symbol',
    'unsupported_market_type',
  ]),
  message: z.string(),
  supported: z.array(z.string()).optional(),
});

const listRoute = createRoute({
  method: 'get',
  path: '/data-sources',
  middleware: [agentDataRateLimit] as const,
  responses: {
    200: {
      description:
        '全部已接交易所的公开数据接口目录（端点、参数、关键返回字段、分页、限速）与合约代码换算规则',
      content: { 'application/json': { schema: publicDataCatalogList } },
    },
    429: { description: '按 IP 限速' },
  },
});

const oneRoute = createRoute({
  method: 'get',
  path: '/data-sources/{exchange}',
  middleware: [agentDataRateLimit] as const,
  request: { params: z.object({ exchange: exchangeParam }) },
  responses: {
    200: {
      description: '单个交易所的公开数据接口目录',
      content: { 'application/json': { schema: exchangePublicDataCatalog } },
    },
    404: {
      description: '没有该交易所的目录',
      content: { 'application/json': { schema: errorBody } },
    },
    429: { description: '按 IP 限速' },
  },
});

const resolveRoute = createRoute({
  method: 'get',
  path: '/instruments/resolve',
  middleware: [agentDataRateLimit] as const,
  request: {
    query: z.object({
      exchange: exchangeParam,
      symbol: z.string().min(1).max(64),
    }),
  },
  responses: {
    200: {
      description:
        '统一代码 → 交易所原生代码，并给出可直接调用的公开接口 URL（ticker、K 线、资金费率或期权汇总等）；不检查合约是否存在',
      content: { 'application/json': { schema: resolvedPublicInstrument } },
    },
    404: {
      description: '没有该交易所的目录',
      content: { 'application/json': { schema: errorBody } },
    },
    422: {
      description: 'symbol 不是 Hoko 统一代码，或该交易所不换算这种市场类型',
      content: { 'application/json': { schema: errorBody } },
    },
    429: { description: '按 IP 限速' },
  },
});

function unknownExchange(exchange: string) {
  return {
    error: 'unknown_exchange' as const,
    message: `no public-data catalog for exchange ${JSON.stringify(exchange)}`,
    supported: publicDataExchanges(),
  };
}

const CATALOG_CACHE = 'public, max-age=300';
const RESOLVE_CACHE = 'public, max-age=60';

export function createAgentDataSourcesRoutes(now: () => number = Date.now) {
  return new OpenAPIHono()
    .openapi(listRoute, (c) => {
      c.header('Cache-Control', CATALOG_CACHE);
      return c.json({ exchanges: publicDataCatalogs() }, 200);
    })
    .openapi(oneRoute, (c) => {
      const { exchange } = c.req.valid('param');
      const provider = publicDataProvider(exchange);
      if (!provider) return c.json(unknownExchange(exchange), 404);
      c.header('Cache-Control', CATALOG_CACHE);
      return c.json(provider.catalog, 200);
    })
    .openapi(resolveRoute, (c) => {
      const { exchange, symbol } = c.req.valid('query');
      const provider = publicDataProvider(exchange);
      if (!provider) return c.json(unknownExchange(exchange), 404);
      try {
        const resolved = provider.resolve(symbol, now());
        c.header('Cache-Control', RESOLVE_CACHE);
        return c.json(resolved, 200);
      } catch (err) {
        if (!(err instanceof PublicInstrumentError)) throw err;
        return c.json({ error: err.code, message: err.message }, 422);
      }
    });
}

export const agentDataSourcesRoutes = createAgentDataSourcesRoutes();
