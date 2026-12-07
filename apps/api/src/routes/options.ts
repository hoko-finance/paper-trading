import { NormalizedError } from '@hoko/exchange-adapters';
import {
  type ConflictOrderRef,
  candle,
  chartInterval,
  conflictOrderRef,
  decimal,
  exchangeId,
  instrumentMeta,
  isOptionListed,
  type MatchRejectionReason,
  type NoviceMatchRequest,
  type NoviceMatchResult,
  noviceMatchRequest,
  noviceMatchResult,
  noviceOrderRequest,
  noviceOrderResult,
  type OptionChain,
  optionCandleIntervals,
  optionCandlePriceType,
  optionChain,
  optionPanelPosition,
  optionProtectionSetConflict,
  optionProtectionSetReceipt,
  optionProtectionSetRequest,
  optionSettle,
  optionUnderlying,
  orderBook,
  positiveDecimal,
  proOrderRequest,
  proOrderScheduledResult,
  supportsOptionCandlePriceType,
  tradeAccountId,
  tradeNoteAckField,
} from '@hoko/schemas';
import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import {
  amendErrorBody,
  amendUpstreamErrorResponse,
} from '../lib/amend-route-error';
import { fetchRefPrices } from '../lib/conditional-orders';
import {
  cached,
  candlesCacheKey,
  candlesCacheTtlMs,
  fetchOptionCandles,
  getPublicClient,
  marketEnvTag,
  optionChainCacheKey,
} from '../lib/market';
import {
  listLocalOptionPositions,
  syncAllOptionActivity,
} from '../lib/option-activity';
import {
  decimalString as dec,
  persistMatchAudit,
  runNoviceMatch,
} from '../lib/option-match';
import {
  amendOptionOrder,
  cancelOptionOrder,
  closeOptionPosition,
  isOptionTradeExchange,
  OPTION_BOOK_DEPTH,
  optionMaxAvailable,
  optionTradingEligibility,
  placeNoviceOptionOrder,
  placeProOptionOrder,
  resolveMarketSimulated,
} from '../lib/option-order';
import { setOptionPositionProtection } from '../lib/option-protection-set';
import { saveNoteForPlacement } from '../lib/trade-notes';
import { ensureUser } from '../lib/users';
import {
  validationDefaultHook,
  validationErrorResponse,
} from '../lib/validation-error';
import { type AuthEnv, requireAuth } from '../middleware/auth';
import { publicRateLimit, rateLimit } from '../middleware/rate-limit';

const upstreamError = z.object({ error: z.string() });

const orderError = z.object({
  error: z.string(),
  ackUnknown: z.boolean().optional(),
  canceledConflicts: z.number().int().nonnegative().optional(),
  canceledConflictOrders: z.array(conflictOrderRef).optional(),
  skippedProtective: z.array(conflictOrderRef).optional(),
  premium: z.object({ previous: z.string(), current: z.string() }).optional(),
});

function errorBody(r: {
  error: string;
  ackUnknown?: boolean;
  canceledConflicts?: number;
  canceledConflictOrders?: ConflictOrderRef[];
  skippedProtective?: ConflictOrderRef[];
  premium?: { previous: string; current: string };
}): z.infer<typeof orderError> {
  return {
    error: r.error,
    ...(r.ackUnknown ? { ackUnknown: true } : {}),
    ...(r.canceledConflicts !== undefined
      ? { canceledConflicts: r.canceledConflicts }
      : {}),
    ...(r.canceledConflictOrders?.length
      ? { canceledConflictOrders: r.canceledConflictOrders }
      : {}),
    ...(r.skippedProtective?.length
      ? { skippedProtective: r.skippedProtective }
      : {}),
    ...(r.premium ? { premium: r.premium } : {}),
  };
}

const conflictErrorResponse = {
  description:
    '请求与既有状态冲突（本端点当前不产生，随共用的 Fail 状态联合声明）',
  content: { 'application/json': { schema: upstreamError } },
};

const conflictOrderErrorResponse = {
  description:
    '请求与既有状态冲突：idempotency_conflict（同 Idempotency-Key 换了请求内容，不是重复下单）、self_cross_unresolved（清障后仍与自家挂单交叉，本单未下单，响应体带已撤清单）',
  content: { 'application/json': { schema: orderError } },
};

const idempotencyKeySchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/);

function readIdempotencyKey(c: {
  req: { header: (name: string) => string | undefined };
}): string | undefined | 'invalid' {
  const raw = c.req.header('idempotency-key');
  if (raw === undefined) return undefined;
  return idempotencyKeySchema.safeParse(raw).success ? raw : 'invalid';
}

