import type { TradeNoteDoc } from '@hoko/schemas';
import { normalizeRichTextBlocks } from '../rich-text/normalize';

export function normalizeTradeNoteJson(json: unknown): TradeNoteDoc {
  return { type: 'doc', content: normalizeRichTextBlocks(json) };
}
