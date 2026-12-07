import { schema } from '@hoko/db';
import {
  deriveTemplateFlags,
  normalizeRuleOffsets,
  optionAdhocTemplateCreate,
  optionStrategyOfTemplateRow,
  perpAdhocTemplateCreate,
  perpTriggerPriceType,
  type TpslTemplate,
  type TpslTemplateUpsert,
  tpslTemplate,
  tpslTemplateUpsert,
} from '@hoko/schemas';
import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import { and, count, eq, isNull, ne, sql } from 'drizzle-orm';
import {
  adhocQuotaExhausted,
  MAX_ADHOC_TEMPLATES_PER_24H,
} from '../lib/adhoc-template-quota';
import { db } from '../lib/db';
import {
  abandonPropagationRun,
  createPropagationRun,
  getPropagationRun,
  listInflightOrders,
  type PropagateFail,
  retryPropagationRun,
} from '../lib/tpsl-propagate';
import {
  customStrategyOf,
  templateStrategyColumns,
} from '../lib/tpsl-strategy-write';
import { ensureUser } from '../lib/users';
import {
  validationDefaultHook,
  validationErrorResponse,
} from '../lib/validation-error';
import { type AuthEnv, requireAuth } from '../middleware/auth';
import { rateLimit } from '../middleware/rate-limit';

const { tpslTemplates } = schema;

function propagateErrorOf(r: PropagateFail) {
  return {
    error: r.error,
    ...(r.currentVersion !== undefined
      ? { currentVersion: r.currentVersion }
      : {}),
    ...(r.runId ? { runId: r.runId } : {}),
  };
}

const MAX_TEMPLATES = 50;

class TooManyTemplatesError extends Error {}
class TemplateCasMiss extends Error {}

const idParam = z.object({ id: z.uuid() });
const notFoundBody = z.object({ error: z.literal('not_found') });
const okBody = z.object({ ok: z.literal(true) });

const FIELD_LABEL: Record<string, string> = {
  name: '模板名称',
  scope: '适用品类',
  mode: '适用模式',
  takeProfit: '止盈',
  stopLoss: '止损',
  breakevenAfterTp: '保本止损',
  triggerType: '触发方式',
  triggerPriceSource: '触发价格源',
  execution: '执行方式',
  value: '触发值',
  stages: '阶梯档位',
  trailingOffset: '回调幅度',
  limitOffset: '限价偏移',
  id: '模板 ID',
  rules: '规则',
  optionRules: '规则',
  triggerPriceType: '触发价类型',
  tpTriggerPriceType: '止盈触发价类型',
  slTriggerPriceType: '止损触发价类型',
  kind: '规则类型',
  side: '规则方向',
  basis: '触发条件口径',
  ratio: '平仓比例',
  exec: '执行方式',
  offsetPct: '限价偏移',
  actBasis: '激活条件口径',
  act: '激活幅度',
  cbMode: '回调口径',
  cb: '回调幅度',
};

const templateJson = {
  content: { 'application/json': { schema: tpslTemplate } },
};
const notFoundResponse = {
  description: '模板不存在或不属于当前用户',
  content: { 'application/json': { schema: notFoundBody } },
};

const listRoute = createRoute({
  method: 'get',
  path: '/',
  responses: {
    200: {
      description: '止盈止损模板列表（设置/风控页管理），默认模板置顶',
      content: { 'application/json': { schema: z.array(tpslTemplate) } },
    },
  },
});

const createTemplateRoute = createRoute({
  method: 'post',
  path: '/',
  request: {
    body: { content: { 'application/json': { schema: tpslTemplateUpsert } } },
  },
  responses: {
    200: { description: '创建成功（version = 1）', ...templateJson },
    400: validationErrorResponse,
    409: {
      description: '模板数量达到上限',
      content: {
        'application/json': {
          schema: z.object({ error: z.literal('too_many_templates') }),
        },
      },
    },
  },
});

