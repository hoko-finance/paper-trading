import { create } from 'zustand';

export interface UpdateState {
  needRefresh: boolean;
  update: () => void;
}

const useUpdateState = create<UpdateState>(() => ({
  needRefresh: false,
  update: () => {},
}));

export function publishUpdateState(state: UpdateState): void {
  useUpdateState.setState(state, true);
}

export function useServiceWorkerUpdateState(): UpdateState {
  const needRefresh = useUpdateState((s) => s.needRefresh);
  const update = useUpdateState((s) => s.update);
  return { needRefresh, update };
}
