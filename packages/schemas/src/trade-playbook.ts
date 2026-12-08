import { z } from 'zod';
import {
  richTextBlocks,
  tradeNoteBlockLines,
  tradeNoteParagraphText,
  tradeNoteText,
} from './trade-note';

export const TRADE_PLAYBOOK_MAX_CHARS = 20_000;
export const TRADE_PLAYBOOK_TITLE_MAX_CHARS = 60;
export const TRADE_PLAYBOOK_MAX_PER_USER = 50;

const MAX_BLOCKS = 4000;
const MAX_ITEMS = 4000;
const MAX_TEXT_NODES = 4000;

const blocks = richTextBlocks({ items: MAX_ITEMS, textNodes: MAX_TEXT_NODES });
export const tradePlaybookParagraph = blocks.paragraph;
export const tradePlaybookBulletList = blocks.bulletList;
export const tradePlaybookOrderedList = blocks.orderedList;

export const tradePlaybookHeading = z.strictObject({
  type: z.literal('heading'),
  attrs: z.strictObject({ level: z.union([z.literal(2), z.literal(3)]) }),
  content: z.array(tradeNoteText).max(MAX_TEXT_NODES).optional(),
});

export const tradePlaybookTaskItem = z.strictObject({
  type: z.literal('taskItem'),
  attrs: z.strictObject({ checked: z.boolean() }),
  content: z.array(tradePlaybookParagraph).min(1).max(MAX_ITEMS),
});

export const tradePlaybookTaskList = z.strictObject({
  type: z.literal('taskList'),
  content: z.array(tradePlaybookTaskItem).min(1).max(MAX_ITEMS),
});

export const tradePlaybookBlock = z.discriminatedUnion('type', [
  tradePlaybookParagraph,
  tradePlaybookHeading,
  tradePlaybookBulletList,
  tradePlaybookOrderedList,
  tradePlaybookTaskList,
]);

export const tradePlaybookDocShape = z.strictObject({
  type: z.literal('doc'),
  content: z.array(tradePlaybookBlock).min(1).max(MAX_BLOCKS),
});
export type TradePlaybookDoc = z.infer<typeof tradePlaybookDocShape>;
export type TradePlaybookBlock = z.infer<typeof tradePlaybookBlock>;

export const TRADE_PLAYBOOK_EMPTY_DOC: TradePlaybookDoc = {
  type: 'doc',
  content: [{ type: 'paragraph' }],
};

export function tradePlaybookPlainText(doc: TradePlaybookDoc): string {
  const lines: string[] = [];
  for (const block of doc.content) {
    if (block.type === 'heading') {
      lines.push(tradeNoteParagraphText(block));
    } else if (block.type === 'taskList') {
      for (const item of block.content) {
        const prefix = item.attrs.checked ? '☑ ' : '☐ ';
        item.content.forEach((p, i) => {
          const text = tradeNoteParagraphText(p);
          lines.push(i === 0 ? `${prefix}${text}` : text);
        });
      }
    } else {
      lines.push(...tradeNoteBlockLines(block));
    }
  }
  return lines.join('\n');
}

export function tradePlaybookLength(doc: TradePlaybookDoc): number {
  return Array.from(tradePlaybookPlainText(doc)).length;
}

export const tradePlaybookDoc = tradePlaybookDocShape.refine(
  (d) => tradePlaybookLength(d) <= TRADE_PLAYBOOK_MAX_CHARS,
  { message: 'playbook_too_long' },
);

export const tradePlaybookTitle = z
  .string()
  .trim()
  .min(1, { message: 'playbook_title_empty' })
  .refine((s) => Array.from(s).length <= TRADE_PLAYBOOK_TITLE_MAX_CHARS, {
    message: 'playbook_title_too_long',
  });

export const tradePlaybookSummary = z.object({
  id: z.uuid(),
  title: z.string(),
  updatedAt: z.number(),
});
export type TradePlaybookSummary = z.infer<typeof tradePlaybookSummary>;

export const tradePlaybookList = z.object({
  playbooks: z.array(tradePlaybookSummary),
});
export type TradePlaybookList = z.infer<typeof tradePlaybookList>;

export const tradePlaybookView = z.object({
  id: z.uuid(),
  title: z.string(),
  body: tradePlaybookDocShape,
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type TradePlaybookView = z.infer<typeof tradePlaybookView>;

export const tradePlaybookCreateRequest = z.strictObject({
  title: tradePlaybookTitle,
  body: tradePlaybookDoc.optional(),
});
export type TradePlaybookCreateRequest = z.infer<
  typeof tradePlaybookCreateRequest
>;

export const tradePlaybookUpdateRequest = z
  .strictObject({
    title: tradePlaybookTitle.optional(),
    body: tradePlaybookDoc.optional(),
    baseUpdatedAt: z.number().int().nonnegative(),
  })
  .refine((r) => r.title !== undefined || r.body !== undefined, {
    message: 'playbook_nothing_to_update',
  });
export type TradePlaybookUpdateRequest = z.infer<
  typeof tradePlaybookUpdateRequest
>;

export const tradePlaybookConflict = z.object({
  error: z.literal('playbook_conflict'),
  playbook: tradePlaybookView,
});
export type TradePlaybookConflict = z.infer<typeof tradePlaybookConflict>;

export const tradePlaybookLimit = z.object({
  error: z.literal('playbook_limit'),
  limit: z.number(),
});
