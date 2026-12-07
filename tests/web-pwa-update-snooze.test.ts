import { expect, test } from 'bun:test';
import {
  SNOOZE_MS,
  settleSnooze,
  shouldPromptUpdate,
  type UpdatePromptState,
} from '../apps/web/src/lib/pwa-update-policy';

const PROMPTING: UpdatePromptState = {
  needRefresh: true,
  claimedByNewSw: false,
  alreadyApplied: false,
  snoozedUntil: 0,
};

const CLAIMED: UpdatePromptState = {
  needRefresh: false,
  claimedByNewSw: true,
  alreadyApplied: false,
  snoozedUntil: 0,
};

const T0 = 1_800_000_000_000;

test('the "later" interval is 30 minutes', () => {
  expect(SNOOZE_MS).toBe(30 * 60 * 1000);
});

test('no prompt before the time is up after clicking "later"', () => {
  const snoozed = { ...PROMPTING, snoozedUntil: T0 + SNOOZE_MS };
  expect(shouldPromptUpdate(snoozed)).toBe(false);
  expect(
    settleSnooze({
      now: T0 + SNOOZE_MS - 1,
      snoozedUntil: snoozed.snoozedUntil,
      hasWaitingWorker: true,
      claimedByNewSw: false,
    }),
  ).toBe('pending');
});

test('new version still waiting when the time is up → prompts again', () => {
  const snoozedUntil = T0 + SNOOZE_MS;
  expect(
    settleSnooze({
      now: snoozedUntil,
      snoozedUntil,
      hasWaitingWorker: true,
      claimedByNewSw: false,
    }),
  ).toBe('prompt');
  expect(shouldPromptUpdate({ ...PROMPTING, snoozedUntil: 0 })).toBe(true);
});

test('the update already landed during the snooze (waiting empty) → no prompt at the time either', () => {
  const snoozedUntil = T0 + SNOOZE_MS;
  expect(
    settleSnooze({
      now: snoozedUntil,
      snoozedUntil,
      hasWaitingWorker: false,
      claimedByNewSw: false,
    }),
  ).toBe('drop');
  expect(
    shouldPromptUpdate({
      needRefresh: true,
      claimedByNewSw: false,
      alreadyApplied: true,
      snoozedUntil: 0,
    }),
  ).toBe(false);
});

test('another new version released after drop → the prompt must come back', () => {
  expect(shouldPromptUpdate({ ...PROMPTING, alreadyApplied: false })).toBe(
    true,
  );
});

test('no wrap-up decision when not snoozing', () => {
  expect(
    settleSnooze({
      now: T0,
      snoozedUntil: 0,
      hasWaitingWorker: false,
      claimedByNewSw: false,
    }),
  ).toBe('pending');
});

test('no prompt when there is no new version', () => {
  expect(
    shouldPromptUpdate({
      ...PROMPTING,
      needRefresh: false,
      claimedByNewSw: false,
    }),
  ).toBe(false);
});

test('a hard-refreshed page taken over directly by the new version → must still prompt', () => {
  expect(shouldPromptUpdate(CLAIMED)).toBe(true);
});

test('clicking "later" after takeover must prompt again when the time is up (no waiting to check)', () => {
  const snoozedUntil = T0 + SNOOZE_MS;
  expect(shouldPromptUpdate({ ...CLAIMED, snoozedUntil })).toBe(false);
  expect(
    settleSnooze({
      now: snoozedUntil,
      snoozedUntil,
      hasWaitingWorker: false,
      claimedByNewSw: true,
    }),
  ).toBe('prompt');
});

test('a full round: prompt → later → half an hour → prompt again → update', () => {
  let state: UpdatePromptState = { ...PROMPTING };
  expect(shouldPromptUpdate(state)).toBe(true);

  state = { ...state, snoozedUntil: T0 + SNOOZE_MS };
  expect(shouldPromptUpdate(state)).toBe(false);

  expect(
    settleSnooze({
      now: T0 + 10 * 60 * 1000,
      snoozedUntil: state.snoozedUntil,
      hasWaitingWorker: true,
      claimedByNewSw: false,
    }),
  ).toBe('pending');

  const outcome = settleSnooze({
    now: T0 + SNOOZE_MS + 5_000,
    snoozedUntil: state.snoozedUntil,
    hasWaitingWorker: true,
    claimedByNewSw: false,
  });
  expect(outcome).toBe('prompt');
  state = { ...state, snoozedUntil: 0 };
  expect(shouldPromptUpdate(state)).toBe(true);
});
