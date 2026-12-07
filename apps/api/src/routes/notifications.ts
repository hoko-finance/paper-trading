import {
  deliverToUser,
  nt,
  pushConfigured,
  resolveUserLang,
  telegramConfigured,
} from '@hoko/notifications';
import {
  deletePushSubscriptionRequest,
  listNotificationsQuery,
  listNotificationsResponse,
  markNotificationsReadRequest,
  markNotificationsReadResponse,
  notificationPreferences,
  pushSubscriptionResult,
  telegramLinkCode,
  telegramStatus,
  updateTelegramBindingRequest,
  upsertPushSubscriptionRequest,
} from '@hoko/schemas';
import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import { db } from '../lib/db';
import {
  claimPushSubscription,
  deletePushSubscription,
  latestPreferences,
  listNotifications,
  markNotificationsRead,
  syncNotificationPreferences,
  upsertPushSubscription,
} from '../lib/notifications';
import {
  deleteTelegramBinding,
  issueTelegramLinkCode,
  setTelegramBindingEnabled,
  telegramStatusFor,
  telegramWebhookHandler,
} from '../lib/telegram-link';
import { ensureUser } from '../lib/users';
import {
  type AuthEnv,
  requireAuth,
  verifyAccessToken,
} from '../middleware/auth';
import { rateLimit } from '../middleware/rate-limit';

const okResponse = z.object({ ok: z.literal(true) });

const listRoute = createRoute({
  method: 'get',
  path: '/',
  request: { query: listNotificationsQuery },
  responses: {
    200: {
      description: '站内通知列表（游标分页）+ 未读总数',
      content: { 'application/json': { schema: listNotificationsResponse } },
    },
  },
});

const readRoute = createRoute({
  method: 'post',
  path: '/read',
  request: {
    body: {
      content: { 'application/json': { schema: markNotificationsReadRequest } },
    },
  },
  responses: {
    200: {
      description: '标记已读（不传 ids = 全部已读）',
      content: {
        'application/json': { schema: markNotificationsReadResponse },
      },
    },
  },
});

const subscribeRoute = createRoute({
  method: 'post',
  path: '/subscriptions',
  request: {
    body: {
      content: {
        'application/json': { schema: upsertPushSubscriptionRequest },
      },
    },
  },
  responses: {
    200: {
      description: '订阅已登记（幂等：开启推送与偏好变更都发这一支）',
      content: { 'application/json': { schema: pushSubscriptionResult } },
    },
    401: {
      description: '既没有有效 token，也不是可认领的换端点请求',
      content: {
        'application/json': {
          schema: z.object({ error: z.literal('unauthorized') }),
        },
      },
    },
  },
});

const unsubscribeRoute = createRoute({
  method: 'delete',
  path: '/subscriptions',
  request: {
    body: {
      content: {
        'application/json': { schema: deletePushSubscriptionRequest },
      },
    },
  },
  responses: {
    200: {
      description: '订阅台账已删除',
      content: { 'application/json': { schema: okResponse } },
    },
  },
});

const preferencesRoute = createRoute({
  method: 'post',
  path: '/preferences',
  request: {
    body: {
      content: { 'application/json': { schema: notificationPreferences } },
    },
  },
  responses: {
    200: {
      description: '偏好已同步到该用户全部投递端（推送端点 + Telegram 会话）',
      content: { 'application/json': { schema: okResponse } },
    },
  },
});

const getPreferencesRoute = createRoute({
  method: 'get',
  path: '/preferences',
  responses: {
    200: {
      description:
        '该用户在服务端的偏好（以此为准）；从未设置过时为 null，前端用本机那份初始化',
      content: {
        'application/json': {
          schema: z.object({ preferences: notificationPreferences.nullable() }),
        },
      },
    },
  },
});

const testRoute = createRoute({
  method: 'post',
  path: '/test',
  responses: {
    200: {
      description:
        '向该用户全部投递端发一条测试通知（不进站内列表，不受免打扰限制）',
      content: {
        'application/json': {
          schema: z.object({
            ok: z.literal(true),
            pushConfigured: z.boolean(),
          }),
        },
      },
    },
  },
});

const telegramStatusRoute = createRoute({
  method: 'get',
  path: '/telegram',
  responses: {
    200: {
      description: 'Telegram 绑定状态',
      content: { 'application/json': { schema: telegramStatus } },
    },
  },
});

const telegramLinkRoute = createRoute({
  method: 'post',
  path: '/telegram/link-code',
  responses: {
    200: {
      description: '签发一次性绑定码与深链（10 分钟有效，用后即焚）',
      content: { 'application/json': { schema: telegramLinkCode } },
    },
    503: {
      description: '服务端未配置 Telegram Bot Token',
      content: {
        'application/json': {
          schema: z.object({ error: z.literal('telegram_not_configured') }),
        },
      },
    },
  },
});

const telegramUpdateRoute = createRoute({
  method: 'patch',
  path: '/telegram/{id}',
  request: {
    params: z.object({ id: z.uuid() }),
    body: {
      content: {
        'application/json': { schema: updateTelegramBindingRequest },
      },
    },
  },
  responses: {
    200: {
      description: '绑定投递开关已更新',
      content: { 'application/json': { schema: okResponse } },
    },
    404: {
      description: '绑定不存在或不属于当前用户',
      content: {
        'application/json': {
          schema: z.object({ error: z.literal('not_found') }),
        },
      },
    },
  },
});

const telegramDeleteRoute = createRoute({
  method: 'delete',
  path: '/telegram/{id}',
  request: { params: z.object({ id: z.uuid() }) },
  responses: {
    200: {
      description: '绑定已解除',
      content: { 'application/json': { schema: okResponse } },
    },
    404: {
      description: '绑定不存在或不属于当前用户',
      content: {
        'application/json': {
          schema: z.object({ error: z.literal('not_found') }),
        },
      },
    },
  },
});