const tooManyAdhocResponse = {
  description: `24h 内新建的一次性策略达到上限（${MAX_ADHOC_TEMPLATES_PER_24H}）；同规则复用不计`,
  content: {
    'application/json': {
      schema: z.object({ error: z.literal('too_many_adhoc_templates') }),
    },
  },
};

const createAdhocRoute = createRoute({
  method: 'post',
  path: '/adhoc',
  request: {
    body: {
      content: { 'application/json': { schema: perpAdhocTemplateCreate } },
    },
  },
  responses: {
    200: {
      description: '一次性策略（已存在同规则的行则原样返回）',
      ...templateJson,
    },
    400: validationErrorResponse,
    409: tooManyAdhocResponse,
  },
});

const createOptionAdhocRoute = createRoute({
  method: 'post',
  path: '/adhoc/option',
  request: {
    body: {
      content: { 'application/json': { schema: optionAdhocTemplateCreate } },
    },
  },
  responses: {
    200: {
      description: '期权一次性策略（已存在同规则的行则原样返回）',
      ...templateJson,
    },
    400: validationErrorResponse,
    409: tooManyAdhocResponse,
  },
});

const ADHOC_NAME = '自定义';

async function touchAdhoc(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  id: string,
): Promise<typeof tpslTemplates.$inferSelect | undefined> {
  const [row] = await tx
    .update(tpslTemplates)
    .set({ lastUsedAt: sql`now()` })
    .where(and(eq(tpslTemplates.id, id), isNull(tpslTemplates.deletedAt)))
    .returning();
  return row;
}

const versionConflictBody = z.object({
  error: z.literal('template_version_conflict'),
  currentVersion: z.number().int().optional(),
});
const preconditionBody = z.object({
  error: z.literal('precondition_required'),
  currentVersion: z.number().int().optional(),
});
const propagateErrorBody = z.object({
  error: z.string(),
  currentVersion: z.number().int().optional(),
  runId: z.uuid().optional(),
});
const propagateErrorResponse = {
  description:
    '冲突：template_version_conflict（附当前版本）、propagation_in_progress（附在跑的 runId）、run_not_retryable / run_not_abandonable',
  content: { 'application/json': { schema: propagateErrorBody } },
};

const lockUnavailableResponse = {
  description: '锁服务暂不可用，请稍后重试（建 run 绝不无锁执行）',
  content: { 'application/json': { schema: propagateErrorBody } },
};

const updateTemplateRoute = createRoute({
  method: 'put',
  path: '/{id}',
  request: {
    params: idParam,
    body: {
      content: {
        'application/json': {
          schema: z.intersection(
            tpslTemplateUpsert,
            z.object({ expectedVersion: z.number().int().optional() }),
          ),
        },
      },
    },
  },
  responses: {
    200: {
      description: '编辑成功（version + 1，订单侧按 version 归因历史参数）',
      ...templateJson,
    },
    400: validationErrorResponse,
    404: notFoundResponse,
    409: {
      description: '模板已被其它地方修改（附当前版本，刷新后重试）',
      content: { 'application/json': { schema: versionConflictBody } },
    },
    428: {
      description: '缺少 expectedVersion（不接受盲写：并发编辑会丢更新）',
      content: { 'application/json': { schema: preconditionBody } },
    },
  },
});

const inflightRoute = createRoute({
  method: 'get',
  path: '/{id}/inflight',
  request: {
    params: idParam,
    query: z.object({
      limit: z.coerce.number().int().min(1).max(200).optional(),
      cursor: z.uuid().optional(),
    }),
  },
  responses: {
    200: {
      description:
        '按当前模板在途的订单（templateId 匹配**且**有 pending/active 的腿）；excluded 逐类给出被排除的笔数；cursor 为下一页起点（含），原样回传到 query.cursor 续页',
      content: {
        'application/json': {
          schema: z.object({
            count: z.number().int(),
            cursor: z.string().optional(),
            orders: z.array(
              z.object({
                localOrderId: z.uuid(),
                symbol: z.string(),
                exchange: z.string(),
                legs: z.number().int(),
              }),
            ),
            excluded: z.object({
              triggered: z.number().int(),
              tpslCanceled: z.number().int(),
              noLegs: z.number().int(),
              exchangeAttached: z.number().int(),
              perpUnsupported: z.number().int(),
            }),
          }),
        },
      },
    },
    404: notFoundResponse,
  },
});

