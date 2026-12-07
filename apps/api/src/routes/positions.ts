import {
  activityFillsQuery,
  activityFillsResult,
  activityListQuery,
  activityOrderHistoryQuery,
  activityOrderHistoryResult,
  activityOrdersResult,
  activityTriggerOrdersQuery,
  activityTriggerOrdersResult,
  positionHistoryQuery,
  positionHistoryResult,
  positionsSummaryResult,
} from '@hoko/schemas';
import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import {
  listActivityFills,
  listActivityOpenOrders,
  listActivityOrderHistory,
  listActivityTriggerOrders,
} from '../lib/activity';
import { cancelConditionalOrder } from '../lib/conditional-orders';
import { listPositionHistory } from '../lib/position-history';
import { getPositionsSummary, latestEquityUsd } from '../lib/position-summary';
import { reconcileBackstopAfterLegCancel } from '../lib/protection-set-write';
import { ensureUser } from '../lib/users';
import { validationDefaultHook } from '../lib/validation-error';
import { type AuthEnv, requireAuth } from '../middleware/auth';
import { rateLimit } from '../middleware/rate-limit';
import {
  amendTriggerOrder,
  TRIGGER_ORDER_AMEND_FIELD_LABEL,
  TRIGGER_ORDER_AMEND_RATE,
  triggerOrderAmendRequestBody,
  triggerOrderAmendResponses,
} from './trigger-order-amend';

const upstreamError = z.object({ error: z.string() });

const panelReadRateLimit = rateLimit({
  windowMs: 60_000,
  max: 120,
  methods: ['GET'],
});

const summaryRoute = createRoute({
  method: 'get',
  path: '/summary',
  middleware: [requireAuth, panelReadRateLimit] as const,
  responses: {
    200: {
      description:
        '跨品类持仓 + 逐行派生风险 + 组合汇总（读本地快照，与两条同步管线、' +
        'engine 爆仓预警同源）。**不分页**：仓位天然有界，且快照每轮整体重建、' +
        '没有稳定的游标排序键。error 有值时 positions 恒为空',
      content: { 'application/json': { schema: positionsSummaryResult } },
    },
    500: {
      description: '服务端内部错误',
      content: { 'application/json': { schema: upstreamError } },
    },
  },
});

const historyRoute = createRoute({
  method: 'get',
  path: '/history',
  middleware: [requireAuth, panelReadRateLimit] as const,
  request: { query: positionHistoryQuery },
  responses: {
    200: {
      description:
        '复盘：一行 = 一个已平完的仓位（由 lot 台账推算，平仓委托在 closes 里），' +
        '按 (最后平仓时间, 仓位键) 游标分页。已实现盈亏 = 平仓收益 + 手续费 + 资金费；' +
        '资金费取交易所历史仓位记录，配不上时在覆盖区间内对流水求和，都不行则 ' +
        'fundingSource=unknown、fundingIncluded=false（盈亏不含资金费）。' +
        '统计只算实盘已平仓位：胜率 / 均盈均亏只用可完整归因的仓位，' +
        '累计已实现盈亏另含不可归因仓位里已归因的平仓与已知资金费',
      content: { 'application/json': { schema: positionHistoryResult } },
    },
    500: {
      description: '服务端内部错误',
      content: { 'application/json': { schema: upstreamError } },
    },
  },
});

const openOrdersRoute = createRoute({
  method: 'get',
  path: '/orders',
  middleware: [requireAuth, panelReadRateLimit] as const,
  request: { query: activityListQuery },
  responses: {
    200: {
      description:
        '在途委托（永续 ∪ 期权，读本地 orders 表，游标分页）。' +
        '**只含活跃账户的行**——解绑账户的在途行撤改不了，展示只会误导。' +
        'error 有值时 orders 恒为空',
      content: { 'application/json': { schema: activityOrdersResult } },
    },
    500: {
      description: '服务端内部错误',
      content: { 'application/json': { schema: upstreamError } },
    },
  },
});

const orderHistoryRoute = createRoute({
  method: 'get',
  path: '/orders/history',
  middleware: [requireAuth, panelReadRateLimit] as const,
  request: { query: activityOrderHistoryQuery },
  responses: {
    200: {
      description:
        '历史委托（终态行，永续 ∪ 期权，游标分页）。本地是唯一的长期来源——' +
        '交易所的订单查询只保留 7 天。**跨全部账户**：解绑之后历史仍该看得到。' +
        'includeConditionals=true 时同一页里并回失效的条件单（计划委托被拒/' +
        '合约到期未触发/已撤销），在 conditionals 数组里，与 orders 同一把排序键',
      content: { 'application/json': { schema: activityOrderHistoryResult } },
    },
    500: {
      description: '服务端内部错误',
      content: { 'application/json': { schema: upstreamError } },
    },
  },
});

const fillHistoryRoute = createRoute({
  method: 'get',
  path: '/fills',
  middleware: [requireAuth, panelReadRateLimit] as const,
  request: { query: activityFillsQuery },
  responses: {
    200: {
      description:
        '历史成交（永续 ∪ 期权，游标分页）。默认 attribution=hoko，' +
        '**只含经本平台下的单的成交**；attribution=all 会并上用户在交易所 App 等' +
        '他端下的单的成交（fills.source=external）。两种口径都对，但它决定了' +
        '页面上所有统计的分母，故必须由调用方显式选择',
      content: { 'application/json': { schema: activityFillsResult } },
    },
    500: {
      description: '服务端内部错误',
      content: { 'application/json': { schema: upstreamError } },
    },
  },
});

