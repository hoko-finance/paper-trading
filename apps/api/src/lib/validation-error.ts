import { TPSL_LEGACY_FORMAT_RETIRED } from '@hoko/schemas';
import { z } from '@hono/zod-openapi';
import type { Context } from 'hono';

export const validationErrorBody = z.object({
  error: z.enum(['validation_failed', TPSL_LEGACY_FORMAT_RETIRED]),
  message: z.string(),
});

export const validationErrorResponse = {
  description:
    '请求参数校验未通过（`error` 恒为 `validation_failed`，`message` 指出是哪个字段）',
  content: { 'application/json': { schema: validationErrorBody } },
};

export function describeZodIssue(
  issue: { path: PropertyKey[]; message: string },
  labels: Record<string, string> = {},
): string {
  const label = issue.path
    .filter((p) => typeof p === 'string')
    .map((p) => labels[p as string] ?? String(p))
    .join(' · ');
  return label ? `${label}：${issue.message}` : issue.message;
}

const STABLE_ISSUE_CODES: ReadonlySet<string> = new Set([
  TPSL_LEGACY_FORMAT_RETIRED,
]);

function stableIssueCode(issue: {
  params?: unknown;
}): typeof TPSL_LEGACY_FORMAT_RETIRED | undefined {
  const code = (issue.params as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' && STABLE_ISSUE_CODES.has(code)
    ? (code as typeof TPSL_LEGACY_FORMAT_RETIRED)
    : undefined;
}

export function validationDefaultHook(labels: Record<string, string> = {}) {
  return (
    result:
      | { success: true }
      | {
          success: false;
          error: {
            issues: readonly {
              path: PropertyKey[];
              message: string;
              params?: unknown;
            }[];
          };
        },
    c: Context,
  ): Response | undefined => {
    if (result.success) return;
    const coded = result.error.issues.find((i) => stableIssueCode(i));
    const first = coded ?? result.error.issues[0];
    return c.json(
      {
        error: (coded && stableIssueCode(coded)) ?? 'validation_failed',
        message: first ? describeZodIssue(first, labels) : '参数校验未通过',
      },
      400,
    );
  };
}