const acceptedBody = z.object({
  runId: z.uuid(),
  templateVersion: z.number().int(),
  items: z.number().int(),
});

const propagateWithEditRoute = createRoute({
  method: 'post',
  path: '/{id}/propagate-with-edit',
  request: {
    params: idParam,
    body: {
      content: {
        'application/json': {
          schema: z.intersection(
            tpslTemplateUpsert,
            z.object({ expectedVersion: z.number().int() }),
          ),
        },
      },
    },
  },
  responses: {
    202: {
      description: '已受理：模板已更新且传播 run 已建立，轮询 run 查进度',
      content: { 'application/json': { schema: acceptedBody } },
    },
    400: validationErrorResponse,
    404: notFoundResponse,
    409: propagateErrorResponse,
    503: lockUnavailableResponse,
  },
});

const propagateRoute = createRoute({
  method: 'post',
  path: '/{id}/propagate',
  request: {
    params: idParam,
    body: {
      content: {
        'application/json': {
          schema: z.object({ expectedVersion: z.number().int() }),
        },
      },
    },
  },
  responses: {
    202: {
      description: '已受理：传播 run 已建立',
      content: { 'application/json': { schema: acceptedBody } },
    },
    404: notFoundResponse,
    409: propagateErrorResponse,
    503: lockUnavailableResponse,
  },
});

const runProgressRoute = createRoute({
  method: 'get',
  path: '/propagations/{runId}',
  request: {
    params: z.object({ runId: z.uuid() }),
    query: z.object({
      limit: z.coerce.number().int().min(1).max(200).optional(),
      offset: z.coerce.number().int().min(0).optional(),
    }),
  },
  responses: {
    200: {
      description: '传播进度（items 分页；status 见 run 状态机）',
      content: { 'application/json': { schema: z.any() } },
    },
    404: notFoundResponse,
  },
});

const runRetryRoute = createRoute({
  method: 'post',
  path: '/propagations/{runId}/retry',
  request: { params: z.object({ runId: z.uuid() }) },
  responses: {
    200: {
      description:
        '已重新排队（run 与其 failed items 一起置回 pending，worker 消费全部 pending item）',
      content: { 'application/json': { schema: okBody } },
    },
    409: propagateErrorResponse,
  },
});

const runAbandonRoute = createRoute({
  method: 'post',
  path: '/propagations/{runId}/abandon',
  request: { params: z.object({ runId: z.uuid() }) },
  responses: {
    200: {
      description: '已放弃（槽随即释放；之后永久禁止 retry）',
      content: { 'application/json': { schema: okBody } },
    },
    409: propagateErrorResponse,
  },
});

const deleteTemplateRoute = createRoute({
  method: 'delete',
  path: '/{id}',
  request: { params: idParam },
  responses: {
    200: {
      description: '软删除成功（保留行用于订单归因）',
      content: { 'application/json': { schema: okBody } },
    },
    400: validationErrorResponse,
    404: notFoundResponse,
  },
});

const setDefaultRoute = createRoute({
  method: 'post',
  path: '/{id}/default',
  request: { params: idParam },
  responses: {
    200: {
      description: '设为默认（同一用户仅一个默认，DB 部分唯一索引兜底并发）',
      content: { 'application/json': { schema: okBody } },
    },
    400: validationErrorResponse,
    404: notFoundResponse,
  },
});

const deriveFlags = (input: TpslTemplateUpsert) => deriveTemplateFlags(input);

