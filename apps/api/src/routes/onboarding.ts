import { schema } from '@hoko/db';
import {
  acceptLegalConsentRequest,
  LEGAL_TERMS_VERSION,
  legalConsentStatus,
} from '@hoko/schemas';
import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import { and, eq, gt, inArray, isNull, or } from 'drizzle-orm';
import { db } from '../lib/db';
import { ensureUser } from '../lib/users';
import { type AuthEnv, requireAuth } from '../middleware/auth';
import { rateLimit } from '../middleware/rate-limit';

const { exchangeAccounts, orders, tpslTemplates, users } = schema;

const onboardingTasks = z.object({
  bindExchange: z.boolean(),
  tpslTemplate: z.boolean(),
  firstTrade: z.boolean(),
});

const tasksRoute = createRoute({
  method: 'get',
  path: '/tasks',
  responses: {
    200: {
      description: '新手任务完成情况（工作台清单，纯本地读）',
      content: { 'application/json': { schema: onboardingTasks } },
    },
  },
});

const consentRoute = createRoute({
  method: 'get',
  path: '/consent',
  responses: {
    200: {
      description: '服务条款与风险免责声明的同意状态',
      content: { 'application/json': { schema: legalConsentStatus } },
    },
  },
});

const acceptConsentRoute = createRoute({
  method: 'post',
  path: '/consent',
  request: {
    body: {
      content: {
        'application/json': { schema: acceptLegalConsentRequest },
      },
    },
  },
  responses: {
    200: {
      description: '同意已记录（幂等：重复提交同版本只刷新时间戳）',
      content: { 'application/json': { schema: legalConsentStatus } },
    },
    409: {
      description:
        '提交的版本不是当前生效版本（前端页面陈旧，应刷新后重看条款）',
      content: {
        'application/json': {
          schema: z.object({
            error: z.literal('stale_terms_version'),
            currentVersion: z.string(),
          }),
        },
      },
    },
  },
});

const router = new OpenAPIHono<AuthEnv>();
router.use('*', requireAuth);
router.use('*', rateLimit({ windowMs: 60_000, max: 120, methods: ['GET'] }));
router.use(
  '/consent',
  rateLimit({ windowMs: 60_000, max: 20, methods: ['POST'] }),
);

const tasksRouter = router.openapi(tasksRoute, async (c) => {
  const user = await ensureUser(c.get('privyDid'));
  const [bound, template, trade] = await Promise.all([
    db.query.exchangeAccounts.findFirst({
      columns: { id: true },
      where: and(
        eq(exchangeAccounts.userId, user.id),
        isNull(exchangeAccounts.unboundAt),
        eq(exchangeAccounts.simulated, false),
      ),
    }),
    db.query.tpslTemplates.findFirst({
      columns: { id: true },
      where: and(
        eq(tpslTemplates.userId, user.id),
        isNull(tpslTemplates.deletedAt),
        eq(tpslTemplates.adhoc, false),
      ),
    }),
    db.query.orders.findFirst({
      columns: { id: true },
      where: and(
        eq(orders.userId, user.id),
        eq(orders.simulated, false),
        or(
          inArray(orders.status, ['filled', 'partiallyFilled']),
          gt(orders.filledQuantity, '0'),
        ),
      ),
    }),
  ]);
  return c.json(
    {
      bindExchange: Boolean(bound),
      tpslTemplate: Boolean(template),
      firstTrade: Boolean(trade),
    },
    200,
  );
});

export const onboardingRoutes = tasksRouter
  .openapi(consentRoute, async (c) => {
    const user = await ensureUser(c.get('privyDid'));
    return c.json(
      {
        acceptedVersion: user.termsVersion,
        acceptedAt: user.termsAcceptedAt?.toISOString() ?? null,
        currentVersion: LEGAL_TERMS_VERSION,
      },
      200,
    );
  })
  .openapi(acceptConsentRoute, async (c) => {
    const { version } = c.req.valid('json');
    if (version !== LEGAL_TERMS_VERSION) {
      return c.json(
        {
          error: 'stale_terms_version' as const,
          currentVersion: LEGAL_TERMS_VERSION,
        },
        409,
      );
    }
    const user = await ensureUser(c.get('privyDid'));
    const acceptedAt = new Date();
    await db
      .update(users)
      .set({ termsVersion: version, termsAcceptedAt: acceptedAt })
      .where(eq(users.id, user.id));
    return c.json(
      {
        acceptedVersion: version,
        acceptedAt: acceptedAt.toISOString(),
        currentVersion: LEGAL_TERMS_VERSION,
      },
      200,
    );
  });
