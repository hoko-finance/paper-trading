import { exchangeId } from '@hoko/schemas';
import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import { listLocalOptionSettlements } from '../lib/option-settlements';
import { ensureUser } from '../lib/users';
import { type AuthEnv, requireAuth } from '../middleware/auth';
import { rateLimit } from '../middleware/rate-limit';

const optionSettlementRow = z.object({
  exchange: exchangeId,
  symbol: z.string(),
  side: z.enum(['long', 'short']).optional(),
  quantity: z.string().optional(),
  settlementPrice: z.string().optional(),
  pnl: z.string(),
  pnlCurrency: z.string(),
  simulated: z.boolean(),
  settledTs: z.number(),
});

const optionSettlementsResult = z.object({
  settlements: z.array(optionSettlementRow),
  nextCursor: z.string().optional(),
});

const listRoute = createRoute({
  method: 'get',
  path: '/',
  middleware: [
    requireAuth,
    rateLimit({ windowMs: 60_000, max: 120, methods: ['GET'] }),
  ] as const,
  request: {
    query: z.object({
      limit: z.coerce.number().int().min(1).max(200).optional(),
      cursor: z.string().max(128).optional(),
    }),
  },
  responses: {
    200: {
      description:
        '期权到期交割/行权的结算流水（游标分页，settled_at 倒序）。' +
        '历史口径同永续历史委托：解绑账户后历史仍可见，不返回 error 空态',
      content: { 'application/json': { schema: optionSettlementsResult } },
    },
  },
});

const router = new OpenAPIHono<AuthEnv>();

export const optionSettlementsRoutes = router.openapi(listRoute, async (c) => {
  const { limit, cursor } = c.req.valid('query');
  const user = await ensureUser(c.get('privyDid'));
  return c.json(
    await listLocalOptionSettlements(user.id, { limit, cursor }),
    200,
  );
});
