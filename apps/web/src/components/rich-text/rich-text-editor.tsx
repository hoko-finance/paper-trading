import { cn, Toggle, Tooltip, TooltipContent, TooltipTrigger } from '@hoko/ui';
import type { Editor, Extensions } from '@tiptap/core';
import { EditorContent, useEditor, useEditorState } from '@tiptap/react';
import {
  Bold,
  Heading2,
  Heading3,
  Italic,
  List,
  ListOrdered,
  ListTodo,
} from 'lucide-react';
import {
  type ReactNode,
  type Ref,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import { type MessageKey, t } from '@/i18n';

export type RichTextTool =
  | 'h2'
  | 'h3'
  | 'bullet'
  | 'ordered'
  | 'task'
  | 'bold'
  | 'italic';

interface ToolSpec {
  label: MessageKey;
  icon: ReactNode;
  isActive: (e: Editor) => boolean;
  run: (e: Editor) => void;
}

const TOOLS: Record<RichTextTool, ToolSpec> = {
  h2: {
    label: 'trade-playbook-heading-2',
    icon: <Heading2 />,
    isActive: (e) => e.isActive('heading', { level: 2 }),
    run: (e) => e.chain().focus().toggleHeading({ level: 2 }).run(),
  },
  h3: {
    label: 'trade-playbook-heading-3',
    icon: <Heading3 />,
    isActive: (e) => e.isActive('heading', { level: 3 }),
    run: (e) => e.chain().focus().toggleHeading({ level: 3 }).run(),
  },
  bullet: {
    label: 'trade-note-bullet-list',
    icon: <List />,
    isActive: (e) => e.isActive('bulletList'),
    run: (e) => e.chain().focus().toggleBulletList().run(),
  },
  ordered: {
    label: 'trade-note-ordered-list',
    icon: <ListOrdered />,
    isActive: (e) => e.isActive('orderedList'),
    run: (e) => e.chain().focus().toggleOrderedList().run(),
  },
  task: {
    label: 'trade-playbook-task-list',
    icon: <ListTodo />,
    isActive: (e) => e.isActive('taskList'),
    run: (e) => e.chain().focus().toggleTaskList().run(),
  },
  bold: {
    label: 'trade-note-bold',
    icon: <Bold />,
    isActive: (e) => e.isActive('bold'),
    run: (e) => e.chain().focus().toggleBold().run(),
  },
  italic: {
    label: 'trade-note-italic',
    icon: <Italic />,
    isActive: (e) => e.isActive('italic'),
    run: (e) => e.chain().focus().toggleItalic().run(),
  },
};

const PLACEHOLDER_CLASSES =
  '[&_p.is-editor-empty:first-child]:before:pointer-events-none [&_p.is-editor-empty:first-child]:before:float-left [&_p.is-editor-empty:first-child]:before:h-0 [&_p.is-editor-empty:first-child]:before:text-faint [&_p.is-editor-empty:first-child]:before:content-[attr(data-placeholder)]';

export interface RichTextEditorConfig<D> {
  extensions: () => Extensions;
  normalize: (json: unknown) => D;
  length: (doc: D) => number;
  maxChars: number;
  tools: readonly RichTextTool[];
  label: string;
  toolbarLabel: string;
  charsLabel: (n: number, max: number) => string;
  contentClassName: string;
  scrollClassName: string;
}

export interface RichTextEditorHandle<D> {
  getDoc: () => D | null;
  focus: () => void;
  restoreFocus: () => void;
}

export interface RichTextEditorProps<D> {
  config: RichTextEditorConfig<D>;
  initial?: D | null;
  onChange: (doc: D) => void;
  disabled?: boolean;
  autoFocus?: boolean;
  className?: string;
  handleRef?: Ref<RichTextEditorHandle<D>>;
}

export function RichTextEditor<D>({
  config,
  initial,
  onChange,
  disabled = false,
  autoFocus = false,
  className,
  handleRef,
}: RichTextEditorProps<D>) {
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const [cfg] = useState(config);
  const [length, setLength] = useState(() =>
    initial ? cfg.length(cfg.normalize(initial)) : 0,
  );
  const editor = useEditor({
    extensions: cfg.extensions(),
    content: (initial as object | null | undefined) ?? undefined,
    editable: !disabled,
    autofocus: autoFocus ? 'end' : false,
    editorProps: {
      attributes: {
        'aria-label': cfg.label,
        'aria-multiline': 'true',
        role: 'textbox',
        class: cn(
          'hoko-copyable',
          cfg.contentClassName,
          'outline-none',
          PLACEHOLDER_CLASSES,
        ),
      },
    },
    onUpdate: ({ editor: e }) => {
      const doc = cfg.normalize(e.getJSON());
      setLength(cfg.length(doc));
      onChangeRef.current(doc);
    },
  });

  useEffect(() => {
    if (editor && editor.isEditable === disabled) editor.setEditable(!disabled);
  }, [editor, disabled]);

  useImperativeHandle(
    handleRef,
    () => ({
      getDoc: () => (editor ? cfg.normalize(editor.getJSON()) : null),
      focus: () => {
        editor?.commands.focus('end');
      },
      restoreFocus: () => {
        if (editor && !editor.isDestroyed) editor.view.focus();
      },
    }),
    [editor, cfg],
  );

  const active = useEditorState({
    editor,
    selector: ({ editor: e }) =>
      cfg.tools.map((tool) => (e ? TOOLS[tool].isActive(e) : false)),
    equalityFn: (a, b) =>
      a === b || (!!a && !!b && a.every((v, i) => v === b[i])),
  });

  const over = length > cfg.maxChars;

  return (
    <div
      className={cn(
        '@container flex flex-col rounded-md border border-input bg-background focus-within:border-primary',
        over && 'border-destructive focus-within:border-destructive',
        className,
      )}
    >
      <div className='flex shrink-0 flex-wrap items-center gap-0.5 border-input border-b px-1 py-1'>
        <div
          role='toolbar'
          aria-label={cfg.toolbarLabel}
          className='flex shrink-0 items-center gap-0.5'
        >
          {cfg.tools.map((tool, i) => {
            const spec = TOOLS[tool];
            const label = t(spec.label);
            return (
              <Tooltip key={tool} tapToOpen={false}>
                <TooltipTrigger asChild>
                  <span className='inline-flex'>
                    <Toggle
                      size='sm'
                      className='@max-[21rem]:h-7 @max-[21rem]:min-w-7 @max-[21rem]:px-1'
                      aria-label={label}
                      pressed={active?.[i] ?? false}
                      disabled={disabled || !editor}
                      onMouseDown={(e) => e.preventDefault()}
                      onPressedChange={() => {
                        if (editor) spec.run(editor);
                      }}
                    >
                      {spec.icon}
                    </Toggle>
                  </span>
                </TooltipTrigger>
                <TooltipContent>{label}</TooltipContent>
              </Tooltip>
            );
          })}
        </div>
        <span
          className={cn(
            'ml-auto px-1.5 font-mono text-[11px] tabular-nums',
            over ? 'text-destructive' : 'text-faint',
          )}
          aria-live='polite'
          title={cfg.charsLabel(length, cfg.maxChars)}
        >
          {length}
          <span className='@max-[21rem]:hidden'>/{cfg.maxChars}</span>
        </span>
      </div>
      <EditorContent editor={editor} className={cfg.scrollClassName} />
    </div>
  );
}
