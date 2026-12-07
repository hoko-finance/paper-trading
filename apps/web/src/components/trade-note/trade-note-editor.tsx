import {
  TRADE_NOTE_MAX_CHARS,
  type TradeNoteDoc,
  tradeNoteLength,
} from '@hoko/schemas';
import { cn, Toggle } from '@hoko/ui';
import { EditorContent, useEditor, useEditorState } from '@tiptap/react';
import { Bold, Italic, List, ListOrdered } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { t } from '@/i18n';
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

export function TradeNoteEditor({
  initial,
  onChange,
  disabled = false,
  autoFocus = false,
  className,
}: TradeNoteEditorProps) {
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const [length, setLength] = useState(() =>
    initial ? tradeNoteLength(normalizeTradeNoteJson(initial)) : 0,
  );
  const editor = useEditor({
    extensions: tradeNoteExtensions(t('trade-note-placeholder')),
    content: initial ?? undefined,
    editable: !disabled,
    autofocus: autoFocus ? 'end' : false,
    editorProps: {
      attributes: {
        'aria-label': t('trade-note-title'),
        'aria-multiline': 'true',
        role: 'textbox',
        class: cn(
          TRADE_NOTE_PROSE,
          'min-h-32 px-3 py-2 text-sm leading-relaxed outline-none',
          '[&_p.is-editor-empty:first-child]:before:pointer-events-none [&_p.is-editor-empty:first-child]:before:float-left [&_p.is-editor-empty:first-child]:before:h-0 [&_p.is-editor-empty:first-child]:before:text-faint [&_p.is-editor-empty:first-child]:before:content-[attr(data-placeholder)]',
        ),
      },
    },
    onUpdate: ({ editor: e }) => {
      const doc = normalizeTradeNoteJson(e.getJSON());
      setLength(tradeNoteLength(doc));
      onChangeRef.current(doc);
    },
  });

  useEffect(() => {
    if (editor && editor.isEditable === disabled) editor.setEditable(!disabled);
  }, [editor, disabled]);

  const active = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bullet: e?.isActive('bulletList') ?? false,
      ordered: e?.isActive('orderedList') ?? false,
      bold: e?.isActive('bold') ?? false,
      italic: e?.isActive('italic') ?? false,
    }),
  });

  const over = length > TRADE_NOTE_MAX_CHARS;
  const tools = [
    {
      key: 'bullet',
      label: t('trade-note-bullet-list'),
      icon: <List />,
      on: active.bullet,
      run: () => editor?.chain().focus().toggleBulletList().run(),
    },
    {
      key: 'ordered',
      label: t('trade-note-ordered-list'),
      icon: <ListOrdered />,
      on: active.ordered,
      run: () => editor?.chain().focus().toggleOrderedList().run(),
    },
    {
      key: 'bold',
      label: t('trade-note-bold'),
      icon: <Bold />,
      on: active.bold,
      run: () => editor?.chain().focus().toggleBold().run(),
    },
    {
      key: 'italic',
      label: t('trade-note-italic'),
      icon: <Italic />,
      on: active.italic,
      run: () => editor?.chain().focus().toggleItalic().run(),
    },
  ] as const;

  return (
    <div
      className={cn(
        'flex flex-col rounded-md border border-input bg-background focus-within:border-primary',
        over && 'border-destructive focus-within:border-destructive',
        className,
      )}
    >
      <div className='flex items-center gap-0.5 border-input border-b px-1 py-1'>
        <div
          role='toolbar'
          aria-label={t('trade-note-formatting')}
          className='flex items-center gap-0.5'
        >
          {tools.map((tool) => (
            <Toggle
              key={tool.key}
              size='sm'
              aria-label={tool.label}
              title={tool.label}
              pressed={tool.on}
              disabled={disabled || !editor}
              onMouseDown={(e) => e.preventDefault()}
              onPressedChange={() => tool.run()}
            >
              {tool.icon}
            </Toggle>
          ))}
        </div>
        <span
          className={cn(
            'ml-auto px-1.5 font-mono text-[11px] tabular-nums',
            over ? 'text-destructive' : 'text-faint',
          )}
          aria-live='polite'
          title={t('trade-note-chars', {
            n: length,
            max: TRADE_NOTE_MAX_CHARS,
          })}
        >
          {length}/{TRADE_NOTE_MAX_CHARS}
        </span>
      </div>
      <EditorContent
        editor={editor}
        className='scrollbar-styled max-h-[45svh] overflow-y-auto'
      />
    </div>
  );
}
