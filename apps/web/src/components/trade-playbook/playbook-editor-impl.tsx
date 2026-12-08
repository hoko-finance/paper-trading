import {
  TRADE_PLAYBOOK_MAX_CHARS,
  type TradePlaybookDoc,
  tradePlaybookLength,
} from '@hoko/schemas';
import { cn } from '@hoko/ui';
import { useState } from 'react';
import { t } from '@/i18n';
import {
  RichTextEditor,
  type RichTextEditorConfig,
} from '../rich-text/rich-text-editor';
import { tradePlaybookExtensions } from './extensions';
import { normalizeTradePlaybookJson } from './normalize';
import { TRADE_PLAYBOOK_PROSE } from './prose';
import type { PlaybookEditorProps } from './types';

function playbookConfig(): RichTextEditorConfig<TradePlaybookDoc> {
  return {
    extensions: () =>
      tradePlaybookExtensions({
        placeholder: t('trade-playbook-placeholder'),
        checkboxLabel: (node) =>
          t('trade-playbook-task-checkbox', {
            text: node.textContent || t('trade-playbook-task-empty'),
          }),
      }),
    normalize: normalizeTradePlaybookJson,
    length: tradePlaybookLength,
    maxChars: TRADE_PLAYBOOK_MAX_CHARS,
    tools: ['h2', 'h3', 'bullet', 'ordered', 'task', 'bold', 'italic'],
    label: t('trade-playbook-title'),
    toolbarLabel: t('trade-playbook-formatting'),
    charsLabel: (n, max) => t('trade-playbook-chars', { n, max }),
    contentClassName: cn(
      TRADE_PLAYBOOK_PROSE,
      'min-h-[max(8rem,100%)] px-3 py-2 text-sm leading-relaxed',
      '[&[contenteditable=false]_input]:pointer-events-none [&[contenteditable=false]_input]:cursor-default',
    ),
    scrollClassName: 'scrollbar-styled min-h-0 flex-1 overflow-y-auto',
  };
}

export function PlaybookEditorImpl({ ref, ...props }: PlaybookEditorProps) {
  const [config] = useState(playbookConfig);
  return <RichTextEditor config={config} handleRef={ref} {...props} />;
}
