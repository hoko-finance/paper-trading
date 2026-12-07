import type { TradeNoteBlock, TradeNoteDoc } from '@hoko/schemas';

export function normalizeTradeNoteJson(json: unknown): TradeNoteDoc {
  const blocks: TradeNoteBlock[] = [];
  for (const node of childrenOf(json)) {
    const block = normalizeBlock(node);
    if (block) blocks.push(...block);
  }
  return {
    type: 'doc',
    content: blocks.length > 0 ? blocks : [{ type: 'paragraph' }],
  };
}

type Paragraph = Extract<TradeNoteBlock, { type: 'paragraph' }>;
type ListItem = Extract<
  TradeNoteBlock,
  { type: 'bulletList' }
>['content'][number];
type Mark = NonNullable<
  NonNullable<Paragraph['content']>[number]['marks']
>[number];

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

function childrenOf(node: unknown): unknown[] {
  if (!isRecord(node) || !Array.isArray(node.content)) return [];
  return node.content;
}

function normalizeBlock(node: unknown): TradeNoteBlock[] | null {
  if (!isRecord(node)) return null;
  if (node.type === 'paragraph') return [normalizeParagraph(node)];
  if (node.type !== 'bulletList' && node.type !== 'orderedList') {
    const inner = childrenOf(node);
    if (inner.some((c) => isRecord(c) && c.type === 'text'))
      return [normalizeParagraph(node)];
    return inner.flatMap((c) => normalizeBlock(c) ?? []);
  }
  const items: ListItem[] = [];
  const after: TradeNoteBlock[] = [];
  for (const item of childrenOf(node)) {
    if (!isRecord(item)) continue;
    const paragraphs: Paragraph[] = [];
    for (const child of childrenOf(item)) {
      if (!isRecord(child)) continue;
      if (child.type === 'paragraph')
        paragraphs.push(normalizeParagraph(child));
      else after.push(...(normalizeBlock(child) ?? []));
    }
    items.push({
      type: 'listItem',
      content: paragraphs.length > 0 ? paragraphs : [{ type: 'paragraph' }],
    });
  }
  if (items.length === 0) return after;
  if (node.type === 'bulletList')
    return [{ type: 'bulletList', content: items }, ...after];
  const start = isRecord(node.attrs) ? node.attrs.start : undefined;
  const list: TradeNoteBlock = {
    type: 'orderedList',
    attrs: {
      start:
        typeof start === 'number' && Number.isInteger(start) && start > 0
          ? start
          : 1,
      type: null,
    },
    content: items,
  };
  return [list, ...after];
}

function normalizeParagraph(node: Record<string, unknown>): Paragraph {
  const content: NonNullable<Paragraph['content']> = [];
  for (const child of childrenOf(node)) {
    if (!isRecord(child)) continue;
    if (child.type !== 'text') continue;
    if (typeof child.text !== 'string' || child.text === '') continue;
    const marks = normalizeMarks(child.marks);
    content.push(
      marks.length > 0
        ? { type: 'text', text: child.text, marks }
        : { type: 'text', text: child.text },
    );
  }
  return content.length > 0
    ? { type: 'paragraph', content }
    : { type: 'paragraph' };
}

function normalizeMarks(marks: unknown): Mark[] {
  if (!Array.isArray(marks)) return [];
  const out: Mark[] = [];
  for (const m of marks) {
    if (!isRecord(m)) continue;
    if (m.type !== 'bold' && m.type !== 'italic') continue;
    if (out.some((x) => x.type === m.type)) continue;
    out.push({ type: m.type });
  }
  return out;
}