const internalErrorResponse = {
  description: '服务端内部错误（如账户凭证解密失败），定位信息见服务端日志',
  content: { 'application/json': { schema: upstreamError } },
};

const internalOrderErrorResponse = {
  description: '服务端内部错误（如账户凭证解密失败），定位信息见服务端日志',
  content: { 'application/json': { schema: orderError } },
};

const settleQuery = optionSettle.optional().default('coin');

const simulatedQuery = z.enum(['true', 'false']).optional();

const marketDataRateLimit = publicRateLimit({ windowMs: 60_000, max: 240 });

const refPricesRoute = createRoute({
  method: 'get',
  path: '/ref-prices',
  middleware: [marketDataRateLimit] as const,
  request: {
    query: z.object({
      exchange: exchangeId,
      underlying: optionUnderlying,
      simulated: simulatedQuery,
    }),
  },
  responses: {
    200: {
      description:
        '标的指数价（underlying/spot 同一个数）、永续最新价（perp）、永续标记价（perp_mark）；取不到的键缺省',
      content: {
        'application/json': {
          schema: z.object({
            underlying: decimal.optional(),
            spot: decimal.optional(),
            perp: decimal.optional(),
            perp_mark: decimal.optional(),
          }),
        },
      },
    },
  },
});

const expiriesRoute = createRoute({
  method: 'get',
  path: '/expiries',
  middleware: [marketDataRateLimit] as const,
  request: {
    query: z.object({
      exchange: exchangeId,
      underlying: optionUnderlying,
      settle: settleQuery,
      simulated: simulatedQuery,
    }),
  },
  responses: {
    200: {
      description: '可选到期日（ms 时间戳），到期日映射的输入',
      content: { 'application/json': { schema: z.array(z.number()) } },
    },
    502: {
      description: '上游交易所不可用',
      content: { 'application/json': { schema: upstreamError } },
    },
  },
});

const chainRoute = createRoute({
  method: 'get',
  path: '/chain',
  middleware: [marketDataRateLimit] as const,
  request: {
    query: z.object({
      exchange: exchangeId,
      underlying: optionUnderlying,
      expiryTs: z.coerce.number().int().positive(),
      settle: settleQuery,
      simulated: simulatedQuery,
    }),
  },
  responses: {
    200: {
      description: '期权链（报价、IV、Greeks、流动性）— 专业版',
      content: { 'application/json': { schema: optionChain } },
    },
    422: {
      description:
        '该所不开放这个标的/本位（option_not_listed，见 schemas 的 OPTION_SETTLES_BY_EXCHANGE）',
      content: { 'application/json': { schema: upstreamError } },
    },
    502: {
      description: '上游交易所不可用',
      content: { 'application/json': { schema: upstreamError } },
    },
  },
});

const optionSymbol = z
  .string()
  .max(40)
  .regex(/^[A-Z0-9]+(_USD[A-Z]*)?-\d{2}[A-Z]{3}\d{2}-\d+(\.\d+)?-[CP]$/);

const bookRoute = createRoute({
  method: 'get',
  path: '/book',
  middleware: [marketDataRateLimit] as const,
  request: {
    query: z.object({
      exchange: exchangeId,
      symbol: optionSymbol,
      simulated: simulatedQuery,
    }),
  },
  responses: {
    200: {
      description: '单一期权合约盘口（买/卖各 10 档，size 为 base 数量）',
      content: { 'application/json': { schema: orderBook } },
    },
    502: {
      description: '上游交易所不可用',
      content: { 'application/json': { schema: upstreamError } },
    },
  },
});

const candlesRoute = createRoute({
  method: 'get',
  path: '/candles',
  middleware: [marketDataRateLimit] as const,
  request: {
    query: z.object({
      exchange: exchangeId,
      symbol: optionSymbol,
      interval: chartInterval,
      limit: z.coerce.number().int().min(1).max(300).optional(),
      before: z.coerce.number().int().positive().optional(),
      priceType: optionCandlePriceType.optional(),
      simulated: simulatedQuery,
    }),
  },
  responses: {
    200: {
      description:
        'K 线（按时间升序；不带 before 时最后一根为未收口的当前 K 线；到头返回空数组）',
      content: { 'application/json': { schema: z.array(candle) } },
    },
    400: {
      description:
        '该所不做期权，或没有这种价格 / 周期的期权 K 线（Deribit 无标记价格 K 线；周期表见 optionCandleIntervals）',
      content: { 'application/json': { schema: upstreamError } },
    },
    502: {
      description: '上游交易所不可用',
      content: { 'application/json': { schema: upstreamError } },
    },
  },
});