const router = new OpenAPIHono<AuthEnv>();

function isOpenPath(path: string): boolean {
  const clean = path.replace(/\/+$/, '');
  return clean.endsWith('/telegram/webhook');
}

router.use('*', async (c, next) => {
  if (isOpenPath(c.req.path)) return next();
  if (
    c.req.method === 'POST' &&
    c.req.path.replace(/\/+$/, '').endsWith('/subscriptions')
  ) {
    const did = await verifyAccessToken(
      c.req.header('Authorization')?.replace(/^Bearer /, ''),
    );
    if (did) c.set('privyDid', did);
    return next();
  }
  return requireAuth(c, next);
});

const writeLimiter = rateLimit({
  windowMs: 60_000,
  max: 60,
  methods: ['POST', 'PATCH', 'DELETE'],
});
router.use('*', rateLimit({ windowMs: 60_000, max: 180, methods: ['GET'] }));
router.use('*', (c, next) =>
  isOpenPath(c.req.path) ? next() : writeLimiter(c, next),
);
router.use(
  '/telegram/webhook',
  rateLimit({ windowMs: 60_000, max: 600, methods: ['POST'] }),
);
router.use('/test', rateLimit({ windowMs: 60_000, max: 5, methods: ['POST'] }));
router.use(
  '/telegram/link-code',
  rateLimit({ windowMs: 60_000, max: 10, methods: ['POST'] }),
);

router.post('/telegram/webhook', async (c) => {
  const inbound = telegramWebhookHandler();
  if (!inbound) return c.json({ error: 'not_found' as const }, 404);
  return inbound.handleWebhook(c.req.raw);
});

export const notificationsRoutes = router
  .openapi(listRoute, async (c) => {
    const { cursor, limit, category, group, unread } = c.req.valid('query');
    const user = await ensureUser(c.get('privyDid'));
    return c.json(
      await listNotifications(user.id, {
        ...(cursor ? { cursor } : {}),
        ...(limit !== undefined ? { limit } : {}),
        ...(category ? { category } : {}),
        ...(group ? { group } : {}),
        ...(unread ? { unread: true } : {}),
      }),
      200,
    );
  })
  .openapi(readRoute, async (c) => {
    const { ids } = c.req.valid('json');
    const user = await ensureUser(c.get('privyDid'));
    return c.json(await markNotificationsRead(user.id, ids), 200);
  })
  .openapi(subscribeRoute, async (c) => {
    const { subscription, preferences, previousEndpoint } = c.req.valid('json');
    const privyDid = c.get('privyDid') as string | undefined;

    if (!privyDid) {
      if (previousEndpoint) {
        await claimPushSubscription(previousEndpoint, subscription);
        return c.json({ ok: true as const, claimed: true }, 200);
      }
      return c.json({ error: 'unauthorized' as const }, 401);
    }

    const user = await ensureUser(privyDid);
    await upsertPushSubscription(user.id, subscription, preferences);
    if (preferences) await syncNotificationPreferences(user.id, preferences);
    return c.json({ ok: true as const, claimed: false }, 200);
  })
  .openapi(unsubscribeRoute, async (c) => {
    const { endpoint } = c.req.valid('json');
    const user = await ensureUser(c.get('privyDid'));
    await deletePushSubscription(user.id, endpoint);
    return c.json({ ok: true as const }, 200);
  })
  .openapi(getPreferencesRoute, async (c) => {
    const user = await ensureUser(c.get('privyDid'));
    return c.json({ preferences: await latestPreferences(user.id) }, 200);
  })
  .openapi(preferencesRoute, async (c) => {
    const user = await ensureUser(c.get('privyDid'));
    await syncNotificationPreferences(user.id, c.req.valid('json'));
    return c.json({ ok: true as const }, 200);
  })
  .openapi(testRoute, async (c) => {
    const user = await ensureUser(c.get('privyDid'));
    const lang = await resolveUserLang(db, user.id);
    await deliverToUser(
      db,
      user.id,
      {
        title: nt(lang, 'test-hoko-test-notification'),
        body: nt(lang, 'test-all-set-receive-hoko-trading-notifications'),
        url: '/notifications',
        tag: 'hoko-test',
        timestamp: Date.now(),
      },
      { ignorePreferences: true, lang },
    );
    return c.json({ ok: true as const, pushConfigured: pushConfigured() }, 200);
  })
  .openapi(telegramStatusRoute, async (c) => {
    const user = await ensureUser(c.get('privyDid'));
    return c.json(await telegramStatusFor(user.id), 200);
  })
  .openapi(telegramLinkRoute, async (c) => {
    if (!telegramConfigured()) {
      return c.json({ error: 'telegram_not_configured' as const }, 503);
    }
    const user = await ensureUser(c.get('privyDid'));
    return c.json(await issueTelegramLinkCode(user.id), 200);
  })
  .openapi(telegramUpdateRoute, async (c) => {
    const { id } = c.req.valid('param');
    const { enabled } = c.req.valid('json');
    const user = await ensureUser(c.get('privyDid'));
    const ok = await setTelegramBindingEnabled(user.id, id, enabled);
    return ok
      ? c.json({ ok: true as const }, 200)
      : c.json({ error: 'not_found' as const }, 404);
  })
  .openapi(telegramDeleteRoute, async (c) => {
    const { id } = c.req.valid('param');
    const user = await ensureUser(c.get('privyDid'));
    const ok = await deleteTelegramBinding(user.id, id);
    return ok
      ? c.json({ ok: true as const }, 200)
      : c.json({ error: 'not_found' as const }, 404);
  });
