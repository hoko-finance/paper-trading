import { schema } from '@hoko/db';
import {
  TRADE_PLAYBOOK_EMPTY_DOC,
  TRADE_PLAYBOOK_MAX_PER_USER,
  type TradePlaybookCreateRequest,
  type TradePlaybookSummary,
  type TradePlaybookUpdateRequest,
  type TradePlaybookView,
  tradePlaybookPlainText,
} from '@hoko/schemas';
import { and, count, desc, eq } from 'drizzle-orm';
import { db } from './db';

const { tradePlaybooks, users } = schema;

type Row = typeof tradePlaybooks.$inferSelect;

function toView(row: Row): TradePlaybookView {
  return {
    id: row.id,
    title: row.title,
    body: row.body,
    createdAt: row.createdAt.getTime(),
    updatedAt: row.updatedAt.getTime(),
  };
}

export async function listTradePlaybooks(
  userId: string,
): Promise<TradePlaybookSummary[]> {
  const rows = await db
    .select({
      id: tradePlaybooks.id,
      title: tradePlaybooks.title,
      updatedAt: tradePlaybooks.updatedAt,
    })
    .from(tradePlaybooks)
    .where(eq(tradePlaybooks.userId, userId))
    .orderBy(desc(tradePlaybooks.updatedAt), desc(tradePlaybooks.id));
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    updatedAt: r.updatedAt.getTime(),
  }));
}

export async function getTradePlaybook(
  userId: string,
  id: string,
): Promise<TradePlaybookView | undefined> {
  const [row] = await db
    .select()
    .from(tradePlaybooks)
    .where(and(eq(tradePlaybooks.id, id), eq(tradePlaybooks.userId, userId)));
  return row ? toView(row) : undefined;
}

export type CreatePlaybookResult =
  | { ok: true; playbook: TradePlaybookView }
  | { ok: false; status: 409; error: 'playbook_limit'; limit: number };

export async function createTradePlaybook(
  userId: string,
  req: TradePlaybookCreateRequest,
): Promise<CreatePlaybookResult> {
  const body = req.body ?? TRADE_PLAYBOOK_EMPTY_DOC;
  return db.transaction(async (tx): Promise<CreatePlaybookResult> => {
    await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, userId))
      .for('update');
    const [held] = await tx
      .select({ n: count() })
      .from(tradePlaybooks)
      .where(eq(tradePlaybooks.userId, userId));
    if ((held?.n ?? 0) >= TRADE_PLAYBOOK_MAX_PER_USER) {
      return {
        ok: false,
        status: 409,
        error: 'playbook_limit',
        limit: TRADE_PLAYBOOK_MAX_PER_USER,
      };
    }
    const [row] = await tx
      .insert(tradePlaybooks)
      .values({
        userId,
        title: req.title,
        body,
        plain: tradePlaybookPlainText(body),
      })
      .returning();
    if (!row) throw new Error('trade_playbooks insert returned no row');
    return { ok: true, playbook: toView(row) };
  });
}

export type UpdatePlaybookResult =
  | { ok: true; playbook: TradePlaybookView }
  | { ok: false; status: 404; error: 'not_found' }
  | {
      ok: false;
      status: 409;
      error: 'playbook_conflict';
      playbook: TradePlaybookView;
    };

export async function updateTradePlaybook(
  userId: string,
  id: string,
  req: TradePlaybookUpdateRequest,
): Promise<UpdatePlaybookResult> {
  return db.transaction(async (tx): Promise<UpdatePlaybookResult> => {
    const [cur] = await tx
      .select()
      .from(tradePlaybooks)
      .where(and(eq(tradePlaybooks.id, id), eq(tradePlaybooks.userId, userId)))
      .for('update');
    if (!cur) return { ok: false, status: 404, error: 'not_found' };
    const curAt = cur.updatedAt.getTime();
    if (curAt !== req.baseUpdatedAt) {
      return {
        ok: false,
        status: 409,
        error: 'playbook_conflict',
        playbook: toView(cur),
      };
    }
    const [row] = await tx
      .update(tradePlaybooks)
      .set({
        ...(req.title !== undefined ? { title: req.title } : {}),
        ...(req.body !== undefined
          ? { body: req.body, plain: tradePlaybookPlainText(req.body) }
          : {}),
        updatedAt: new Date(Math.max(Date.now(), curAt + 1)),
      })
      .where(eq(tradePlaybooks.id, id))
      .returning();
    if (!row) throw new Error('trade_playbooks update returned no row');
    return { ok: true, playbook: toView(row) };
  });
}

export async function deleteTradePlaybook(
  userId: string,
  id: string,
): Promise<boolean> {
  const gone = await db
    .delete(tradePlaybooks)
    .where(and(eq(tradePlaybooks.id, id), eq(tradePlaybooks.userId, userId)))
    .returning({ id: tradePlaybooks.id });
  return gone.length > 0;
}
