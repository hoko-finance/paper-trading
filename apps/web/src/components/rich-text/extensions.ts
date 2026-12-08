import type { Extensions } from '@tiptap/core';
import { Bold } from '@tiptap/extension-bold';
import { Document } from '@tiptap/extension-document';
import { Italic } from '@tiptap/extension-italic';
import {
  BulletList,
  ListItem,
  ListKeymap,
  OrderedList,
} from '@tiptap/extension-list';
import { Paragraph } from '@tiptap/extension-paragraph';
import { Text } from '@tiptap/extension-text';
import { Placeholder, UndoRedo } from '@tiptap/extensions';

const FlatListItem = ListItem.extend({
  content: 'paragraph+',
  addKeyboardShortcuts() {
    return {
      Enter: () => this.editor.commands.splitListItem(this.name),
    };
  },
});

const PlainOrderedList = OrderedList.extend({
  addAttributes() {
    return {
      start: {
        default: 1,
        parseHTML: (el: HTMLElement) => {
          const n = Number.parseInt(el.getAttribute('start') ?? '', 10);
          return Number.isInteger(n) && n > 0 ? n : 1;
        },
      },
      type: { default: null, parseHTML: () => null },
    };
  },
});

const FlatListKeymap = ListKeymap.extend({
  addKeyboardShortcuts() {
    const { Tab: _tab, ...rest } = this.parent?.() ?? {};
    return rest;
  },
});

export function richTextBaseExtensions(placeholder?: string): Extensions {
  return [
    Document,
    Paragraph,
    Text,
    Bold,
    Italic,
    BulletList,
    PlainOrderedList,
    FlatListItem,
    FlatListKeymap,
    UndoRedo,
    ...(placeholder ? [Placeholder.configure({ placeholder })] : []),
  ];
}
