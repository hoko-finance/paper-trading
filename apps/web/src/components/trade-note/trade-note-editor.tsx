import {
  TRADE_NOTE_MAX_CHARS,
  type TradeNoteDoc,
  tradeNoteLength,
} from '@hoko/schemas';
import { cn } from '@hoko/ui';
import { useState } from 'react';
import { t } from '@/i18n';
import {
  RichTextEditor,
  type RichTextEditorConfig,
} from '../rich-text/rich-text-editor';
import { tradeNoteExtensions } from './extensions';
import { normalizeTradeNoteJson } from './normalize';
import { TRADE_NOTE_PROSE } from './prose';

export interface TradeNoteEditorProps {
  initial?: TradeNoteDoc | null;
  onChange: (doc: TradeNoteDoc) => void;
  disabled?: boolean;
  autoFocus?: boolean;
  className?: string;
}

function noteConfig(): RichTextEditorConfig<TradeNoteDoc> {
  return {
    extensions: () => tradeNoteExtensions(t('trade-note-placeholder')),
    normalize: normalizeTradeNoteJson,
    length: tradeNoteLength,
    maxChars: TRADE_NOTE_MAX_CHARS,
    tools: ['bullet', 'ordered', 'bold', 'italic'],
    label: t('trade-note-title'),
    toolbarLabel: t('trade-note-formatting'),
    charsLabel: (n, max) => t('trade-note-chars', { n, max }),
    contentClassName: cn(
      TRADE_NOTE_PROSE,
      'min-h-32 px-3 py-2 text-sm leading-relaxed',
    ),
    scrollClassName: 'scrollbar-styled max-h-[45svh] overflow-y-auto',
  };
}

export function TradeNoteEditor(props: TradeNoteEditorProps) {
  const [config] = useState(noteConfig);
  return <RichTextEditor config={config} {...props} />;
}
