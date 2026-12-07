import { create } from 'zustand';

interface OrderHoverState {
  ids: readonly string[];
  source: 'chart' | 'table' | null;
  set: (ids: readonly string[], source: 'chart' | 'table') => void;
  clear: (source: 'chart' | 'table') => void;
}

export const useOrderHover = create<OrderHoverState>((set, get) => ({
  ids: [],
  source: null,
  set: (ids, source) => set({ ids, source }),
  clear: (source) => {
    if (get().source === source) set({ ids: [], source: null });
  },
}));
