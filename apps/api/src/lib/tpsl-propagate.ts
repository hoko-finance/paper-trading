import { schema } from '@hoko/db';
import {
  optionStrategyOfTemplateRow,
  type TpslTemplateUpsert,
} from '@hoko/schemas';
import {
  AMENDABLE_STATUSES,
  childOrdersForLegs,
  hasExchangeAttachedLegs,
  isProtectable,
  isSameShape,
  protectableOrderSql,
  specHashOf,
} from '@hoko/tpsl-domain';
import { and, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { db } from './db';
import {
  LockUnavailableError,
  tpslPropagateLockKey,
  withRequiredLock,
} from './lock';
import { templateStrategyColumns } from './tpsl-strategy-write';

const {
  conditionalOrders,
  orders,
  templatePropagationItems,
  templatePropagations,
  tpslTemplates,
} = schema;

export type PropagateFail = {
  ok: false;
  status: 404 | 409 | 422 | 428 | 500 | 503;
  error: string;
  currentVersion?: number;
  runId?: string;
};

const fail = (
  status: PropagateFail['status'],
  error: string,
  extra?: Omit<PropagateFail, 'ok' | 'status' | 'error'>,
): PropagateFail => ({ ok: false, status, error, ...extra });

export const INFLIGHT_PAGE_SIZE = 50;

export interface InflightOrder {
  localOrderId: string;
  symbol: string;
  exchange: string;
  legs: number;
}

export interface InflightResult {
  count: number;
  cursor?: string;
  orders: InflightOrder[];
  excluded: {
    triggered: number;
    tpslCanceled: number;
    noLegs: number;
    exchangeAttached: number;
    perpUnsupported: number;
  };
}

export interface InflightCandidate {
  id: string;
  symbol: string;
  exchange: string;
  marketType: string;
  tpsl?: {
    attached?: unknown[];
    amendments?: { kind: string }[];
  } | null;
}
export interface InflightLegRow {
  id: string;
  sourceOrderId: string | null;
  status: string;
}

export async function listInflightOrders(
  userId: string,
  templateId: string,
  opts?: { limit?: number; cursor?: string },
): Promise<InflightResult> {
  const rowsRaw = await db.query.orders.findMany({
    where: and(
      eq(orders.userId, userId),
      eq(orders.templateId, templateId),
      inArray(orders.marketType, ['option', 'perp']),
      protectableOrderSql(),
    ),
    orderBy: (t, { asc }) => asc(t.createdAt),
  });
  const rows = rowsRaw.filter((r) =>
    isProtectable({ status: r.status, filledBaseQty: r.filledQuantity }),
  );
  const legs = rows.length
    ? await db.query.conditionalOrders.findMany({
        where: and(
          inArray(
            conditionalOrders.sourceOrderId,
            rows.map((r) => r.id),
          ),
          inArray(conditionalOrders.kind, ['tp', 'sl']),
        ),
      })
    : [];
  const inFlightLegIds = new Set(
    (
      await childOrdersForLegs(
        db,
        legs.map((l) => l.id),
      )
    ).map((c) => c.conditionalOrderId),
  );

  const { eligible, excluded } = classifyInflight(rows, legs, inFlightLegIds);
  return { ...pageInflight(eligible, opts), excluded };
}

export function classifyInflight(
  rows: InflightCandidate[],
  legs: InflightLegRow[],
  inFlightLegIds: Set<string>,
): { eligible: InflightOrder[]; excluded: InflightResult['excluded'] } {
  const excluded: InflightResult['excluded'] = {
    triggered: 0,
    tpslCanceled: 0,
    noLegs: 0,
    exchangeAttached: 0,
    perpUnsupported: 0,
  };
  const eligible: InflightOrder[] = [];
  for (const row of rows) {
    if (hasExchangeAttachedLegs(row)) {
      excluded.exchangeAttached += 1;
      continue;
    }
    const mine = legs.filter((l) => l.sourceOrderId === row.id);
    if (
      mine.some((l) => inFlightLegIds.has(l.id) || l.status === 'triggered')
    ) {
      excluded.triggered += 1;
      continue;
    }
    const managed = mine.filter(
      (l) => l.status === 'pending' || l.status === 'active',
    );
    if (!managed.length) {
      if (row.tpsl?.amendments?.some((a) => a.kind === 'tpsl_canceled')) {
        excluded.tpslCanceled += 1;
      } else {
        excluded.noLegs += 1;
      }
      continue;
    }
    if (row.marketType === 'perp') {
      excluded.perpUnsupported += 1;
      continue;
    }
    eligible.push({
      localOrderId: row.id,
      symbol: row.symbol,
      exchange: row.exchange,
      legs: managed.length,
    });
  }
  return { eligible, excluded };
}

export function pageInflight(
  eligible: InflightOrder[],
  opts?: { limit?: number; cursor?: string },
): Omit<InflightResult, 'excluded'> {
  const limit = opts?.limit ?? INFLIGHT_PAGE_SIZE;
  const start = opts?.cursor
    ? eligible.findIndex((o) => o.localOrderId === opts.cursor)
    : 0;
  if (start < 0) return { count: eligible.length, orders: [] };
  const next = start + limit;
  return {
    count: eligible.length,
    orders: eligible.slice(start, next),
    ...(eligible.length > next
      ? { cursor: String(eligible[next]?.localOrderId) }
      : {}),
  };
}

export type CreateRunResult =
  | { ok: true; runId: string; templateVersion: number; items: number }
  | PropagateFail;

export async function createPropagationRun(
  userId: string,
  templateId: string,
  args: {
    expectedVersion: number;
    edit?: TpslTemplateUpsert;
  },
): Promise<CreateRunResult> {
  try {
    const outcome = await withRequiredLock(
      tpslPropagateLockKey(templateId),
      PROPAGATE_LOCK_TTL_MS,
      () => createPropagationRunLocked(userId, templateId, args),
    );
    if (!outcome.acquired) {
      const current = await db.query.templatePropagations.findFirst({
        where: and(
          eq(templatePropagations.templateId, templateId),
          inArray(templatePropagations.status, [
            'pending',
            'running',
            'partial',
          ]),
        ),
        columns: { id: true },
      });
      return fail(409, 'propagation_in_progress', {
        ...(current ? { runId: current.id } : {}),
      });
    }
    return outcome.value;
  } catch (e) {
    if (e instanceof LockUnavailableError) return fail(503, 'lock_unavailable');
    throw e;
  }
}

const PROPAGATE_LOCK_TTL_MS = 30_000;

async function createPropagationRunLocked(
  userId: string,
  templateId: string,
  args: {
    expectedVersion: number;
    edit?: TpslTemplateUpsert;
  },
): Promise<CreateRunResult> {
  const template = await db.query.tpslTemplates.findFirst({
    where: and(
      eq(tpslTemplates.id, templateId),
      eq(tpslTemplates.userId, userId),
    ),
  });
  if (!template || template.deletedAt || template.adhoc)
    return fail(404, 'not_found');
  if (!args.edit && template.version !== args.expectedVersion) {
    return fail(409, 'template_version_conflict', {
      currentVersion: template.version,
    });
  }

  const running = await db.query.templatePropagations.findFirst({
    where: and(
      eq(templatePropagations.templateId, templateId),
      inArray(templatePropagations.status, ['pending', 'running', 'partial']),
    ),
  });
  if (running) {
    return fail(409, 'propagation_in_progress', { runId: running.id });
  }

  const inflight = await listInflightOrders(userId, templateId, {
    limit: Number.MAX_SAFE_INTEGER,
  });
  const fromRules = optionStrategyOfTemplateRow(template);
  const editColumns = args.edit
    ? templateStrategyColumns(args.edit)
    : undefined;
  const targetRulesSource = args.edit ?? template;
  const targetRules = {
    name: targetRulesSource.name,
    mode: targetRulesSource.mode,
    scope: targetRulesSource.scope,
    ...optionStrategyOfTemplateRow(
      editColumns && args.edit
        ? { ...editColumns, scope: args.edit.scope }
        : template,
    ),
  };
  const frozenMode = isSameShape(fromRules, targetRules) ? 'amend' : 'rebind';

  const legRows = inflight.orders.length
    ? await db.query.conditionalOrders.findMany({
        where: and(
          inArray(
            conditionalOrders.sourceOrderId,
            inflight.orders.map((o) => o.localOrderId),
          ),
          inArray(conditionalOrders.kind, ['tp', 'sl']),
          inArray(conditionalOrders.status, [...AMENDABLE_STATUSES]),
        ),
      })
    : [];

  try {
    const created = await db.transaction(async (tx) => {
      let toVersion = template.version;
      if (args.edit) {
        const edit = args.edit;
        if (edit.isDefault) {
          await tx
            .update(tpslTemplates)
            .set({ isDefault: false })
            .where(
              and(
                eq(tpslTemplates.userId, userId),
                isNull(tpslTemplates.deletedAt),
                eq(tpslTemplates.isDefault, true),
                eq(tpslTemplates.scope, edit.scope),
                ne(tpslTemplates.id, templateId),
              ),
            );
        }
        const [updated] = await tx
          .update(tpslTemplates)
          .set({
            name: edit.name,
            scope: edit.scope,
            mode: edit.mode,
            ...(editColumns as NonNullable<typeof editColumns>),
            selectedByDefault: false,
            isDefault: edit.isDefault,
            version: sql`${tpslTemplates.version} + 1`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(tpslTemplates.id, templateId),
              eq(tpslTemplates.userId, userId),
              eq(tpslTemplates.version, args.expectedVersion),
            ),
          )
          .returning({ version: tpslTemplates.version });
        if (!updated) throw new VersionConflict();
        toVersion = updated.version;
      }

      const [run] = await tx
        .insert(templatePropagations)
        .values({
          userId,
          templateId,
          fromVersion: template.version,
          toVersion,
          targetRules,
          status: 'pending',
        })
        .returning({ id: templatePropagations.id });
      if (!run) throw new Error('run_persist_failed');

      const values = inflight.orders.map((o) => ({
        runId: run.id,
        localOrderId: o.localOrderId,
        status: 'pending' as const,
        frozenMode,
        fromVersion: template.version,
        fromRules,
        sourceSpecHash: specHashOf(
          legRows
            .filter((l) => l.sourceOrderId === o.localOrderId)
            .map((l) => ({
              id: l.id,
              spec: l.spec,
              specHistory: l.specHistory,
            })),
        ),
      }));
      for (let i = 0; i < values.length; i += 200) {
        await tx
          .insert(templatePropagationItems)
          .values(values.slice(i, i + 200));
      }
      return { runId: run.id, toVersion, items: values.length };
    });
    console.log(
      `[audit] propagation run created user=${userId} template=${templateId} run=${created.runId} items=${created.items} mode=${frozenMode} v${template.version}->${created.toVersion}`,
    );
    return {
      ok: true,
      runId: created.runId,
      templateVersion: created.toVersion,
      items: created.items,
    };
  } catch (e) {
    if (isUniqueViolation(e)) {
      const current = await db.query.templatePropagations.findFirst({
        where: and(
          eq(templatePropagations.templateId, templateId),
          inArray(templatePropagations.status, [
            'pending',
            'running',
            'partial',
          ]),
        ),
        columns: { id: true },
      });
      return fail(409, 'propagation_in_progress', {
        ...(current ? { runId: current.id } : {}),
      });
    }
    if (e instanceof VersionConflict) {
      const fresh = await db.query.tpslTemplates.findFirst({
        where: eq(tpslTemplates.id, templateId),
        columns: { version: true },
      });
      return fail(409, 'template_version_conflict', {
        ...(fresh ? { currentVersion: fresh.version } : {}),
      });
    }
    throw e;
  }
}

class VersionConflict extends Error {}

function isUniqueViolation(err: unknown): boolean {
  const e = err as {
    code?: string;
    message?: string;
    cause?: { code?: string };
  } | null;
  if (e?.code === '23505' || e?.cause?.code === '23505') return true;
  return (
    typeof e?.message === 'string' &&
    e.message.includes('duplicate key value violates unique constraint')
  );
}

export async function retryPropagationRun(
  userId: string,
  runId: string,
): Promise<{ ok: true } | PropagateFail> {
  const updated = await db.transaction(async (tx) => {
    const [run] = await tx
      .update(templatePropagations)
      .set({
        status: 'pending',
        leaseOwner: null,
        leaseToken: null,
        leaseExpiresAt: null,
        attempt: sql`${templatePropagations.attempt} + 1`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(templatePropagations.id, runId),
          eq(templatePropagations.userId, userId),
          eq(templatePropagations.status, 'partial'),
        ),
      )
      .returning({ id: templatePropagations.id });
    if (!run) return null;
    await tx
      .update(templatePropagationItems)
      .set({ status: 'pending', error: null, updatedAt: new Date() })
      .where(
        and(
          eq(templatePropagationItems.runId, runId),
          eq(templatePropagationItems.status, 'failed'),
        ),
      );
    return run;
  });
  if (!updated) return fail(409, 'run_not_retryable');
  return { ok: true };
}

export async function abandonPropagationRun(
  userId: string,
  runId: string,
): Promise<{ ok: true } | PropagateFail> {
  const [run] = await db
    .update(templatePropagations)
    .set({
      status: 'abandoned',
      epoch: sql`${templatePropagations.epoch} + 1`,
      leaseOwner: null,
      leaseToken: null,
      leaseExpiresAt: null,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(templatePropagations.id, runId),
        eq(templatePropagations.userId, userId),
        inArray(templatePropagations.status, ['pending', 'running', 'partial']),
      ),
    )
    .returning({ id: templatePropagations.id });
  if (!run) return fail(409, 'run_not_abandonable');
  return { ok: true };
}

export interface RunProgress {
  runId: string;
  status: string;
  templateId: string;
  fromVersion: number;
  toVersion: number;
  attempt: number;
  counts: Record<string, number>;
  items: {
    localOrderId: string;
    status: string;
    error?: string;
    partial?: boolean;
  }[];
}

export async function getPropagationRun(
  userId: string,
  runId: string,
  opts?: { limit?: number; offset?: number },
): Promise<{ ok: true; run: RunProgress } | PropagateFail> {
  const run = await db.query.templatePropagations.findFirst({
    where: and(
      eq(templatePropagations.id, runId),
      eq(templatePropagations.userId, userId),
    ),
  });
  if (!run) return fail(404, 'not_found');
  const items = await db.query.templatePropagationItems.findMany({
    where: eq(templatePropagationItems.runId, runId),
    limit: opts?.limit ?? 50,
    offset: opts?.offset ?? 0,
  });
  const counts = await db
    .select({
      status: templatePropagationItems.status,
      n: sql<number>`count(*)::int`,
    })
    .from(templatePropagationItems)
    .where(eq(templatePropagationItems.runId, runId))
    .groupBy(templatePropagationItems.status);
  return {
    ok: true,
    run: {
      runId: run.id,
      status: run.status,
      templateId: run.templateId,
      fromVersion: run.fromVersion,
      toVersion: run.toVersion,
      attempt: run.attempt,
      counts: Object.fromEntries(counts.map((c) => [c.status, c.n])),
      items: items.map((i) => ({
        localOrderId: i.localOrderId,
        status: i.status,
        ...(i.error ? { error: i.error } : {}),
        ...(i.skippedLegs?.length ? { partial: true } : {}),
      })),
    },
  };
}
