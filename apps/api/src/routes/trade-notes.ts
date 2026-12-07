import { tradeNotePutRequest, tradeNotePutResult } from '@hoko/schemas';
import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import {
  deleteTradeNote,
  type NoteAnchor,
  putTradeNote,
} from '../lib/trade-notes';
import { ensureUser } from '../lib/users';
import {
  validationDefaultHook,
  validationErrorResponse,
} from '../lib/validation-error';
import { type AuthEnv, requireAuth } from '../middleware/auth';
import { rateLimit } from '../middleware/rate-limit';

const notFound = z.object({ error: z.literal('not_found') });

const noteWriteRateLimit = rateLimit({
  windowMs: 60_000,
  max: 60,
  methods: ['PUT', 'DELETE'],
});

const ANCHORS = {
  orders: {
    param: 'orderId',
    label: '委托（hoko.orders.id）',
    anchor: (id: string): NoteAnchor => ({ kind: 'order', orderId: id }),
  },
  'plan-orders': {
    param: 'planRequestId',
    label: '计划委托（perp_plan_order_requests.id）',
    anchor: (id: string): NoteAnchor => ({ kind: 'plan', planRequestId: id }),
  },
  positions: {
    param: 'anchorLotId',
    label: '仓位（首个 lot 的 id）',
    anchor: (id: string): NoteAnchor => ({ kind: 'lot', lotId: id }),
  },
} as const;

function putRoute<Path extends string, P extends string>(
  path: Path,
  param: P,
  label: string,
) {
  return createRoute({
    method: 'put',
    path,
    middleware: [requireAuth, noteWriteRateLimit] as const,
    request: {
      params: z.object({ [param]: z.uuid() } as Record<P, z.ZodUUID>),
      body: {
        content: { 'application/json': { schema: tradeNotePutRequest } },
      },
    },
    responses: {
      200: {
        description:
          `写入${label}上的交易理由（有则覆盖）。doc 的纯文本为空 = 删除，` +
          '此时回执不带 note',
        content: { 'application/json': { schema: tradeNotePutResult } },
      },
      400: validationErrorResponse,
      404: {
        description: '锚点不存在或不属于当前用户（两者不区分）',
        content: { 'application/json': { schema: notFound } },
      },
    },
  });
}

function deleteRoute<Path extends string, P extends string>(
  path: Path,
  param: P,
  label: string,
) {
  return createRoute({
    method: 'delete',
    path,
    middleware: [requireAuth, noteWriteRateLimit] as const,
    request: {
      params: z.object({ [param]: z.uuid() } as Record<P, z.ZodUUID>),
    },
    responses: {
      200: {
        description: `删除${label}上的交易理由（幂等：本来没有也回 ok）`,
        content: {
          'application/json': { schema: z.object({ ok: z.literal(true) }) },
        },
      },
      400: validationErrorResponse,
      404: {
        description: '锚点不存在或不属于当前用户（两者不区分）',
        content: { 'application/json': { schema: notFound } },
      },
    },
  });
}

const { orders: O, 'plan-orders': P, positions: L } = ANCHORS;
const putOrder = putRoute('/orders/{orderId}', O.param, O.label);
const deleteOrder = deleteRoute('/orders/{orderId}', O.param, O.label);
const putPlan = putRoute('/plan-orders/{planRequestId}', P.param, P.label);
const deletePlan = deleteRoute(
  '/plan-orders/{planRequestId}',
  P.param,
  P.label,
);
const putPosition = putRoute('/positions/{anchorLotId}', L.param, L.label);
const deletePosition = deleteRoute(
  '/positions/{anchorLotId}',
  L.param,
  L.label,
);

export const tradeNotesRoutes = new OpenAPIHono<AuthEnv>({
  defaultHook: validationDefaultHook(),
})
  .openapi(putOrder, async (c) => {
    const user = await ensureUser(c.get('privyDid'));
    const r = await putTradeNote(
      user.id,
      O.anchor(c.req.valid('param').orderId),
      c.req.valid('json').doc,
    );
    if (!r.ok) return c.json({ error: r.error }, r.status);
    return c.json(r.note ? { note: r.note } : {}, 200);
  })
  .openapi(deleteOrder, async (c) => {
    const user = await ensureUser(c.get('privyDid'));
    const r = await deleteTradeNote(
      user.id,
      O.anchor(c.req.valid('param').orderId),
    );
    if (!r.ok) return c.json({ error: r.error }, r.status);
    return c.json({ ok: true as const }, 200);
  })
  .openapi(putPlan, async (c) => {
    const user = await ensureUser(c.get('privyDid'));
    const r = await putTradeNote(
      user.id,
      P.anchor(c.req.valid('param').planRequestId),
      c.req.valid('json').doc,
    );
    if (!r.ok) return c.json({ error: r.error }, r.status);
    return c.json(r.note ? { note: r.note } : {}, 200);
  })
  .openapi(deletePlan, async (c) => {
    const user = await ensureUser(c.get('privyDid'));
    const r = await deleteTradeNote(
      user.id,
      P.anchor(c.req.valid('param').planRequestId),
    );
    if (!r.ok) return c.json({ error: r.error }, r.status);
    return c.json({ ok: true as const }, 200);
  })
  .openapi(putPosition, async (c) => {
    const user = await ensureUser(c.get('privyDid'));
    const r = await putTradeNote(
      user.id,
      L.anchor(c.req.valid('param').anchorLotId),
      c.req.valid('json').doc,
    );
    if (!r.ok) return c.json({ error: r.error }, r.status);
    return c.json(r.note ? { note: r.note } : {}, 200);
  })
  .openapi(deletePosition, async (c) => {
    const user = await ensureUser(c.get('privyDid'));
    const r = await deleteTradeNote(
      user.id,
      L.anchor(c.req.valid('param').anchorLotId),
    );
    if (!r.ok) return c.json({ error: r.error }, r.status);
    return c.json({ ok: true as const }, 200);
  });
