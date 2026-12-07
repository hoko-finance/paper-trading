import { schema } from '@hoko/db';
import {
  CHART_STATE_MAX_BYTES,
  CHART_STATES_MAX,
  chartStates,
  parseChartStateKeys,
  perpWatchlist,
  reorderWatchlistRequest,
  setChartStateRequest,
  setChartStateResponse,
  setUserLanguageRequest,
  setWatchlistItemRequest,
  userLang,
  userPreferences,
  WATCHLIST_MAX,
  watchlistChangedResponse,
} from '@hoko/schemas';
import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import { eq } from 'drizzle-orm';
import { bodyLimit } from 'hono/body-limit';
import { readChartStates, writeChartState } from '../lib/chart-states';
import { db } from '../lib/db';
import { ensureUser } from '../lib/users';
import {
  listWatchlist,
  reorderWatchlist,
  setWatchlistItem,
} from '../lib/watchlist';
import { type AuthEnv, requireAuth } from '../middleware/auth';
import { rateLimit } from '../middleware/rate-limit';

const { users } = schema;

const getRoute = createRoute({
  method: 'get',
  path: '/',
  responses: {
    200: {
      description: '账号级偏好；lang 为 null 表示从没设置过',
      content: { 'application/json': { schema: userPreferences } },
    },
  },
});

const setLanguageRoute = createRoute({
  method: 'put',
  path: '/language',
  request: {
    body: {
      content: { 'application/json': { schema: setUserLanguageRequest } },
    },
  },
  responses: {
    200: {
      description: '语言已保存（幂等）',
      content: { 'application/json': { schema: userPreferences } },
    },
  },
});

const getWatchlistRoute = createRoute({
  method: 'get',
  path: '/watchlist',
  responses: {
    200: {
      description:
        '自选合约（跨交易所；未手动排过的按收藏时间倒序在前，排过的按手动顺序在后）',
      content: { 'application/json': { schema: perpWatchlist } },
    },
  },
});

const setWatchlistItemRoute = createRoute({
  method: 'put',
  path: '/watchlist',
  request: {
    body: {
      content: { 'application/json': { schema: setWatchlistItemRequest } },
    },
  },
  responses: {
    200: {
      description: '已收藏 / 已取消（幂等），返回变更后的整份清单',
      content: { 'application/json': { schema: perpWatchlist } },
    },
    409: {
      description: `自选已达上限（${WATCHLIST_MAX} 条）`,
      content: {
        'application/json': {
          schema: z.object({ error: z.literal('watchlist_full') }),
        },
      },
    },
  },
});

const reorderWatchlistRoute = createRoute({
  method: 'put',
  path: '/watchlist/order',
  request: {
    body: {
      content: { 'application/json': { schema: reorderWatchlistRequest } },
    },
  },
  responses: {
    200: {
      description: '已按给定顺序保存，返回变更后的整份清单',
      content: { 'application/json': { schema: perpWatchlist } },
    },
    409: {
      description:
        '提交的集合与库里现有的不同（别的设备刚加星 / 取消星），未写入；带最新清单',
      content: { 'application/json': { schema: watchlistChangedResponse } },
    },
  },
});

const getChartStatesRoute = createRoute({
  method: 'get',
  path: '/chart-states',
  request: {
    query: z.object({
      keys: z.string().max(4096),
    }),
  },
  responses: {
    200: {
      description: '这些键里存过的那几个（没存过的不在结果里）',
      content: { 'application/json': { schema: chartStates } },
    },
    400: {
      description: '键为空、太多或形状不认识',
      content: {
        'application/json': {
          schema: z.object({ error: z.literal('invalid_keys') }),
        },
      },
    },
  },
});

const setChartStateRoute = createRoute({
  method: 'put',
  path: '/chart-states',
  request: {
    body: {
      content: { 'application/json': { schema: setChartStateRequest } },
    },
  },
  responses: {
    200: {
      description: '已覆盖 / 已删除（幂等）',
      content: { 'application/json': { schema: setChartStateResponse } },
    },
    409: {
      description: `已存的键达到上限（${CHART_STATES_MAX} 个）`,
      content: {
        'application/json': {
          schema: z.object({ error: z.literal('chart_states_full') }),
        },
      },
    },
  },
});

const router = new OpenAPIHono<AuthEnv>();
router.use('*', requireAuth);
router.use('*', rateLimit({ windowMs: 60_000, max: 120, methods: ['GET'] }));
router.use(
  '/language',
  rateLimit({ windowMs: 60_000, max: 20, methods: ['PUT'] }),
);
router.use(
  '/watchlist',
  rateLimit({ windowMs: 60_000, max: 60, methods: ['PUT'] }),
);
router.use(
  '/watchlist/order',
  rateLimit({ windowMs: 60_000, max: 30, methods: ['PUT'] }),
);
router.use(
  '/chart-states',
  rateLimit({ windowMs: 60_000, max: 90, methods: ['PUT'] }),
);
const chartStateBodyLimit = bodyLimit({
  maxSize: CHART_STATE_MAX_BYTES + 4096,
  onError: (c) => c.json({ error: 'payload_too_large' as const }, 413),
});
router.use('/chart-states', (c, next) =>
  c.req.method === 'PUT' ? chartStateBodyLimit(c, next) : next(),
);

export const preferencesRoutes = router
  .openapi(getRoute, async (c) => {
    const user = await ensureUser(c.get('privyDid'));
    const parsed = userLang.safeParse(user.lang);
    return c.json({ lang: parsed.success ? parsed.data : null }, 200);
  })
  .openapi(setLanguageRoute, async (c) => {
    const { lang } = c.req.valid('json');
    const user = await ensureUser(c.get('privyDid'));
    await db.update(users).set({ lang }).where(eq(users.id, user.id));
    return c.json({ lang }, 200);
  })
  .openapi(getWatchlistRoute, async (c) => {
    const user = await ensureUser(c.get('privyDid'));
    return c.json({ symbols: await listWatchlist(user.id) }, 200);
  })
  .openapi(setWatchlistItemRoute, async (c) => {
    const { symbol, starred } = c.req.valid('json');
    const user = await ensureUser(c.get('privyDid'));
    const r = await setWatchlistItem(user.id, symbol, starred);
    if (!r.ok) return c.json({ error: r.error }, 409);
    return c.json({ symbols: await listWatchlist(user.id) }, 200);
  })
  .openapi(reorderWatchlistRoute, async (c) => {
    const { symbols } = c.req.valid('json');
    const user = await ensureUser(c.get('privyDid'));
    const r = await reorderWatchlist(user.id, symbols);
    if (!r.ok) return c.json({ error: r.error, symbols: r.symbols }, 409);
    return c.json({ symbols: r.symbols }, 200);
  })
  .openapi(getChartStatesRoute, async (c) => {
    const keys = parseChartStateKeys(c.req.valid('query').keys);
    if (!keys) return c.json({ error: 'invalid_keys' as const }, 400);
    const user = await ensureUser(c.get('privyDid'));
    return c.json({ states: await readChartStates(user.id, keys) }, 200);
  })
  .openapi(setChartStateRoute, async (c) => {
    const { key, value } = c.req.valid('json');
    const user = await ensureUser(c.get('privyDid'));
    const r = await writeChartState(user.id, key, value);
    if (!r.ok) return c.json({ error: r.error }, 409);
    return c.json({ key, updatedAt: r.updatedAt }, 200);
  });
