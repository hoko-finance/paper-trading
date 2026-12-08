import {
  TRADE_PLAYBOOK_MAX_PER_USER,
  tradePlaybookConflict,
  tradePlaybookCreateRequest,
  tradePlaybookLimit,
  tradePlaybookList,
  tradePlaybookUpdateRequest,
  tradePlaybookView,
} from '@hoko/schemas';
import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import { bodyLimit } from 'hono/body-limit';
import {
  createTradePlaybook,
  deleteTradePlaybook,
  getTradePlaybook,
  listTradePlaybooks,
  updateTradePlaybook,
} from '../lib/trade-playbooks';
import { ensureUser } from '../lib/users';
import {
  validationDefaultHook,
  validationErrorResponse,
} from '../lib/validation-error';
import { type AuthEnv, requireAuth } from '../middleware/auth';
import { rateLimit } from '../middleware/rate-limit';

const notFound = z.object({ error: z.literal('not_found') });
const notFoundResponse = {
  description: '手册不存在或不属于当前用户（两者不区分）',
  content: { 'application/json': { schema: notFound } },
};
const idParams = z.object({ id: z.uuid() });

const playbookWriteRateLimit = rateLimit({
  windowMs: 60_000,
  max: 240,
  methods: ['POST', 'PUT', 'DELETE'],
});

const playbookBodyLimit = bodyLimit({
  maxSize: 1024 * 1024,
  onError: (c) => c.json({ error: 'payload_too_large' as const }, 413),
});
const payloadTooLarge = {
  description: '请求体超过 1MB',
  content: {
    'application/json': {
      schema: z.object({ error: z.literal('payload_too_large') }),
    },
  },
};

const listRoute = createRoute({
  method: 'get',
  path: '/',
  middleware: [requireAuth] as const,
  responses: {
    200: {
      description: '当前用户的交易手册列表（不带正文），按最后修改时间倒序',
      content: { 'application/json': { schema: tradePlaybookList } },
    },
  },
});

const getRoute = createRoute({
  method: 'get',
  path: '/{id}',
  middleware: [requireAuth] as const,
  request: { params: idParams },
  responses: {
    200: {
      description: '单份交易手册（含正文）',
      content: { 'application/json': { schema: tradePlaybookView } },
    },
    400: validationErrorResponse,
    404: notFoundResponse,
  },
});

const createPlaybookRoute = createRoute({
  method: 'post',
  path: '/',
  middleware: [requireAuth, playbookWriteRateLimit, playbookBodyLimit] as const,
  request: {
    body: {
      content: {
        'application/json': { schema: tradePlaybookCreateRequest },
      },
    },
  },
  responses: {
    201: {
      description: '新建交易手册（标题必填，正文缺省为空文档）',
      content: { 'application/json': { schema: tradePlaybookView } },
    },
    400: validationErrorResponse,
    409: {
      description: `playbook_limit：每个用户最多 ${TRADE_PLAYBOOK_MAX_PER_USER} 份`,
      content: { 'application/json': { schema: tradePlaybookLimit } },
    },
    413: payloadTooLarge,
  },
});

const updateRoute = createRoute({
  method: 'put',
  path: '/{id}',
  middleware: [requireAuth, playbookWriteRateLimit, playbookBodyLimit] as const,
  request: {
    params: idParams,
    body: {
      content: {
        'application/json': { schema: tradePlaybookUpdateRequest },
      },
    },
  },
  responses: {
    200: {
      description: '更新交易手册（标题、正文至少给一个），回执是更新后的整份',
      content: { 'application/json': { schema: tradePlaybookView } },
    },
    400: validationErrorResponse,
    404: notFoundResponse,
    409: {
      description:
        'playbook_conflict：baseUpdatedAt 与库里的版本不一致（别处已改过），' +
        '没有写入；响应带最新的那份',
      content: { 'application/json': { schema: tradePlaybookConflict } },
    },
    413: payloadTooLarge,
  },
});

const deleteRoute = createRoute({
  method: 'delete',
  path: '/{id}',
  middleware: [requireAuth, playbookWriteRateLimit] as const,
  request: { params: idParams },
  responses: {
    200: {
      description: '删除交易手册',
      content: {
        'application/json': { schema: z.object({ ok: z.literal(true) }) },
      },
    },
    400: validationErrorResponse,
    404: notFoundResponse,
  },
});

export const tradePlaybooksRoutes = new OpenAPIHono<AuthEnv>({
  defaultHook: validationDefaultHook(),
})
  .openapi(listRoute, async (c) => {
    const user = await ensureUser(c.get('privyDid'));
    return c.json({ playbooks: await listTradePlaybooks(user.id) }, 200);
  })
  .openapi(getRoute, async (c) => {
    const user = await ensureUser(c.get('privyDid'));
    const p = await getTradePlaybook(user.id, c.req.valid('param').id);
    if (!p) return c.json({ error: 'not_found' as const }, 404);
    return c.json(p, 200);
  })
  .openapi(createPlaybookRoute, async (c) => {
    const user = await ensureUser(c.get('privyDid'));
    const r = await createTradePlaybook(user.id, c.req.valid('json'));
    if (!r.ok) return c.json({ error: r.error, limit: r.limit }, r.status);
    return c.json(r.playbook, 201);
  })
  .openapi(updateRoute, async (c) => {
    const user = await ensureUser(c.get('privyDid'));
    const r = await updateTradePlaybook(
      user.id,
      c.req.valid('param').id,
      c.req.valid('json'),
    );
    if (r.ok) return c.json(r.playbook, 200);
    if (r.status === 404) return c.json({ error: r.error }, 404);
    return c.json({ error: r.error, playbook: r.playbook }, 409);
  })
  .openapi(deleteRoute, async (c) => {
    const user = await ensureUser(c.get('privyDid'));
    if (!(await deleteTradePlaybook(user.id, c.req.valid('param').id))) {
      return c.json({ error: 'not_found' as const }, 404);
    }
    return c.json({ ok: true as const }, 200);
  });
