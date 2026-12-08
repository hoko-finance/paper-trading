import type { Extensions } from '@tiptap/core';
import { Heading } from '@tiptap/extension-heading';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import type { Node as PmNode } from '@tiptap/pm/model';
import { richTextBaseExtensions } from '../rich-text/extensions';

const PlaybookHeading = Heading.extend({
  parseHTML() {
    return [
      { tag: 'h1', attrs: { level: 2 } },
      { tag: 'h2', attrs: { level: 2 } },
      { tag: 'h3', attrs: { level: 3 } },
    ];
  },
}).configure({ levels: [2, 3] });

const FlatTaskItem = TaskItem.extend({
  addKeyboardShortcuts() {
    return {
      Enter: () => this.editor.commands.splitListItem(this.name),
    };
  },
});

export interface PlaybookExtensionOptions {
  placeholder?: string;
  checkboxLabel?: (node: PmNode, checked: boolean) => string;
}

export function tradePlaybookExtensions(
  options: PlaybookExtensionOptions = {},
): Extensions {
  return [
    ...richTextBaseExtensions(options.placeholder),
    PlaybookHeading,
    TaskList,
    FlatTaskItem.configure({
      nested: false,
      ...(options.checkboxLabel
        ? { a11y: { checkboxLabel: options.checkboxLabel } }
        : {}),
    }),
  ];
}