const instrumentRoute = createRoute({
  method: 'get',
  path: '/instrument',
  middleware: [marketDataRateLimit] as const,
  request: {
    query: z.object({
      exchange: exchangeId,
      symbol: optionSymbol,
      simulated: simulatedQuery,
    }),
  },
  responses: {
    200: {
      description: '合约交易规则（精度、步进、最小下单量、合约乘数）',
      content: { 'application/json': { schema: instrumentMeta } },
    },
    404: {
      description: '该交易所没有这个合约（已下架或 symbol 不存在）',
      content: { 'application/json': { schema: upstreamError } },
    },
    502: {
      description: '上游交易所不可用',
      content: { 'application/json': { schema: upstreamError } },
    },
  },
});

const maxAvailResult = z.object({
  available: decimal.optional(),
});

const maxAvailRoute = createRoute({
  method: 'get',
  path: '/max-avail',
  middleware: [
    requireAuth,
    rateLimit({ windowMs: 60_000, max: 120, methods: ['GET'] }),
  ] as const,
  request: {
    query: z.object({
      exchange: exchangeId,
      accountId: tradeAccountId,
      symbol: optionSymbol,
    }),
  },
  responses: {
    200: {
      description:
        '该合约可用于下单的结算币额度（交易所口径）；available 缺省 = 问不出来，调用方回落',
      content: { 'application/json': { schema: maxAvailResult } },
    },
  },
});

const eligibilityResult = z.object({
  eligible: z.boolean(),
});

const eligibilityRoute = createRoute({
  method: 'get',
  path: '/eligibility',
  middleware: [
    requireAuth,
    rateLimit({ windowMs: 60_000, max: 120, methods: ['GET'] }),
  ] as const,
  request: {
    query: z.object({ exchange: exchangeId, accountId: tradeAccountId }),
  },
  responses: {
    200: {
      description:
        '该账户的期权交易资格（交易所口径）；读不到一律 eligible=true，不可当权限系统用',
      content: { 'application/json': { schema: eligibilityResult } },
    },
  },
});

const noviceMatchRoute = createRoute({
  method: 'post',
  path: '/novice-match',
  middleware: [
    requireAuth,
    rateLimit({ windowMs: 60_000, max: 120, methods: ['POST'] }),
  ] as const,
  request: {
    body: { content: { 'application/json': { schema: noviceMatchRequest } } },
  },
  responses: {
    400: validationErrorResponse,
    200: {
      description: '简版自动匹配结果（候选卡片或无匹配原因 + 调整建议）',
      content: { 'application/json': { schema: noviceMatchResult } },
    },
    502: {
      description: '上游交易所不可用',
      content: { 'application/json': { schema: upstreamError } },
    },
  },
});

const orderRoute = createRoute({
  method: 'post',
  path: '/orders',
  middleware: [
    requireAuth,
    rateLimit({ windowMs: 60_000, max: 20, methods: ['POST'] }),
  ] as const,
  request: {
    body: { content: { 'application/json': { schema: noviceOrderRequest } } },
  },
  responses: {
    400: validationErrorResponse,
    200: {
      description:
        '下单成功（简版：买方限价单，Broker Code 归因注入，模板止盈止损随单挂出）。' +
        '请求带非空 note 时回执带 noteSaved：false = 单已受理但交易理由没存上',
      content: {
        'application/json': {
          schema: noviceOrderResult.extend(tradeNoteAckField),
        },
      },
    },
    422: {
      description:
        '业务拒绝：审计过期/参数不一致（audit_expired/audit_mismatch）、审计卡已用于下单（audit_already_used，审计 M1）、报价已变动致总权利金超出确认金额（price_moved，随 premium 带新旧金额，审计 M3）、买价与自家同合约在途卖单交叉（stp_conflict，审计 R5：会触发交易所自成交保护把两边一起撤，未下单也未撤单，挡路挂单随 skippedProtective 逐单返回——先撤该卖单或改用专业版的清障下单）、未绑定可交易账户、模板不适用、余额不足、Idempotency-Key 不合法（invalid_idempotency_key）等',
      content: { 'application/json': { schema: orderError } },
    },
    409: conflictOrderErrorResponse,
    500: internalOrderErrorResponse,
    501: {
      description: '交易所暂未支持下单（已接入 OKX / Deribit）',
      content: { 'application/json': { schema: orderError } },
    },
    502: {
      description:
        '上游交易所不可用；ackUnknown=true 时为「已受理但结果未知」（超时/网络），单已按 pending 留待对账，不要直接重下',
      content: { 'application/json': { schema: orderError } },
    },
  },
});

