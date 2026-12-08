import { create } from 'zustand';

export type PlaybookView = 'float' | 'dock';

export const PLAYBOOK_VIEW_KEY = 'hoko-playbook-view:v1';

export function readPlaybookView(): PlaybookView {
  try {
    return localStorage.getItem(PLAYBOOK_VIEW_KEY) === 'dock'
      ? 'dock'
      : 'float';
  } catch {
    return 'float';
  }
}

function writePlaybookView(view: PlaybookView): void {
  try {
    localStorage.setItem(PLAYBOOK_VIEW_KEY, view);
  } catch {}
}

export interface TradePlaybookState {
  open: boolean;
  playbookId: string | null;
  view: PlaybookView;
  setOpen: (open: boolean) => void;
  toggle: () => void;
  select: (id: string | null) => void;
  setView: (view: PlaybookView) => void;
}

export const useTradePlaybookStore = create<TradePlaybookState>((set) => ({
  open: false,
  playbookId: null,
  view: readPlaybookView(),
  setOpen: (open) => set({ open }),
  toggle: () => set((s) => ({ open: !s.open })),
  select: (playbookId) => set({ playbookId }),
  setView: (view) => {
    writePlaybookView(view);
    set({ view });
  },
}));
