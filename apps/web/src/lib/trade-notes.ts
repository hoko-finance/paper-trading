import type { TradeNoteDoc, TradeNoteView } from '@hoko/schemas';
import {
  type QueryClient,
  type QueryKey,
  useMutation,
  useQueryClient,
} from '@tanstack/react-query';
import { t } from '@/i18n';
import { api } from './api';

export type TradeNoteTarget =
  | { kind: 'order'; orderId: string }
  | { kind: 'plan'; planRequestId: string }
  | { kind: 'position'; anchorLotId: string };

export interface SaveTradeNoteVars {
  target: TradeNoteTarget;
  doc: TradeNoteDoc | null;
}

export function ownTradeNote(
  target: TradeNoteTarget,
  notes: readonly TradeNoteView[] | undefined,
): TradeNoteView | undefined {
  if (!notes) return undefined;
  switch (target.kind) {
    case 'position':
      return notes.find((n) => n.kind === 'position');
    case 'order':
      return notes.find((n) => n.orderId === target.orderId);
    case 'plan':
      return notes.find((n) => n.planRequestId === target.planRequestId);
  }
}

export function writeTargetOf(
  target: TradeNoteTarget,
  notes: readonly TradeNoteView[] | undefined,
): TradeNoteTarget {
  if (target.kind !== 'position') return target;
  const own = ownTradeNote(target, notes);
  return own?.anchorLotId
    ? { kind: 'position', anchorLotId: own.anchorLotId }
    : target;
}

export function tradeNoteQueryKeys(target: TradeNoteTarget): QueryKey[] {
  const keys: QueryKey[] = [
    ['perp-positions'],
    ['option-positions'],
    ['positions-history'],
  ];
  if (target.kind !== 'position') keys.push(['activity']);
  return keys;
}

export function invalidateTradeNoteQueries(
  queryClient: QueryClient,
  target: TradeNoteTarget,
): Promise<void> {
  return Promise.all(
    tradeNoteQueryKeys(target).map((queryKey) =>
      queryClient.invalidateQueries({ queryKey }),
    ),
  ).then(() => undefined);
}

function failure(status: number, deleting: boolean): Error {
  if (status === 404) return new Error(t('trade-note-table-not-found'));
  if (status === 400) return new Error(t('trade-note-invalid'));
  if (status === 429) return new Error(t('trade-note-table-rate-limited'));
  return new Error(
    deleting
      ? t('trade-note-table-delete-failed')
      : t('trade-note-table-save-failed'),
  );
}

export async function putTradeNote(
  target: TradeNoteTarget,
  doc: TradeNoteDoc,
): Promise<TradeNoteView | undefined> {
  const notes = api['trade-notes'];
  const json = { doc };
  const res =
    target.kind === 'order'
      ? await notes.orders[':orderId'].$put({
          param: { orderId: target.orderId },
          json,
        })
      : target.kind === 'plan'
        ? await notes['plan-orders'][':planRequestId'].$put({
            param: { planRequestId: target.planRequestId },
            json,
          })
        : await notes.positions[':anchorLotId'].$put({
            param: { anchorLotId: target.anchorLotId },
            json,
          });
  if (res.status !== 200) throw failure(res.status, false);
  const body = (await res.json()) as { note?: TradeNoteView };
  return body.note;
}

export async function deleteTradeNote(target: TradeNoteTarget): Promise<void> {
  const notes = api['trade-notes'];
  const res =
    target.kind === 'order'
      ? await notes.orders[':orderId'].$delete({
          param: { orderId: target.orderId },
        })
      : target.kind === 'plan'
        ? await notes['plan-orders'][':planRequestId'].$delete({
            param: { planRequestId: target.planRequestId },
          })
        : await notes.positions[':anchorLotId'].$delete({
            param: { anchorLotId: target.anchorLotId },
          });
  if (res.status !== 200) throw failure(res.status, true);
}

export function useSaveTradeNote() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['trade_note_save'],
    retry: 0,
    mutationFn: async ({ target, doc }: SaveTradeNoteVars) => {
      if (doc === null) {
        await deleteTradeNote(target);
        return undefined;
      }
      return putTradeNote(target, doc);
    },
    onSuccess: (_note, { target }) =>
      invalidateTradeNoteQueries(queryClient, target),
  });
}
