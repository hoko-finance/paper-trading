import {
  type ConditionalAmendRequest,
  conditionalAmendRequest,
} from '@hoko/schemas';
import { z } from '@hono/zod-openapi';
import { amendConditionalOrder } from '../lib/tpsl-amend';
import {
  tpslConflictResponse,
  type tpslErrorBody,
  tpslErrorBodyOf,
  tpslErrorResponse,
  tpslLockUnavailableResponse,
} from '../lib/tpsl-route-error';
import { ensureUser } from '../lib/users';
import { validationErrorResponse } from '../lib/validation-error';

const upstreamError = z.object({ error: z.string() });

export const triggerOrderAmendRequestBody = {
  content: { 'application/json': { schema: conditionalAmendRequest } },
};

export const TRIGGER_ORDER_AMEND_RATE = {
  windowMs: 60_000,
  max: 60,
  methods: ['PATCH'],
  bucket: 'trigger-order-amend',
};

export const TRIGGER_ORDER_AMEND_FIELD_LABEL: Record<string, string> = {
  triggerPrice: '触发价',
  execution: '触发后执行方式',
};

export const triggerOrderAmendResponses = {
  400: validationErrorResponse,
  200: {
    description: '修改成功（幂等靠 expectedRevision CAS，不需要幂等键）',
    content: {
      'application/json': {
        schema: z.object({ ok: z.literal(true), revision: z.number().int() }),
      },
    },
  },
  404: {
    description: '条件单不存在或不属于当前用户',
    content: { 'application/json': { schema: upstreamError } },
  },
  409: tpslConflictResponse,
  422: tpslErrorResponse,
  500: {
    description: '服务端内部错误（如账户凭证解密失败），定位信息见服务端日志',
    content: { 'application/json': { schema: upstreamError } },
  },
  502: {
    description: '上游交易所不可用',
    content: { 'application/json': { schema: upstreamError } },
  },
  503: tpslLockUnavailableResponse,
} as const;

export type TriggerOrderAmendOutcome =
  | { ok: true; body: { ok: true; revision: number } }
  | {
      ok: false;
      status: 404 | 409 | 422 | 500 | 502 | 503;
      body: z.infer<typeof tpslErrorBody>;
    };

export async function amendTriggerOrder(
  privyDid: string,
  id: string,
  patch: ConditionalAmendRequest,
): Promise<TriggerOrderAmendOutcome> {
  const user = await ensureUser(privyDid);
  const r = await amendConditionalOrder(user.id, id, patch);
  if (!r.ok) return { ok: false, status: r.status, body: tpslErrorBodyOf(r) };
  return { ok: true, body: { ok: true, revision: r.revision } };
}
