import { afterAll, afterEach, beforeAll } from 'bun:test';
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
    if (GlobalRegistrator.isRegistered) await GlobalRegistrator.unregister();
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
