import { z } from 'zod';

export const TRADE_NOTE_MAX_CHARS = 1000;

const MAX_BLOCKS = 200;
const MAX_ITEMS = 200;
const MAX_TEXT_NODES = 200;

export const tradeNoteMark = z.strictObject({
  type: z.enum(['bold', 'italic']),
});

export const tradeNoteText = z.strictObject({
  type: z.literal('text'),
  text: z.string().min(1),
  marks: z.array(tradeNoteMark).max(2).optional(),
});

export const tradeNoteParagraph = z.strictObject({
  type: z.literal('paragraph'),
  content: z.array(tradeNoteText).max(MAX_TEXT_NODES).optional(),
});

export const tradeNoteListItem = z.strictObject({
  type: z.literal('listItem'),
  content: z.array(tradeNoteParagraph).min(1).max(MAX_ITEMS),
});

export const tradeNoteBulletList = z.strictObject({
  type: z.literal('bulletList'),
  content: z.array(tradeNoteListItem).min(1).max(MAX_ITEMS),
});

export const tradeNoteOrderedList = z.strictObject({
  type: z.literal('orderedList'),
  attrs: z
    .strictObject({
      start: z.number().int().positive().optional(),
      type: z.null().optional(),
    })
    .optional(),
  content: z.array(tradeNoteListItem).min(1).max(MAX_ITEMS),
});

export const tradeNoteBlock = z.discriminatedUnion('type', [
  tradeNoteParagraph,
  tradeNoteBulletList,
  tradeNoteOrderedList,
]);

const tradeNoteDocShape = z.strictObject({
  type: z.literal('doc'),
  content: z.array(tradeNoteBlock).min(1).max(MAX_BLOCKS),
});
export type TradeNoteDoc = z.infer<typeof tradeNoteDocShape>;
export type TradeNoteBlock = z.infer<typeof tradeNoteBlock>;
export type TradeNoteParagraph = z.infer<typeof tradeNoteParagraph>;

function paragraphText(p: TradeNoteParagraph): string {
  return (p.content ?? []).map((t) => t.text).join('');
}

export function tradeNotePlainText(doc: TradeNoteDoc): string {
  const lines: string[] = [];
  for (const block of doc.content) {
    if (block.type === 'paragraph') {
      lines.push(paragraphText(block));
      continue;
    }
    let n = block.type === 'orderedList' ? (block.attrs?.start ?? 1) : 0;
    for (const item of block.content) {
      const prefix = block.type === 'orderedList' ? `${n++}. ` : '• ';
      item.content.forEach((p, i) => {
        lines.push(i === 0 ? `${prefix}${paragraphText(p)}` : paragraphText(p));
      });
    }
  }
  return lines.join('\n');
}

export function tradeNoteLength(doc: TradeNoteDoc): number {
  return Array.from(tradeNotePlainText(doc)).length;
}

export function tradeNoteIsEmpty(doc: TradeNoteDoc): boolean {
  return tradeNotePlainText(doc).trim() === '';
}

export const tradeNoteDoc = tradeNoteDocShape.refine(
  (d) => tradeNoteLength(d) <= TRADE_NOTE_MAX_CHARS,
  { message: 'note_too_long' },
);

export const tradeNoteView = z.object({
  id: z.uuid(),
  kind: z.enum(['position', 'open', 'add']),
  doc: tradeNoteDocShape,
  at: z.number(),
  updatedAt: z.number(),
  orderId: z.uuid().optional(),
  planRequestId: z.uuid().optional(),
  anchorLotId: z.uuid().optional(),
});
export type TradeNoteView = z.infer<typeof tradeNoteView>;

export const tradeNotePutRequest = z.object({ doc: tradeNoteDoc });
export type TradeNotePutRequest = z.infer<typeof tradeNotePutRequest>;

export const tradeNotePutResult = z.object({ note: tradeNoteView.optional() });
export type TradeNotePutResult = z.infer<typeof tradeNotePutResult>;

export const tradeNoteOrderField = { note: tradeNoteDoc.optional() };

export const tradeNoteAckField = { noteSaved: z.boolean().optional() };

export const positionNoteFields = {
  noteAnchorLotId: z.uuid().optional(),
  notes: z.array(tradeNoteView).optional(),
};
