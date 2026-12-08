import type { TradePlaybookBlock, TradePlaybookDoc } from '@hoko/schemas';
import {
  isRecord,
  normalizeInline,
  normalizeItems,
  normalizeRichTextBlocks,
  type RichTextBlockHook,
} from '../rich-text/normalize';

type Heading = Extract<TradePlaybookBlock, { type: 'heading' }>;
type TaskItem = Extract<
  TradePlaybookBlock,
  { type: 'taskList' }
>['content'][number];

const playbookBlocks: RichTextBlockHook<TradePlaybookBlock> = (
  node,
  recurse,
) => {
  if (node.type === 'heading') {
    const level = isRecord(node.attrs) ? node.attrs.level : undefined;
    if (level !== 1 && level !== 2 && level !== 3 && level !== undefined)
      return [paragraphOf(node)];
    const content = normalizeInline(node);
    const heading: Heading = {
      type: 'heading',
      attrs: { level: level === 3 ? 3 : 2 },
      ...(content.length > 0 ? { content } : {}),
    };
    return [heading];
  }
  if (node.type === 'taskList') {
    const { items, after } = normalizeItems<TaskItem, TradePlaybookBlock>(
      node,
      recurse,
      (content, item) => ({
        type: 'taskItem',
        attrs: {
          checked: isRecord(item.attrs) && item.attrs.checked === true,
        },
        content,
      }),
    );
    if (items.length === 0) return after;
    return [{ type: 'taskList', content: items }, ...after];
  }
  return null;
};

function paragraphOf(node: Record<string, unknown>): TradePlaybookBlock {
  const content = normalizeInline(node);
  return content.length > 0
    ? { type: 'paragraph', content }
    : { type: 'paragraph' };
}

export function normalizeTradePlaybookJson(json: unknown): TradePlaybookDoc {
  return {
    type: 'doc',
    content: normalizeRichTextBlocks(json, playbookBlocks),
  };
}