const optionPositionsResult = z.object({
  positions: z.array(optionPanelPosition),
  simulated: z.boolean().optional(),
  syncedAt: z.number().optional(),
  syncError: z.string().optional(),
  syncErrorDetail: z.string().optional(),
  error: z.string().optional(),
});

const positionsRoute = createRoute({
  method: 'get',
  path: '/positions',
  middleware: [
    requireAuth,
    rateLimit({ windowMs: 60_000, max: 120, methods: ['GET'] }),
  ] as const,
  responses: {
    200: {
      description:
        '当前期权仓位（读本地快照，跨全部活跃账户，经手动/定时同步与交易所对账）',
      content: { 'application/json': { schema: optionPositionsResult } },
    },
    409: conflictErrorResponse,
    500: internalErrorResponse,
  },
});

const syncResult = z.object({
  syncedAt: z.number().optional(),
  simulated: z.boolean().optional(),
  error: z.string().optional(),
  errorDetail: z.string().optional(),
});

const syncRoute = createRoute({
  method: 'post',
  path: '/sync',
  middleware: [
    requireAuth,
    rateLimit({ windowMs: 60_000, max: 30, methods: ['POST'] }),
  ] as const,
  responses: {
    200: {
      description:
        '同步完成（全部可同步账户的本地委托/仓位已与交易所对账；error 有值时未同步成功）',
      content: { 'application/json': { schema: syncResult } },
    },
    409: conflictErrorResponse,
    500: internalErrorResponse,
  },
});

const cancelOrderRequest = z.object({
  exchange: exchangeId,
  accountId: tradeAccountId,
  symbol: optionSymbol,
  orderId: z.string().min(1).max(64),
});

const cancelOrderRoute = createRoute({
  method: 'post',
  path: '/orders/cancel',
  middleware: [
    requireAuth,
    rateLimit({ windowMs: 60_000, max: 20, methods: ['POST'] }),
  ] as const,
  request: {
    body: { content: { 'application/json': { schema: cancelOrderRequest } } },
  },
  responses: {
    400: validationErrorResponse,
    200: {
      description: '撤单成功（交易所已受理撤销，本地订单状态同步为已撤销）',
      content: {
        'application/json': { schema: z.object({ canceled: z.literal(true) }) },
      },
    },
    422: {
      description: '业务拒绝：委托已成交/已撤销/不存在、未绑定可交易账户等',
      content: { 'application/json': { schema: upstreamError } },
    },
    409: conflictErrorResponse,
    500: internalErrorResponse,
    501: {
      description: '交易所暂未支持撤单（已接入 OKX / Deribit）',
      content: { 'application/json': { schema: upstreamError } },
    },
    502: {
      description: '上游交易所不可用',
      content: { 'application/json': { schema: upstreamError } },
    },
  },
});

const amendOrderRequest = z
  .object({
    exchange: exchangeId,
    accountId: tradeAccountId,
    symbol: optionSymbol,
    orderId: z.string().min(1).max(64),
    newPrice: positiveDecimal.optional(),
    newQuantity: positiveDecimal.optional(),
  })
  .refine((v) => v.newPrice !== undefined || v.newQuantity !== undefined, {
    message: 'newPrice or newQuantity required',
  });

const amendOrderRoute = createRoute({
  method: 'post',
  path: '/orders/amend',
  middleware: [
    requireAuth,
    rateLimit({ windowMs: 60_000, max: 20, methods: ['POST'] }),
  ] as const,
  request: {
    body: { content: { 'application/json': { schema: amendOrderRequest } } },
  },
  responses: {
    400: validationErrorResponse,
    200: {
      description: '改单成功（交易所已受理，改后挂单以下一轮委托轮询为准）',
      content: {
        'application/json': { schema: z.object({ amended: z.literal(true) }) },
      },
    },
    422: {
      description:
        '业务拒绝：委托已成交/已撤销/不存在、价格超限、数量不合网格、与当前委托完全相同（no_changes，审计 T5：口径同永续改单）、未绑定可交易账户等',
      content: { 'application/json': { schema: upstreamError } },
    },
    409: conflictErrorResponse,
    500: internalErrorResponse,
    501: {
      description: '交易所暂未支持改单（已接入 OKX / Deribit）',
      content: { 'application/json': { schema: upstreamError } },
    },
    502: amendUpstreamErrorResponse(orderError),
  },
});

const closePositionRequest = z.object({
  exchange: exchangeId,
  accountId: tradeAccountId,
  symbol: optionSymbol,
  positionSide: z.enum(['long', 'short']),
  baseQty: positiveDecimal,
  contracts: positiveDecimal.optional(),
  marginMode: z.enum(['cross', 'isolated']).optional(),
  price: positiveDecimal.optional(),
  execution: z.enum(['limit', 'market']).optional(),
});