function perSideTriggerTypes(row: {
  tpTriggerPriceType: string | null;
  slTriggerPriceType: string | null;
}): Pick<TpslTemplate, 'tpTriggerPriceType' | 'slTriggerPriceType'> {
  const tp = perpTriggerPriceType.safeParse(row.tpTriggerPriceType);
  const sl = perpTriggerPriceType.safeParse(row.slTriggerPriceType);
  return {
    ...(tp.success ? { tpTriggerPriceType: tp.data } : {}),
    ...(sl.success ? { slTriggerPriceType: sl.data } : {}),
  };
}

export function toDto(row: typeof tpslTemplates.$inferSelect): TpslTemplate {
  if (row.scope === 'option' && row.rules) {
    const strategy = optionStrategyOfTemplateRow(row);
    return {
      id: row.id,
      name: row.name,
      scope: row.scope,
      mode: row.mode,
      trailingStop: row.trailingStop,
      laddered: row.laddered,
      isDefault: row.isDefault,
      ...(row.adhoc ? { adhoc: true } : {}),
      version: row.version,
      ...(strategy.optionRules ? { optionRules: strategy.optionRules } : {}),
    };
  }
  return {
    id: row.id,
    name: row.name,
    scope: row.scope,
    mode: row.mode,
    trailingStop: row.trailingStop,
    laddered: row.laddered,
    isDefault: row.isDefault,
    ...(row.adhoc ? { adhoc: true } : {}),
    version: row.version,
    ...(row.rules
      ? {
          rules: row.rules,
          triggerPriceType: perpTriggerPriceType
            .catch('last')
            .parse(row.triggerPriceType),
          ...perSideTriggerTypes(row),
        }
      : {}),
  };
}

function mine(userId: string, id?: string) {
  return and(
    eq(tpslTemplates.userId, userId),
    isNull(tpslTemplates.deletedAt),
    eq(tpslTemplates.adhoc, false),
    ...(id ? [eq(tpslTemplates.id, id)] : []),
  );
}

const router = new OpenAPIHono<AuthEnv>({
  defaultHook: validationDefaultHook(FIELD_LABEL),
});
router.use('*', requireAuth);
router.use(
  '*',
  rateLimit({ windowMs: 60_000, max: 30, methods: ['POST', 'PUT', 'DELETE'] }),
);

