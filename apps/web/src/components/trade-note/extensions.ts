import type { Extensions } from '@tiptap/core';
import { richTextBaseExtensions } from '../rich-text/extensions';

export function tradeNoteExtensions(placeholder?: string): Extensions {
  return richTextBaseExtensions(placeholder);
}