const closePositionRoute = createRoute({
  method: 'post',
  path: '/positions/close',
  middleware: [
    requireAuth,
    rateLimit({ windowMs: 60_000, max: 20, methods: ['POST'] }),
  ] as const,
  request: {
    body: { content: { 'application/json': { schema: closePositionRequest } } },
  },
  responses: {
    400: validationErrorResponse,
    200: {
      description:
        '平仓单已受理（限价：持仓反向侧限价单，出现在当前委托、可撤可改；市价：吃穿盘口的 IOC 单，未成交部分自动撤销，回执带终态回查的实际成交量 filledQuantity/avgFillPrice——受理成功不等于平仓成交）。限价与市价都会先撤同合约的本人反向在途委托以避免自成交（审计 R5），撤了几笔随回执 canceledConflicts 告知',
      content: { 'application/json': { schema: noviceOrderResult } },
    },
    422: {
      description:
        '业务拒绝：无对应持仓（no_position）、可平数量被在途平仓委托占满（no_closable_quantity）、盘口无对手价、对手价落在交易所限价带外（price_band_blocked：此刻没有既合法又能成交的价）、未绑定可交易账户、Idempotency-Key 不合法（invalid_idempotency_key）等；市价路径失败时随 canceledConflicts 告知已为避免自成交而撤销的反向挂单笔数（审计 L15）',
      content: { 'application/json': { schema: orderError } },
    },
    409: conflictOrderErrorResponse,
    500: internalOrderErrorResponse,
    501: {
      description: '交易所暂未支持平仓（已接入 OKX / Deribit）',
      content: { 'application/json': { schema: orderError } },
    },
    502: {
      description:
        '上游交易所不可用（同带 canceledConflicts）；ackUnknown=true 时为「已受理但结果未知」，单已按 pending 留待对账',
      content: { 'application/json': { schema: orderError } },
    },
  },
});

const proOrderRoute = createRoute({
  method: 'post',
  path: '/pro-orders',
  middleware: [
    requireAuth,
    rateLimit({ windowMs: 60_000, max: 20, methods: ['POST'] }),
  ] as const,
  request: {
    body: { content: { 'application/json': { schema: proOrderRequest } } },
  },
  responses: {
    400: validationErrorResponse,
    200: {
      description:
        '下单成功（专业版：买方限价单，合约经链上校验，Broker Code 归因注入，模板止盈止损随单挂出）；设置入场触发价时为「到价才发」受理回执（scheduled）',
      content: {
        'application/json': {
          schema: z.union([
            noviceOrderResult.extend(tradeNoteAckField),
            proOrderScheduledResult.extend(tradeNoteAckField),
          ]),
        },
      },
    },
    422: {
      description:
        '业务拒绝：合约不存在/已到期、未绑定可交易账户、模板不适用、余额不足、Idempotency-Key 不合法（invalid_idempotency_key）、priceOption=custom 但缺 customPrice（custom_price_required，入场触发单同样先校验，审计 E3）等',
      content: { 'application/json': { schema: orderError } },
    },
    409: conflictOrderErrorResponse,
    500: internalOrderErrorResponse,
    501: {
      description: '交易所暂未支持下单（已接入 OKX / Deribit）',
      content: { 'application/json': { schema: orderError } },
    },
    502: {
      description:
        '上游交易所不可用；ackUnknown=true 时为「已受理但结果未知」，单已按 pending 留待对账，不要直接重下',
      content: { 'application/json': { schema: orderError } },
    },
  },
});

function matchSuggestions(
  req: NoviceMatchRequest,
  reason: MatchRejectionReason,
  minBudgetUsd?: number,
) {
  const suggestions: {
    kind:
      | 'increase_budget'
      | 'change_expiry'
      | 'change_tier'
      | 'switch_exchange';
    label: string;
  }[] = [];
  if (reason === 'BUDGET_BELOW_MIN_SIZE' && minBudgetUsd !== undefined) {
    suggestions.push({
      kind: 'increase_budget',
      label: `把投入金额提高到 $${minBudgetUsd}（最小一手）`,
    });
  }
  if (req.tier !== 'steady') {
    suggestions.push({
      kind: 'change_tier',
      label: '切换「稳健档」（平值合约点差更低）',
    });
  }
  suggestions.push(
    { kind: 'change_expiry', label: '换更远的到期日再试（流动性更好）' },
    { kind: 'switch_exchange', label: '换另一家交易所试试' },
  );
  return suggestions;
}

function upstreamMessage(e: unknown): string {
  return e instanceof NormalizedError ? e.message : 'exchange upstream error';
}

class InstrumentNotFound extends Error {}