export const templatesRoutes = router
  .openapi(listRoute, async (c) => {
    const user = await ensureUser(c.get('privyDid'));
    const rows = await db.query.tpslTemplates.findMany({
      where: mine(user.id),
      orderBy: (t, { desc }) => [desc(t.isDefault), desc(t.updatedAt)],
    });
    return c.json(rows.map(toDto), 200);
  })
  .openapi(createTemplateRoute, async (c) => {
    const user = await ensureUser(c.get('privyDid'));
    const input = c.req.valid('json');

    let row: typeof tpslTemplates.$inferSelect;
    try {
      row = await db.transaction(async (tx) => {
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${user.id}::text, 0))`,
        );
        const counted = await tx
          .select({ n: count() })
          .from(tpslTemplates)
          .where(mine(user.id));
        if ((counted[0]?.n ?? 0) >= MAX_TEMPLATES) {
          throw new TooManyTemplatesError();
        }
        if (input.isDefault) {
          await tx
            .update(tpslTemplates)
            .set({ isDefault: false })
            .where(
              and(
                mine(user.id),
                eq(tpslTemplates.isDefault, true),
                eq(tpslTemplates.scope, input.scope),
              ),
            );
        }
        const [created] = await tx
          .insert(tpslTemplates)
          .values({
            userId: user.id,
            name: input.name,
            scope: input.scope,
            mode: input.mode,
            ...templateStrategyColumns(input),
            selectedByDefault: false,
            isDefault: input.isDefault,
          })
          .returning();
        if (!created) throw new Error('failed to create template');
        return created;
      });
    } catch (e) {
      if (e instanceof TooManyTemplatesError) {
        return c.json({ error: 'too_many_templates' as const }, 409);
      }
      throw e;
    }
    console.log(`[audit] tpsl-template create user=${user.id} id=${row.id}`);
    return c.json(toDto(row), 200);
  })
  .openapi(createAdhocRoute, async (c) => {
    const user = await ensureUser(c.get('privyDid'));
    const body = c.req.valid('json');
    const input = { ...body, rules: normalizeRuleOffsets(body.rules) };
    const row = await db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${user.id}::text, 0))`,
      );
      const [same] = await tx
        .select()
        .from(tpslTemplates)
        .where(
          and(
            eq(tpslTemplates.userId, user.id),
            eq(tpslTemplates.adhoc, true),
            isNull(tpslTemplates.deletedAt),
            eq(tpslTemplates.triggerPriceType, input.triggerPriceType),
            sql`${tpslTemplates.tpTriggerPriceType} is not distinct from ${input.tpTriggerPriceType ?? null}`,
            sql`${tpslTemplates.slTriggerPriceType} is not distinct from ${input.slTriggerPriceType ?? null}`,
            sql`${tpslTemplates.rules} = ${JSON.stringify(input.rules)}::jsonb`,
          ),
        )
        .limit(1);
      const reused = same && (await touchAdhoc(tx, same.id));
      if (reused) return reused;
      if (await adhocQuotaExhausted(tx, user.id)) return null;
      const [created] = await tx
        .insert(tpslTemplates)
        .values({
          userId: user.id,
          name: ADHOC_NAME,
          scope: 'perp',
          mode: 'all',
          rules: input.rules,
          triggerPriceType: input.triggerPriceType,
          tpTriggerPriceType: input.tpTriggerPriceType ?? null,
          slTriggerPriceType: input.slTriggerPriceType ?? null,
          breakevenAfterTp: false,
          selectedByDefault: false,
          isDefault: false,
          adhoc: true,
          ...deriveFlags({
            name: ADHOC_NAME,
            scope: 'perp',
            mode: 'all',
            breakevenAfterTp: false,
            isDefault: false,
            rules: input.rules,
            triggerPriceType: input.triggerPriceType,
          }),
        })
        .returning();
      if (!created) throw new Error('failed to create adhoc template');
      console.log(
        `[audit] tpsl-template adhoc user=${user.id} id=${created.id}`,
      );
      return created;
    });
    if (!row) {
      return c.json({ error: 'too_many_adhoc_templates' as const }, 409);
    }
    return c.json(toDto(row), 200);
  })
  .openapi(createOptionAdhocRoute, async (c) => {
    const user = await ensureUser(c.get('privyDid'));
    const input = customStrategyOf(c.req.valid('json'));
    const list = JSON.stringify(input.optionRules ?? []);
    const row = await db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${user.id}::text, 0))`,
      );
      const [same] = await tx
        .select()
        .from(tpslTemplates)
        .where(
          and(
            eq(tpslTemplates.userId, user.id),
            eq(tpslTemplates.adhoc, true),
            eq(tpslTemplates.scope, 'option'),
            isNull(tpslTemplates.deletedAt),
            eq(tpslTemplates.breakevenAfterTp, false),
            isNull(tpslTemplates.takeProfit),
            isNull(tpslTemplates.stopLoss),
            sql`${tpslTemplates.rules} = ${list}::jsonb`,
          ),
        )
        .limit(1);
      const reused = same && (await touchAdhoc(tx, same.id));
      if (reused) return reused;
      if (await adhocQuotaExhausted(tx, user.id)) return null;
      const base = {
        name: ADHOC_NAME,
        scope: 'option' as const,
        mode: 'all' as const,
        breakevenAfterTp: false,
        rules: input.optionRules ?? [],
        isDefault: false,
      };
      const [created] = await tx
        .insert(tpslTemplates)
        .values({
          userId: user.id,
          ...base,
          selectedByDefault: false,
          adhoc: true,
          ...deriveTemplateFlags(base),
        })
        .returning();
      if (!created) throw new Error('failed to create option adhoc template');
      console.log(
        `[audit] tpsl-template adhoc-option user=${user.id} id=${created.id}`,
      );
      return created;
    });
    if (!row) {
      return c.json({ error: 'too_many_adhoc_templates' as const }, 409);
    }
    return c.json(toDto(row), 200);
  })
  .openapi(updateTemplateRoute, async (c) => {
    const user = await ensureUser(c.get('privyDid'));
    const { id } = c.req.valid('param');
    const input = c.req.valid('json');

    const existing = await db.query.tpslTemplates.findFirst({
      where: mine(user.id, id),
    });
    if (!existing) return c.json({ error: 'not_found' as const }, 404);

    if (input.expectedVersion === undefined) {
      return c.json(
        {
          error: 'precondition_required' as const,
          currentVersion: existing.version,
        },
        428,
      );
    }
    if (input.expectedVersion !== existing.version) {
      return c.json(
        {
          error: 'template_version_conflict' as const,
          currentVersion: existing.version,
        },
        409,
      );
    }
    const expectedVersion = input.expectedVersion;

    const row = await db
      .transaction(async (tx) => {
        if (
          input.isDefault &&
          (!existing.isDefault || existing.scope !== input.scope)
        ) {
          await tx
            .update(tpslTemplates)
            .set({ isDefault: false })
            .where(
              and(
                mine(user.id),
                eq(tpslTemplates.isDefault, true),
                eq(tpslTemplates.scope, input.scope),
                ne(tpslTemplates.id, id),
              ),
            );
        }
        const [updated] = await tx
          .update(tpslTemplates)
          .set({
            name: input.name,
            scope: input.scope,
            mode: input.mode,
            ...templateStrategyColumns(input),
            selectedByDefault: false,
            isDefault: input.isDefault,
            version: sql`${tpslTemplates.version} + 1`,
            updatedAt: new Date(),
          })
          .where(
            and(mine(user.id, id), eq(tpslTemplates.version, expectedVersion)),
          )
          .returning();
        if (!updated) throw new TemplateCasMiss();
        return updated;
      })
      .catch((e) => {
        if (e instanceof TemplateCasMiss) return null;
        throw e;
      });
    if (!row) {
      const fresh = await db.query.tpslTemplates.findFirst({
        where: mine(user.id, id),
        columns: { version: true },
      });
      return fresh
        ? c.json(
            {
              error: 'template_version_conflict' as const,
              currentVersion: fresh.version,
            },
            409,
          )
        : c.json({ error: 'not_found' as const }, 404);
    }
    console.log(
      `[audit] tpsl-template update user=${user.id} id=${id} version=${row.version}`,
    );
    return c.json(toDto(row), 200);
  })
  .openapi(inflightRoute, async (c) => {
    const user = await ensureUser(c.get('privyDid'));
    const { id } = c.req.valid('param');
    const { limit, cursor } = c.req.valid('query');
    const exists = await db.query.tpslTemplates.findFirst({
      where: mine(user.id, id),
      columns: { id: true },
    });
    if (!exists) return c.json({ error: 'not_found' as const }, 404);
    const r = await listInflightOrders(user.id, id, {
      ...(limit !== undefined ? { limit } : {}),
      ...(cursor !== undefined ? { cursor } : {}),
    });
    return c.json(r, 200);
  })
  .openapi(propagateWithEditRoute, async (c) => {
    const user = await ensureUser(c.get('privyDid'));
    const { id } = c.req.valid('param');
    const { expectedVersion, ...edit } = c.req.valid('json');
    const r = await createPropagationRun(user.id, id, {
      expectedVersion,
      edit,
    });
    if (!r.ok) {
      if (r.status === 404) return c.json({ error: 'not_found' as const }, 404);
      if (r.status === 503) return c.json(propagateErrorOf(r), 503);
      return c.json(propagateErrorOf(r), 409);
    }
    return c.json(
      { runId: r.runId, templateVersion: r.templateVersion, items: r.items },
      202,
    );
  })
  .openapi(propagateRoute, async (c) => {
    const user = await ensureUser(c.get('privyDid'));
    const { id } = c.req.valid('param');
    const { expectedVersion } = c.req.valid('json');
    const r = await createPropagationRun(user.id, id, { expectedVersion });
    if (!r.ok) {
      if (r.status === 404) return c.json({ error: 'not_found' as const }, 404);
      if (r.status === 503) return c.json(propagateErrorOf(r), 503);
      return c.json(propagateErrorOf(r), 409);
    }
    return c.json(
      { runId: r.runId, templateVersion: r.templateVersion, items: r.items },
      202,
    );
  })
  .openapi(runProgressRoute, async (c) => {
    const user = await ensureUser(c.get('privyDid'));
    const { runId } = c.req.valid('param');
    const { limit, offset } = c.req.valid('query');
    const r = await getPropagationRun(user.id, runId, {
      ...(limit !== undefined ? { limit } : {}),
      ...(offset !== undefined ? { offset } : {}),
    });
    if (!r.ok) return c.json({ error: 'not_found' as const }, 404);
    return c.json(r.run, 200);
  })
  .openapi(runRetryRoute, async (c) => {
    const user = await ensureUser(c.get('privyDid'));
    const { runId } = c.req.valid('param');
    const r = await retryPropagationRun(user.id, runId);
    if (!r.ok) return c.json(propagateErrorOf(r), 409);
    return c.json({ ok: true as const }, 200);
  })
  .openapi(runAbandonRoute, async (c) => {
    const user = await ensureUser(c.get('privyDid'));
    const { runId } = c.req.valid('param');
    const r = await abandonPropagationRun(user.id, runId);
    if (!r.ok) return c.json(propagateErrorOf(r), 409);
    return c.json({ ok: true as const }, 200);
  })
  .openapi(deleteTemplateRoute, async (c) => {
    const user = await ensureUser(c.get('privyDid'));
    const { id } = c.req.valid('param');
    const [row] = await db
      .update(tpslTemplates)
      .set({ deletedAt: new Date(), isDefault: false })
      .where(mine(user.id, id))
      .returning();
    if (!row) return c.json({ error: 'not_found' as const }, 404);
    console.log(`[audit] tpsl-template delete user=${user.id} id=${id}`);
    return c.json({ ok: true as const }, 200);
  })
  .openapi(setDefaultRoute, async (c) => {
    const user = await ensureUser(c.get('privyDid'));
    const { id } = c.req.valid('param');

    const existing = await db.query.tpslTemplates.findFirst({
      where: mine(user.id, id),
    });
    if (!existing) return c.json({ error: 'not_found' as const }, 404);

    const marked = await db
      .transaction(async (tx) => {
        const [target] = await tx
          .select({ scope: tpslTemplates.scope })
          .from(tpslTemplates)
          .where(mine(user.id, id))
          .for('update');
        if (!target) throw new TemplateCasMiss();
        await tx
          .update(tpslTemplates)
          .set({ isDefault: false })
          .where(
            and(
              mine(user.id),
              eq(tpslTemplates.isDefault, true),
              eq(tpslTemplates.scope, target.scope),
              ne(tpslTemplates.id, id),
            ),
          );
        const [row] = await tx
          .update(tpslTemplates)
          .set({ isDefault: true, updatedAt: new Date() })
          .where(mine(user.id, id))
          .returning({ id: tpslTemplates.id });
        if (!row) throw new TemplateCasMiss();
        return row;
      })
      .catch((e) => {
        if (e instanceof TemplateCasMiss) return null;
        throw e;
      });
    if (!marked) return c.json({ error: 'not_found' as const }, 404);
    return c.json({ ok: true as const }, 200);
  });
