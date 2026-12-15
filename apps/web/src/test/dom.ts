import { afterAll, afterEach, beforeAll } from 'bun:test';
import { createRequire } from 'node:module';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { cleanup, fireEvent } from '@testing-library/react';

export function setupDom(): void {
  beforeAll(() => {
    if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
    actEnvironment(true);
  });
  afterEach(() => {
    cleanup();
  });
  afterAll(async () => {
    cleanup();
    actEnvironment(false);
    await drainReactScheduler();
    if (GlobalRegistrator.isRegistered) await GlobalRegistrator.unregister();
  });
}

const reactScheduler = createRequire(import.meta.resolve('react-dom'))(
  'scheduler',
) as {
  unstable_IdlePriority: number;
  unstable_scheduleCallback(priority: number, callback: () => null): unknown;
};

function drainReactScheduler(): Promise<void> {
  return new Promise((resolve) => {
    reactScheduler.unstable_scheduleCallback(
      reactScheduler.unstable_IdlePriority,
      () => {
        resolve();
        return null;
      },
    );
  });
}

function actEnvironment(on: boolean): void {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = on;
}

export function typeInto(input: HTMLInputElement, value: string): void {
  fireEvent.focusIn(input);
  const setter = Object.getOwnPropertyDescriptor(
    Object.getPrototypeOf(input),
    'value',
  )?.set;
  setter?.call(input, value);
  fireEvent.keyUp(input);
}
