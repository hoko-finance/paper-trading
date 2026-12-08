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

export function richTextBlocks(caps: { items: number; textNodes: number }) {
  const paragraph = z.strictObject({
    type: z.literal('paragraph'),
    content: z.array(tradeNoteText).max(caps.textNodes).optional(),
  });

  const listItem = z.strictObject({
    type: z.literal('listItem'),
    content: z.array(paragraph).min(1).max(caps.items),
  });

  const bulletList = z.strictObject({
    type: z.literal('bulletList'),
    content: z.array(listItem).min(1).max(caps.items),
  });

  const orderedList = z.strictObject({
    type: z.literal('orderedList'),
    attrs: z
      .strictObject({
        start: z.number().int().positive().optional(),
        type: z.null().optional(),
      })
      .optional(),
    content: z.array(listItem).min(1).max(caps.items),
  });

  return { paragraph, listItem, bulletList, orderedList };
}

const noteBlocks = richTextBlocks({
  items: MAX_ITEMS,
  textNodes: MAX_TEXT_NODES,
});
export const tradeNoteParagraph = noteBlocks.paragraph;
export const tradeNoteListItem = noteBlocks.listItem;
export const tradeNoteBulletList = noteBlocks.bulletList;
export const tradeNoteOrderedList = noteBlocks.orderedList;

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

export function tradeNoteParagraphText(p: {
  content?: readonly { text: string }[];
}): string {
  return (p.content ?? []).map((t) => t.text).join('');
}

export function tradeNoteBlockLines(block: TradeNoteBlock): string[] {
  if (block.type === 'paragraph') return [tradeNoteParagraphText(block)];
  const lines: string[] = [];
  let n = block.type === 'orderedList' ? (block.attrs?.start ?? 1) : 0;
  for (const item of block.content) {
    const prefix = block.type === 'orderedList' ? `${n++}. ` : '• ';
    item.content.forEach((p, i) => {
      const text = tradeNoteParagraphText(p);
      lines.push(i === 0 ? `${prefix}${text}` : text);
    });
  }
  return lines;
}

export function tradeNotePlainText(doc: TradeNoteDoc): string {
  return doc.content.flatMap(tradeNoteBlockLines).join('\n');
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
