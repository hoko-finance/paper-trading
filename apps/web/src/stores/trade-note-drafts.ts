import type { TradeNoteDoc } from '@hoko/schemas';
import { create } from 'zustand';

interface TradeNoteDraftState {
  drafts: Readonly<Record<string, TradeNoteDoc>>;
  set: (key: string, doc: TradeNoteDoc | null) => void;
  clearIfSent: (key: string, sent: TradeNoteDoc) => void;
}

export const useTradeNoteDrafts = create<TradeNoteDraftState>((set, get) => ({
  drafts: {},
  set: (key, doc) => {
    const { [key]: _old, ...rest } = get().drafts;
    set({ drafts: doc ? { ...rest, [key]: doc } : rest });
  },
  clearIfSent: (key, sent) => {
    if (get().drafts[key] === sent) get().set(key, null);
  },
}));

export function tradeNoteDraftKey(
  market: 'perp' | 'option',
  account: string,
  instrument: string,
): string {
  return `${market}:${account}:${instrument}`;
}
