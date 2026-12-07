export const SNOOZE_MS = 30 * 60 * 1000;

export interface UpdatePromptState {
  needRefresh: boolean;
  claimedByNewSw: boolean;
  alreadyApplied: boolean;
  snoozedUntil: number;
}

export function shouldPromptUpdate(state: UpdatePromptState): boolean {
  return (
    (state.needRefresh || state.claimedByNewSw) &&
    !state.alreadyApplied &&
    state.snoozedUntil === 0
  );
}

export type SnoozeOutcome = 'pending' | 'prompt' | 'drop';

export function settleSnooze(input: {
  now: number;
  snoozedUntil: number;
  hasWaitingWorker: boolean;
  claimedByNewSw: boolean;
}): SnoozeOutcome {
  if (input.snoozedUntil === 0) return 'pending';
  if (input.now < input.snoozedUntil) return 'pending';
  if (input.claimedByNewSw) return 'prompt';
  return input.hasWaitingWorker ? 'prompt' : 'drop';
}
