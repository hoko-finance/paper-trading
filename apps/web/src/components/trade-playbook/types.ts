import type { TradePlaybookDoc } from '@hoko/schemas';
import type { Ref } from 'react';

export interface PlaybookEditorHandle {
  getDoc: () => TradePlaybookDoc | null;
  focus: () => void;
  restoreFocus: () => void;
}

export interface PlaybookEditorProps {
  initial?: TradePlaybookDoc | null;
  onChange: (doc: TradePlaybookDoc) => void;
  disabled?: boolean;
  autoFocus?: boolean;
  className?: string;
  ref?: Ref<PlaybookEditorHandle>;
}