const positionProtectionRoute = createRoute({
  method: 'put',
  path: '/positions/protection',
  description:
    '只删腿（`legs` 为空）时 `breakeven` 被忽略：兜底按剩余各腿自己的保本重算（#1548），不会按这个值关掉剩余止损的保本；回执的 `targetCarrier` 此时没有意义（#1596）',
  middleware: [
    requireAuth,
    rateLimit({ windowMs: 60_000, max: 20, methods: ['PUT'] }),
  ] as const,
  request: {
    body: {
      content: { 'application/json': { schema: optionProtectionSetRequest } },
    },
  },
  responses: {
    400: validationErrorResponse,
    200: {
      description:
        '编排已执行；`ok:false` 时逐条看 items（已成功的保留，失败后撤销步不执行）',
      content: { 'application/json': { schema: optionProtectionSetReceipt } },
    },
    409: {
      description:
        'protection_stale（点名的腿别处改过 / 已不在 / 撤销的腿已触发，刷新后重做）、close_in_progress、idempotency_conflict、lock_lost',
      content: {
        'application/json': {
          schema: z.union([optionProtectionSetConflict, upstreamError]),
        },
      },
    },
    422: {
      description:
        '业务拒绝：position_gone、short_position_unsupported、leg_not_adoptable（点名的腿在途 / 未激活 / 开仓单仍在成交）、trigger_source_not_amendable、leg_kind_not_amendable、qty_exceeds_position、qty_off_grid、qty_below_min_size、duplicate_leg_price、mixed_trigger_sources、breakeven_*、trigger_price_crossed、hard_stop_crossed 等',
      content: { 'application/json': { schema: upstreamError } },
    },
    500: internalErrorResponse,
    501: {
      description: '该交易所期权交易尚未接入',
      content: { 'application/json': { schema: upstreamError } },
    },
    503: {
      description:
        '读不到仓位 / 触发价源的现价（trigger_reference_unavailable）/ 锁服务不可用（可重试）',
      content: { 'application/json': { schema: upstreamError } },
    },
  },
});

const FIELD_LABEL: Record<string, string> = {
  exchange: '交易所',
  underlying: '标的',
  settle: '本位',
  expiryTs: '到期日',
  symbol: '合约',
  quantity: '数量',
  priceOption: '委托价模式',
  customPrice: '自定义委托价',
  orderType: '委托类型',
  timeInForce: '有效期类型',
  ttlMinutes: '有效期',
  templateId: '止盈止损模板',
  entryTrigger: '入场触发',
  closeAt: '定时平仓时间',
  cancelConflicts: '先撤再下',
  source: '触发价格源',
  price: '触发价',
  execution: '触发后执行方式',
  takeProfit: '止盈',
  stopLoss: '止损',
  legs: '保护腿',
  rules: '规则',
  optionRules: '规则',
  triggerPrice: '触发价',
  orderPrice: '委托价',
  leg: '腿',
  qty: '数量',
  trigger: '触发价',
  callback: '回撤幅度',
  exec: '执行方式',
  src: '触发价格源',
  remove: '删除的腿',
};

const router = new OpenAPIHono<AuthEnv>({
  defaultHook: validationDefaultHook(FIELD_LABEL),
});