const triggerCancelRoute = createRoute({
  method: 'post',
  path: '/trigger-orders/{id}/cancel',
  middleware: [
    requireAuth,
    rateLimit({ windowMs: 60_000, max: 120, methods: ['POST'] }),
  ] as const,
  request: { params: z.object({ id: z.uuid() }) },
  responses: {
    200: {
      description:
        '撤销成功。canceledSiblings：连坐撤掉的同组孤儿腿笔数（审计 T4：撤掉' +
        '入场触发单时，同一次请求建的定时平仓已经没有单可平，一并撤销）',
      content: {
        'application/json': {
          schema: z.object({
            ok: z.literal(true),
            canceledSiblings: z.number().int().positive().optional(),
          }),
        },
      },
    },
    409: {
      description:
        'position_protection_active：期权仓位级止盈止损腿（#1492），持仓还在时' +
        '只能经仓位保护集（PUT /options/positions/protection 的 remove）撤销',
      content: { 'application/json': { schema: upstreamError } },
    },
    422: {
      description: '不可撤销（已触发在途 / 已终态 / 不存在）',
      content: { 'application/json': { schema: upstreamError } },
    },
  },
});

const triggerAmendRoute = createRoute({
  method: 'patch',
  path: '/trigger-orders/{conditionalOrderId}',
  middleware: [requireAuth, rateLimit(TRIGGER_ORDER_AMEND_RATE)] as const,
  request: {
    params: z.object({ conditionalOrderId: z.uuid() }),
    body: triggerOrderAmendRequestBody,
  },
  responses: triggerOrderAmendResponses,
});

const triggerOrdersRoute = createRoute({
  method: 'get',
  path: '/trigger-orders',
  middleware: [requireAuth, panelReadRateLimit] as const,
  request: { query: activityTriggerOrdersQuery },
  responses: {
    200: {
      description:
        '条件单，**两个数组**：exchangeSide = 交易所侧判触发的计划委托' +
        '（perp_plan_orders，目前只有永续有）；platformSide = 本平台 engine 判触发' +
        '后代发的策略腿（conditional_orders）。两者撤单路径与失败模式都不同，' +
        '故合并只到视图为止。**不分页**（在管条件单天然有界，且两侧排序键不同、' +
        '跨源游标无法定义）；到界回 truncated',
      content: { 'application/json': { schema: activityTriggerOrdersResult } },
    },
    500: {
      description: '服务端内部错误',
      content: { 'application/json': { schema: upstreamError } },
    },
  },
});

export const positionsRoutes = new OpenAPIHono<AuthEnv>({
  defaultHook: validationDefaultHook(TRIGGER_ORDER_AMEND_FIELD_LABEL),
})
  .openapi(summaryRoute, async (c) => {
    const user = await ensureUser(c.get('privyDid'));
    const equityUsd = await latestEquityUsd(user.id);
    const result = await getPositionsSummary(user.id, {
      ...(equityUsd !== undefined ? { equityUsd } : {}),
    });
    return c.json(result, 200);
  })
  .openapi(historyRoute, async (c) => {
    const user = await ensureUser(c.get('privyDid'));
    const q = c.req.valid('query');
    const result = await listPositionHistory(user.id, {
      ...(q.limit !== undefined ? { limit: q.limit } : {}),
      ...(q.cursor !== undefined ? { cursor: q.cursor } : {}),
      ...(q.marketType !== undefined ? { marketType: q.marketType } : {}),
      ...(q.symbol !== undefined ? { symbol: q.symbol } : {}),
      ...(q.fromTs !== undefined ? { fromTs: q.fromTs } : {}),
      ...(q.toTs !== undefined ? { toTs: q.toTs } : {}),
    });
    return c.json(result, 200);
  })
  .openapi(openOrdersRoute, async (c) => {
    const user = await ensureUser(c.get('privyDid'));
    const q = c.req.valid('query');
    return c.json(await listActivityOpenOrders(user.id, q), 200);
  })
  .openapi(orderHistoryRoute, async (c) => {
    const user = await ensureUser(c.get('privyDid'));
    const q = c.req.valid('query');
    return c.json(await listActivityOrderHistory(user.id, q), 200);
  })
  .openapi(fillHistoryRoute, async (c) => {
    const user = await ensureUser(c.get('privyDid'));
    const q = c.req.valid('query');
    return c.json(await listActivityFills(user.id, q), 200);
  })
  .openapi(triggerCancelRoute, async (c) => {
    const user = await ensureUser(c.get('privyDid'));
    const { id } = c.req.valid('param');
    const r = await cancelConditionalOrder(user.id, id, {
      refusePositionSet: true,
    });
    if (!r.ok) return c.json({ error: r.error }, r.status);
    await reconcileBackstopAfterLegCancel({ userId: user.id, legId: id });
    return c.json(
      r.canceledSiblings
        ? { ok: true as const, canceledSiblings: r.canceledSiblings }
        : { ok: true as const },
      200,
    );
  })
  .openapi(triggerAmendRoute, async (c) => {
    const { conditionalOrderId } = c.req.valid('param');
    const r = await amendTriggerOrder(
      c.get('privyDid'),
      conditionalOrderId,
      c.req.valid('json'),
    );
    return r.ok ? c.json(r.body, 200) : c.json(r.body, r.status);
  })
  .openapi(triggerOrdersRoute, async (c) => {
    const user = await ensureUser(c.get('privyDid'));
    const q = c.req.valid('query');
    return c.json(await listActivityTriggerOrders(user.id, q), 200);
  });
