import type { TradeNoteBlock } from '@hoko/schemas';

export type RichParagraph = Extract<TradeNoteBlock, { type: 'paragraph' }>;
type Mark = NonNullable<
  NonNullable<RichParagraph['content']>[number]['marks']
>[number];

export type RichTextBlockHook<B> = (
  node: Record<string, unknown>,
  recurse: (child: unknown) => (TradeNoteBlock | B)[],
) => (TradeNoteBlock | B)[] | null;

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

export function childrenOf(node: unknown): unknown[] {
  if (!isRecord(node) || !Array.isArray(node.content)) return [];
  return node.content;
}

export function normalizeRichTextBlocks<B = never>(
  json: unknown,
  hook?: RichTextBlockHook<B>,
): (TradeNoteBlock | B)[] {
  const recurse = (child: unknown): (TradeNoteBlock | B)[] =>
    normalizeBlock(child, hook, recurse);
  const blocks = childrenOf(json).flatMap(recurse);
  return blocks.length > 0 ? blocks : [{ type: 'paragraph' }];
}

function normalizeBlock<B>(
  node: unknown,
  hook: RichTextBlockHook<B> | undefined,
  recurse: (child: unknown) => (TradeNoteBlock | B)[],
): (TradeNoteBlock | B)[] {
  if (!isRecord(node)) return [];
  const claimed = hook?.(node, recurse);
  if (claimed) return claimed;
  if (node.type === 'paragraph') return [normalizeParagraph(node)];
  if (node.type !== 'bulletList' && node.type !== 'orderedList') {
    const inner = childrenOf(node);
    if (inner.some((c) => isRecord(c) && c.type === 'text'))
      return [normalizeParagraph(node)];
    return inner.flatMap(recurse);
  }
  const { items, after } = normalizeItems(node, recurse, (p) => ({
    type: 'listItem' as const,
    content: p,
  }));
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

export function normalizeItems<I, B>(
  list: Record<string, unknown>,
  recurse: (child: unknown) => (TradeNoteBlock | B)[],
  makeItem: (
    paragraphs: [RichParagraph, ...RichParagraph[]],
    item: Record<string, unknown>,
  ) => I,
): { items: I[]; after: (TradeNoteBlock | B)[] } {
  const items: I[] = [];
  const after: (TradeNoteBlock | B)[] = [];
  for (const item of childrenOf(list)) {
    if (!isRecord(item)) continue;
    const paragraphs: RichParagraph[] = [];
    for (const child of childrenOf(item)) {
      if (!isRecord(child)) continue;
      if (child.type === 'paragraph')
        paragraphs.push(normalizeParagraph(child));
      else after.push(...recurse(child));
    }
    const [first = { type: 'paragraph' }, ...rest] = paragraphs;
    items.push(makeItem([first, ...rest], item));
  }
  return { items, after };
}

export function normalizeInline(
  node: Record<string, unknown>,
): NonNullable<RichParagraph['content']> {
  const content: NonNullable<RichParagraph['content']> = [];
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
  return content;
}

export function normalizeParagraph(
  node: Record<string, unknown>,
): RichParagraph {
  const content = normalizeInline(node);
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