export const optionsRoutes = router
  .openapi(refPricesRoute, async (c) => {
    const { exchange, underlying, ...q } = c.req.valid('query');
    const simulated = q.simulated === 'true';
    const prices = await fetchRefPrices(
      exchange,
      simulated,
      underlying,
      new Set(['underlying', 'perp', 'perp_mark']),
    );
    return c.json(prices, 200);
  })
  .openapi(expiriesRoute, async (c) => {
    const { exchange, underlying, settle, ...q } = c.req.valid('query');
    const simulated = q.simulated === 'true';
    try {
      const expiries = await cached(
        `opt:expiries:${exchange}${marketEnvTag(exchange, simulated)}:${underlying}:${settle}`,
        60_000,
        () =>
          getPublicClient(exchange, { simulated }).getOptionExpiries(
            underlying,
            settle,
          ),
      );
      return c.json(expiries, 200);
    } catch (e) {
      return c.json({ error: upstreamMessage(e) }, 502);
    }
  })
  .openapi(chainRoute, async (c) => {
    const { exchange, underlying, expiryTs, settle, ...q } =
      c.req.valid('query');
    const simulated = q.simulated === 'true';
    if (!isOptionListed(exchange, underlying, settle)) {
      return c.json({ error: 'option_not_listed' }, 422);
    }
    try {
      const chain = await cached(
        optionChainCacheKey(exchange, simulated, underlying, settle, expiryTs),
        3_000,
        () =>
          getPublicClient(exchange, { simulated }).getOptionChain(
            underlying,
            expiryTs,
            settle,
          ),
      );
      return c.json(chain, 200);
    } catch (e) {
      return c.json({ error: upstreamMessage(e) }, 502);
    }
  })
  .openapi(bookRoute, async (c) => {
    const { exchange, symbol, ...q } = c.req.valid('query');
    const simulated = q.simulated === 'true';
    try {
      const book = await cached(
        `opt:book:${exchange}${marketEnvTag(exchange, simulated)}:${symbol}`,
        1_500,
        () =>
          getPublicClient(exchange, { simulated }).getOrderBook(
            { exchange, marketType: 'option', symbol },
            OPTION_BOOK_DEPTH,
          ),
      );
      return c.json(book, 200);
    } catch (e) {
      return c.json({ error: upstreamMessage(e) }, 502);
    }
  })
  .openapi(candlesRoute, async (c) => {
    const {
      exchange,
      symbol,
      interval,
      limit,
      before,
      priceType = 'last',
      simulated: sim,
    } = c.req.valid('query');
    if (!isOptionTradeExchange(exchange)) {
      return c.json({ error: 'option_exchange_unsupported' }, 400);
    }
    if (!supportsOptionCandlePriceType(exchange, priceType)) {
      return c.json({ error: 'candle_price_type_unsupported' }, 400);
    }
    if (!optionCandleIntervals(exchange, priceType).includes(interval)) {
      return c.json({ error: 'candle_interval_unsupported' }, 400);
    }
    const simulated = sim === 'true';
    const count = limit ?? 300;
    try {
      const rows = await cached(
        candlesCacheKey({
          marketType: 'option',
          exchange,
          simulated,
          symbol,
          interval,
          count,
          before,
          priceType,
        }),
        candlesCacheTtlMs(interval, before, Date.now()),
        () =>
          fetchOptionCandles(
            getPublicClient(exchange, { simulated }),
            { exchange, symbol },
            interval,
            count,
            before,
            priceType,
          ),
      );
      return c.json(rows, 200);
    } catch (e) {
      return c.json({ error: upstreamMessage(e) }, 502);
    }
  })
  .openapi(instrumentRoute, async (c) => {
    const { exchange, symbol, ...q } = c.req.valid('query');
    const simulated = q.simulated === 'true';
    try {
      const meta = await cached(
        `opt:inst:${exchange}${marketEnvTag(exchange, simulated)}:${symbol}`,
        60_000,
        async () => {
          const found = (
            await getPublicClient(exchange, { simulated }).getInstruments(
              'option',
            )
          ).find((i) => i.ref.symbol === symbol);
          if (!found) throw new InstrumentNotFound();
          return found;
        },
      );
      return c.json(meta, 200);
    } catch (e) {
      if (e instanceof InstrumentNotFound) {
        return c.json({ error: 'contract_not_found' }, 404);
      }
      return c.json({ error: upstreamMessage(e) }, 502);
    }
  })
  .openapi(maxAvailRoute, async (c) => {
    const { exchange, accountId, symbol } = c.req.valid('query');
    if (!isOptionTradeExchange(exchange)) return c.json({}, 200);
    const user = await ensureUser(c.get('privyDid'));
    const r = await optionMaxAvailable(user.id, exchange, accountId, symbol);
    return c.json(r ?? {}, 200);
  })
  .openapi(eligibilityRoute, async (c) => {
    const { exchange, accountId } = c.req.valid('query');
    if (!isOptionTradeExchange(exchange))
      return c.json({ eligible: true }, 200);
    const user = await ensureUser(c.get('privyDid'));
    return c.json(
      await optionTradingEligibility(user.id, exchange, accountId),
      200,
    );
  })
  .openapi(noviceMatchRoute, async (c) => {
    const req = c.req.valid('json');
    const user = await ensureUser(c.get('privyDid'));
    const simulated = await resolveMarketSimulated(
      user.id,
      req.exchange,
      req.accountId,
    );
    let chain: OptionChain;
    try {
      chain = await cached(
        optionChainCacheKey(
          req.exchange,
          simulated,
          req.underlying,
          req.settle,
          req.expiryTs,
        ),
        3_000,
        () =>
          getPublicClient(req.exchange, { simulated }).getOptionChain(
            req.underlying,
            req.expiryTs,
            req.settle,
          ),
      );
    } catch (e) {
      return c.json({ error: upstreamMessage(e) }, 502);
    }

    const comp = runNoviceMatch(chain, req);
    const { auditId, cards } = await persistMatchAudit(user.id, req, comp);
    const shared = {
      spot: comp.spot > 0 ? dec(comp.spot, 2) : undefined,
      impliedExpectedMovePct:
        comp.impliedExpectedMovePct !== undefined
          ? dec(comp.impliedExpectedMovePct, 4)
          : undefined,
      auditId,
    };
    const result: NoviceMatchResult = comp.rejection
      ? {
          matched: false,
          ...shared,
          reason: comp.rejection.reason,
          minBudget:
            comp.rejection.minBudgetUsd !== undefined
              ? dec(comp.rejection.minBudgetUsd, 0)
              : undefined,
          suggestions: matchSuggestions(
            req,
            comp.rejection.reason,
            comp.rejection.minBudgetUsd,
          ),
        }
      : {
          matched: true,
          ...shared,
          spot: dec(comp.spot, 2),
          cards,
        };
    return c.json(result, 200);
  })
  .openapi(orderRoute, async (c) => {
    const { note, ...req } = c.req.valid('json');
    const user = await ensureUser(c.get('privyDid'));
    const idempotencyKey = readIdempotencyKey(c);
    if (idempotencyKey === 'invalid') {
      return c.json({ error: 'invalid_idempotency_key' }, 422);
    }
    const r = await placeNoviceOptionOrder(user.id, req, { idempotencyKey });
    if (!r.ok) return c.json(errorBody(r), r.status);
    const noteSaved = await saveNoteForPlacement(
      user.id,
      { orderId: r.result.orderId },
      note,
    );
    return c.json(
      { ...r.result, ...(noteSaved !== undefined ? { noteSaved } : {}) },
      200,
    );
  })
  .openapi(positionsRoute, async (c) => {
    const user = await ensureUser(c.get('privyDid'));
    const result = await listLocalOptionPositions(user.id);
    return c.json(result, 200);
  })
  .openapi(syncRoute, async (c) => {
    const user = await ensureUser(c.get('privyDid'));
    const result = await syncAllOptionActivity(user.id);
    if (result.error === 'internal_error') {
      return c.json({ error: 'internal_error' }, 500);
    }
    return c.json(result, 200);
  })
  .openapi(cancelOrderRoute, async (c) => {
    const req = c.req.valid('json');
    const user = await ensureUser(c.get('privyDid'));
    const r = await cancelOptionOrder(user.id, req);
    if (!r.ok) return c.json({ error: r.error }, r.status);
    return c.json({ canceled: true as const }, 200);
  })
  .openapi(amendOrderRoute, async (c) => {
    const req = c.req.valid('json');
    const user = await ensureUser(c.get('privyDid'));
    const r = await amendOptionOrder(user.id, req);
    if (!r.ok) return c.json(amendErrorBody(r), r.status);
    return c.json({ amended: true as const }, 200);
  })
  .openapi(closePositionRoute, async (c) => {
    const req = c.req.valid('json');
    const user = await ensureUser(c.get('privyDid'));
    const idempotencyKey = readIdempotencyKey(c);
    if (idempotencyKey === 'invalid') {
      return c.json({ error: 'invalid_idempotency_key' }, 422);
    }
    const r = await closeOptionPosition(user.id, req, { idempotencyKey });
    if (!r.ok) return c.json(errorBody(r), r.status);
    return c.json(r.result, 200);
  })
  .openapi(proOrderRoute, async (c) => {
    const { note, ...req } = c.req.valid('json');
    const user = await ensureUser(c.get('privyDid'));
    const idempotencyKey = readIdempotencyKey(c);
    if (idempotencyKey === 'invalid') {
      return c.json({ error: 'invalid_idempotency_key' }, 422);
    }
    const r = await placeProOptionOrder(user.id, req, { idempotencyKey });
    if (!r.ok) return c.json(errorBody(r), r.status);
    const noteSaved = await saveNoteForPlacement(
      user.id,
      'scheduled' in r
        ? { none: 'scheduled_entry' }
        : { orderId: r.result.orderId },
      note,
    );
    const ack = noteSaved !== undefined ? { noteSaved } : {};
    return c.json(
      'scheduled' in r ? { ...r.scheduled, ...ack } : { ...r.result, ...ack },
      200,
    );
  })
  .openapi(positionProtectionRoute, async (c) => {
    const user = await ensureUser(c.get('privyDid'));
    const result = await setOptionPositionProtection(
      user.id,
      c.req.valid('json'),
    );
    if (!result.ok) {
      if (result.error === 'protection_stale') {
        return c.json(
          {
            error: 'protection_stale' as const,
            stale: result.stale ?? [],
            gone: result.gone ?? [],
          },
          409,
        );
      }
      return c.json({ error: result.error }, result.status);
    }
    return c.json(result.receipt, 200);
  });
